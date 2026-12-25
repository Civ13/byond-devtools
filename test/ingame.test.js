import test from 'node:test'; import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { renderIngame, colorMatrix, composeMatrix } from '../src/ingame-render.js';
import { probeSource, recordIngame, PROFILES } from '../src/ingame.js';
import { decodeDmi } from '../src/dmi.js';

const ROOT = 'fixtures/render/project';
const dump = JSON.parse(await readFile('fixtures/render/ingame.dump.json', 'utf8'));
const icons = dump.icons.map(i => decodeDmi(Buffer.from(i.base64, 'base64')));
const r = renderIngame(dump, icons);
const px = (x, y) => [...r.rgba.subarray((y * r.width + x) * 4, (y * r.width + x) * 4 + 4)];

test('colour values become 20-entry matrices and compose in BYOND order', () => {
  assert.equal(colorMatrix(null), null); assert.equal(colorMatrix('#ffffff').length, 20);
  assert.deepEqual(colorMatrix('#ff000080').slice(0, 16), [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 128 / 255]);
  assert.deepEqual(colorMatrix([0, 0, 1, 0, 1, 0, 1, 0, 0]).slice(0, 12), [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0]);
  assert.equal(colorMatrix('red'), undefined); assert.equal(colorMatrix([1, 2]), undefined);
  // Swap red/blue, then halve: red input ends as half blue.
  const m = composeMatrix(colorMatrix([0, 0, 1, 0, 1, 0, 1, 0, 0]), colorMatrix('#808080'));
  assert.ok(Math.abs(m[2] - 128 / 255) < 1e-9 && m[0] === 0);
});
test('the dump records runtime changes the static preview cannot see', () => {
  const types = Object.fromEntries(dump.cells.map(c => [`${c[0]},${c[1]}`, c]));
  assert.equal(dump.appearances[types['2,2'][3] - 1].icon_state, 'grass'); // icon_state changed in New()
  const box = dump.appearances[types['1,2'][4][0][0] - 1];
  assert.equal(box.overlays.length, 1); // overlay added in New()
  assert.deepEqual(dump.appearances[types['2,1'][4][0][0] - 1].transform, [0, 1, 0, -1, 0, 0]); // turn(matrix(), 90)
  assert.equal(dump.appearances[types['1,1'][4][0][0] - 1].color.length, 20); // runtime colour matrix
  assert.equal(dump.plane_masters.length, 1);
});
test('plane master multiply, overlays, transforms and invisibility compose as specified', () => {
  assert.deepEqual(r.diagnostics, []); assert.equal(r.drawn, 12);
  // Whole map is multiplied by the master's 0.5 "daylight"; floor 100 -> 50.
  assert.deepEqual(px(0, 0), [50, 50, 50, 255]);
  // (1,2): dir EAST box (cyan) at half light.
  assert.deepEqual(px(1, 7), [20, 110, 110, 255]);
  // (3,2): the lamp on the master's plane lifts its tile back to full light.
  assert.deepEqual(px(17, 7), [100, 100, 100, 255]);
  // (2,2): grass from New(), at half light.
  assert.deepEqual(px(9, 0), [20, 80, 20, 255]);
  // (2,1): box turned 90 degrees clockwise: its bottom-left square is now top-left, and the
  // overlay turns with it (vertical stripe becomes horizontal).
  assert.deepEqual(px(8, 8), [110, 20, 20, 255]);
  assert.deepEqual(px(12, 12), [20, 20, 115, 255]);
  // (3,1): the invisible obj is not drawn.
  assert.deepEqual(px(20, 12), [50, 50, 50, 255]);
  // (1,1): white at alpha 128 with a red/blue swap, over grey, at half light.
  assert.deepEqual(px(3, 12), [89, 89, 89, 255]);
});
test('probe source makes includes absolute, sets FILE_DIR, swaps the map and appends the profile', async () => {
  const src = await probeSource({ root: ROOT, dme: 'ingame.dme', profile: 'default' });
  assert.match(src.text, /#define FILE_DIR "(?:[A-Za-z]:)?\/.*fixtures\/render\/project"/);
  assert.match(src.text, /#include "(?:[A-Za-z]:)?\/.*fixtures\/render\/project\/code\/types\.dm"/);
  assert.doesNotMatch(src.text, /#include "code\//);
  assert.match(src.text, /proc\/profile_name\(\)\n\treturn "default"/);
  const swapped = await probeSource({ root: ROOT, dme: 'ingame.dme', map: 'maps/render.dmm' });
  assert.match(swapped.text, /maps\/render\.dmm"/); assert.doesNotMatch(swapped.text, /maps\/ingame\.dmm"/);
  await assert.rejects(probeSource({ root: ROOT, dme: 'ingame.dme', profile: 'nope' }), /Unknown profile/);
  assert.deepEqual(PROFILES, ['default', 'civ13']);
});
test('data paths must stay inside the project', async () => {
  await assert.rejects(recordIngame({ root: ROOT, dme: 'ingame.dme', binDir: '/nonexistent', dataPaths: ['../outside'],
    region: { x1: 1, y1: 1, x2: 1, y2: 1, z: 1 } }), /inside the project/);
});
const bin = process.env.BYOND_BIN;
test('live: re-recording the fixture in DreamDaemon gives the checked-in dump (set BYOND_BIN to run)', { skip: bin ? false : 'BYOND_BIN not set' }, async () => {
  const run = await recordIngame({ root: ROOT, dme: 'ingame.dme', binDir: bin, region: { x1: 1, y1: 1, x2: 3, y2: 2, z: 1 }, settleDs: 5, timeoutMs: 120000 });
  assert.equal(run.status, 'ok', JSON.stringify(run));
  const { world_time, provenance, ...live } = run.dump, { provenance: p2, ...want } = dump;
  assert.deepEqual(live, want);
});

test('screen objects are placed by screen_loc and clickable atoms that draw nothing are listed', async () => {
  const { parseScreenLoc, viewSize } = await import('../src/ingame-render.js');
  assert.deepEqual(viewSize(7), [15, 15]); assert.deepEqual(viewSize('19x15'), [19, 15]);
  assert.deepEqual(parseScreenLoc('EAST-1:16,NORTH', [15, 15]), [{ tx: 14, ty: 15, px: 16, py: 0 }]);
  assert.deepEqual(parseScreenLoc('NORTH,WEST', [15, 15]), [{ tx: 1, ty: 15, px: 0, py: 0 }]);
  assert.equal(parseScreenLoc('WEST,SOUTH to EAST,SOUTH', [15, 15]).length, 15);
  assert.deepEqual(parseScreenLoc('CENTER,CENTER', [16, 15]), [{ tx: 8, ty: 8, px: 16, py: 0 }]);
  assert.equal(parseScreenLoc('minimap:1,1', [15, 15]), null);
  assert.equal(parseScreenLoc('nonsense', [15, 15]), null);

  const d = structuredClone(dump), [x1, y1, x2, y2] = d.region;
  const mobApp = d.cells.flatMap(c => c[4]).find(m => m[3]?.startsWith('/mob'))?.[0] ?? d.cells[0][4][0][0];
  // A screen object on the bottom-left tile of a view that matches the region.
  d.view = `${x2 - x1 + 1}x${y2 - y1 + 1}`; d.center = [x1 + Math.floor((x2 - x1) / 2), y1 + Math.floor((y2 - y1) / 2)];
  d.screen = [[mobApp, 'WEST,SOUTH'], [mobApp, 'secondmap:1,1']];
  const withScreen = renderIngame(d, icons);
  assert.equal(withScreen.drawn, r.drawn + 1);
  assert.ok(withScreen.diagnostics.some(x => x.code === 'screen-loc-skipped'));
  // Two movables whose icon state does not exist: the clickable one is listed, the other is not.
  const ghost = { ...d.appearances[mobApp - 1], icon_state: 'no-such-state', overlays: [], underlays: [] };
  d.appearances.push(ghost, { ...ghost, mouse_opacity: 0 });
  d.cells[0][4].push([d.appearances.length - 1, 0, 0, '/obj/unseen'], [d.appearances.length, 0, 0, '/obj/decal']);
  const checked = renderIngame(d, icons);
  assert.deepEqual(checked.undrawn, [{ x: d.cells[0][0], y: d.cells[0][1], type: '/obj/unseen' }]);
  assert.equal(r.undrawnCount, 0, JSON.stringify(r.undrawn));
});
test('turf vis_contents draw with the turf and keep their own layer unless inherited', () => {
  const withVis = JSON.parse(JSON.stringify(dump));
  const cells = Object.fromEntries(withVis.cells.map(c => [`${c[0]},${c[1]}`, c]));
  const box = cells['1,2'][4][0][0];
  // Show the EAST box at (3,1) through the turf's vis_contents, inheriting the turf plane.
  cells['3,1'][6] = [[box, 16]];
  const v = renderIngame(withVis, icons);
  const at = (x, y) => [...v.rgba.subarray((y * v.width + x) * 4, (y * v.width + x) * 4 + 4)];
  assert.deepEqual(px(17, 15), [50, 50, 50, 255]); // plain floor without it
  assert.notDeepEqual(at(17, 15), [50, 50, 50, 255]);
  assert.ok(!v.diagnostics.some(d => /vis_contents/.test(JSON.stringify(d))));
  // An old dump without the column still renders.
  assert.equal(renderIngame(dump, icons).drawn, r.drawn);
});

test('a colour matrix already holds the alpha, and an offscreen plane is not drawn', async () => {
  const { renderIngame: render } = await import('../src/ingame-render.js');
  const icons = [{ width: 4, height: 4, findState: () => ({}), frame: () => new Uint8Array(64).fill(255) }];
  const base = { icon: 1, icon_state: '', dir: 2, layer: 3, plane: 0, pixel_x: 0, pixel_y: 0, pixel_w: 0, pixel_z: 0, color: null, alpha: 255, blend_mode: 0, appearance_flags: 0, invisibility: 0, overlays: [], underlays: [] };
  const half = [0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 1]; // alpha only as a constant: BYOND reads alpha back as 0
  const scene = target => ({
    region: [1, 1, 1, 1, 1], icon_size: 4, icons: [{}],
    plane_masters: [{ type: '/light', appearance: 3, render_target: null }, { type: '/mask', appearance: 4, render_target: target }],
    appearances: [{ ...base, layer: 1 }, { ...base, plane: 4, color: half, alpha: 0 }, { ...base, plane: 4, blend_mode: 4, alpha: 0, color: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1] },
      { ...base, plane: 7, blend_mode: 1 }, { ...base, plane: 7 }],
    cells: [[1, 1, 1, 1, [[2, 0, 0, '/obj/light'], [5, 0, 0, '/obj/roof']], '/turf']],
  });
  assert.deepEqual([...render(scene('*roof'), icons).rgba.slice(0, 4)], [128, 128, 128, 255]);
  assert.deepEqual([...render(scene(null), icons).rgba.slice(0, 4)], [255, 255, 255, 255]);
});

test('a transform moves its overlays with it and a KEEP_TOGETHER inset is clipped to the group', async () => {
  const { renderIngame: render } = await import('../src/ingame-render.js');
  const solid = (w, h, rgb) => ({ width: w, height: h, findState: () => ({}), frame: () => { const p = new Uint8Array(w * h * 4); for (let i = 0; i < w * h; i++) p.set([...rgb, 255], i * 4); return p; } });
  const icons = [solid(16, 16, [100, 100, 100]), solid(8, 8, [0, 0, 200]), solid(8, 8, [0, 200, 0])];
  const base = { icon_state: '', dir: 2, layer: 3, plane: 0, pixel_x: 0, pixel_y: 0, pixel_w: 0, pixel_z: 0, color: null, alpha: 255, blend_mode: 0, appearance_flags: 0, invisibility: 0, overlays: [], underlays: [] };
  const scene = flags => ({
    region: [1, 1, 2, 2, 1], icon_size: 8, icons: [{}, {}, {}], plane_masters: [],
    appearances: [
      { ...base, icon: null, layer: 1 }, // area and turf: nothing drawn
      { ...base, icon: 1, appearance_flags: flags, transform: [0.5, 0, 0, 0, 0.5, 0], overlays: [3, 4] },
      { ...base, icon: 2, layer: -1, plane: -32767, pixel_x: 8, pixel_y: 8, blend_mode: 5 },
      { ...base, icon: 3, layer: -1, plane: -32767, pixel_x: 12, blend_mode: 5 }],
    cells: [[1, 1, 1, 1, [[2, 0, 0, '/obj/picture']], '/turf'], [2, 1, 1, 1, [], '/turf'], [1, 2, 1, 1, [], '/turf'], [2, 2, 1, 1, [], '/turf']],
  });
  const out = render(scene(32), icons), at = (x, y) => [...out.rgba.slice((y * 16 + x) * 4, (y * 16 + x) * 4 + 3)];
  assert.deepEqual(out.diagnostics, []);
  // The 16x16 backdrop at half scale about its centre: canvas 4..11 on both axes.
  assert.deepEqual(at(3, 8), [0, 0, 0]); assert.deepEqual(at(4, 11), [100, 100, 100]); assert.deepEqual(at(5, 5), [100, 100, 100]);
  // The blue overlay sat in the top right quarter and is scaled with its offsets.
  assert.deepEqual(at(8, 4), [0, 0, 200]); assert.deepEqual(at(11, 7), [0, 0, 200]); assert.deepEqual(at(7, 4), [100, 100, 100]);
  // The green overlay hangs four pixels off the right edge: inside the backdrop it is drawn, outside it is cut off.
  assert.deepEqual(at(10, 8), [0, 200, 0]); assert.deepEqual(at(11, 11), [0, 200, 0]); assert.deepEqual(at(12, 9), [0, 0, 0]);
  // Without KEEP_TOGETHER there is no group to be masked by: the map under it is what it insets into.
  const loose = render(scene(0), icons);
  assert.deepEqual([...loose.rgba.slice((9 * 16 + 12) * 4, (9 * 16 + 12) * 4 + 3)], [0, 200, 0]);
});

test('maptext is written in its box when the dump carries the text', async () => {
  const { renderIngame: render, maptextLines } = await import('../src/ingame-render.js');
  assert.deepEqual(maptextLines("<span style='color:#ff8000;text-align:center'>A &amp; B<br>c</span>"), { lines: ['A & B', 'c'], color: [1, 128 / 255, 0], align: 'center', valign: 'top' });
  const base = { icon: null, icon_state: '', dir: 2, layer: 3, plane: 0, pixel_x: 0, pixel_y: 0, pixel_w: 0, pixel_z: 0, color: null, alpha: 255, blend_mode: 0, appearance_flags: 0, invisibility: 0, overlays: [], underlays: [] };
  const scene = extra => ({ region: [1, 1, 1, 1, 1], icon_size: 16, icons: [], plane_masters: [],
    appearances: [{ ...base }, { ...base, maptext: 1, ...extra }], cells: [[1, 1, 1, 1, [[2, 0, 0, '/obj/label']], '/turf']] });
  const out = render(scene({ maptext_text: "<span style='color:#ff0000'>L</span>", maptext_x: 2, maptext_y: 1, maptext_width: 12, maptext_height: 9 }), []);
  const at = (x, y) => [...out.rgba.slice((y * 16 + x) * 4, (y * 16 + x) * 4 + 3)];
  assert.deepEqual(out.diagnostics, [{ code: 'approximate', detail: 'maptext', count: 1 }]);
  // The box is 12x9 with its bottom left corner 2,1 in: its top row is canvas row 6. L is a stem and a foot.
  assert.deepEqual(at(2, 6), [255, 0, 0]); assert.deepEqual(at(3, 6), [0, 0, 0]); assert.deepEqual(at(6, 12), [255, 0, 0]); assert.deepEqual(at(2, 13), [0, 0, 0]);
  assert.deepEqual(render(scene({}), []).diagnostics, [{ code: 'not-modelled', detail: 'maptext', count: 1 }]);
});

test('an overlay with its own facing keeps it; a default-facing one turns with its parent', async () => {
  const { renderIngame: render } = await import('../src/ingame-render.js');
  // One 4x4 icon whose frame colour says which dir was asked for.
  const seen = [];
  const icon = { width: 4, height: 4, findState: () => ({}), frame: (state, dir) => { seen.push(dir); const p = new Uint8Array(64); for (let i = 0; i < 16; i++) p.set([dir * 10, 0, 0, 255], i * 4); return p; } };
  const base = { icon: null, icon_state: '', dir: 2, layer: 3, plane: 0, pixel_x: 0, pixel_y: 0, pixel_w: 0, pixel_z: 0, color: null, alpha: 255, blend_mode: 0, appearance_flags: 0, invisibility: 0, overlays: [], underlays: [] };
  const scene = (parentDir, overlayDir) => ({ region: [1, 1, 1, 1, 1], icon_size: 4, icons: [{}], plane_masters: [],
    appearances: [{ ...base }, { ...base, icon: 1, dir: parentDir, overlays: [3] }, { ...base, icon: 1, dir: overlayDir, layer: -1, plane: -32767 }],
    cells: [[1, 1, 1, 1, [[2, 0, 0, '/obj/thing']], '/turf']] });
  const top = out => out.rgba[0];
  assert.equal(top(render(scene(2, 1), [icon])), 10); // NORTH edge on a SOUTH turf stays NORTH
  assert.equal(top(render(scene(4, 2), [icon])), 40); // a SOUTH overlay turns EAST with its parent
});
test('a state the icon lacks shows its unnamed state, as with bodies built while the game runs', () => {
  const app = { icon: 1, icon_state: 'human', dir: 2, layer: 4, plane: 0, alpha: 255, overlays: [], underlays: [] };
  const icon = states => ({ width: 4, height: 4, findState: name => states.includes(name) ? { name } : null, frame: () => new Uint8Array(64).fill(255) });
  const shown = states => renderIngame({ region: [1, 1, 1, 1, 1], icon_size: 4, icons: [{}], appearances: [app], cells: [[1, 1, 0, 1, []]] }, [icon(states)]);
  assert.equal(shown(['']).drawn, 1);
  assert.deepEqual(shown(['']).diagnostics.filter(d => d.code === 'missing-state'), []);
  assert.equal(shown(['other']).drawn, 0);
  assert.equal(shown(['other']).diagnostics.filter(d => d.code === 'missing-state').length, 1);
});

test('probeSource preserves literal $ sequences and already-absolute POSIX/Windows includes', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'byond-dollar-$$-$&-'));
  try {
    await writeFile(path.join(dir, 'game.dme'), [
      '#define FILE_DIR "."',
      '// BEGIN_SELECTED_MAP',
      '#include "maps/old.dmm"',
      '// END_SELECTED_MAP',
      '#include "code/main.dm"',
      '#include "C:/foo/bar.dm"',
      '#include "/abs/baz.dm"',
      '',
    ].join('\n'));
    await writeFile(path.join(dir, 'selected.dmm'), '// map\n');
    const src = await probeSource({ root: dir, dme: 'game.dme', map: 'selected.dmm', probe: 'none' });
    const normDir = (await realpath(dir)).split(path.sep).join('/');
    assert.ok(src.text.includes(`#define FILE_DIR "${normDir}"`), src.text);
    assert.ok(src.text.includes(`#include "${normDir}/selected.dmm"`), src.text);
    assert.ok(src.text.includes(`#include "${normDir}/code/main.dm"`), src.text);
    assert.ok(src.text.includes('#include "C:/foo/bar.dm"'), src.text);
    assert.ok(src.text.includes('#include "/abs/baz.dm"'), src.text);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
