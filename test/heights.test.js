import test from 'node:test'; import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadRenderer, renderMap } from '../src/render-project.js';
import { parseDmm } from '../src/dmm.js';
import { decodePng } from '../src/png.js';
import { parseHeights, shadingKeys, detectHeightProfile, heightResolver, composeDerive, HEIGHT_PROFILE_NAMES, HEIGHT_MODES } from '../src/heights.js';
import { parseTypeTree, resolveVar } from '../src/typetree.js';
import { openSession, coreDir } from '../vscode/lib/session.mjs';
import { TOOLS } from '../src/agent-api.js';
import { ROOT, DME, TREE, MAP, ICONS, COLOURS, SHADE_STATES, TERRACE_STATES } from '../scripts/make-height-fixtures.js';

const renderer = await loadRenderer({ root: ROOT, dme: DME, treeFile: TREE });
const mapText = await readFile(`${ROOT}/${MAP}`, 'utf8'), map = parseDmm(mapText);
const heightText = await readFile(`${ROOT}/maps/heights/hills.txt`, 'utf8');
const heights = parseHeights(heightText, map.world);

test('height fixture icons are reproducible and hold every sprite state the game bakes', async () => {
  for (const [file, make] of Object.entries(ICONS)) assert.deepEqual(await readFile(`${ROOT}/${file}`), make(), file);
  assert.equal(SHADE_STATES.length, 624); // docs/terrain-height.md: 624 shading sprites
  assert.equal(TERRACE_STATES.length, 2194); // and 2,194 terrace line sprites
});

test('height files parse as the game reads them, and any error leaves the map flat', () => {
  assert.equal(heights.error, null);
  assert.deepEqual(heights.levels, [1]);
  assert.equal(heights.at(1, 5, 1), 0); assert.equal(heights.at(4, 4, 1), 4); assert.equal(heights.at(5, 5, 1), 1.5); assert.equal(heights.at(5, 4, 1), 3.5);
  assert.equal(heights.at(7, 1, 1), 0); assert.equal(heights.at(1, 1, 2), 0);
  assert.equal(parseHeights('civ13-terrain-heights 1\nsize 2 1\nz 1\naf\n').at(2, 1, 1), 15);
  const world = { maxX: 2, maxY: 1, maxZ: 1 };
  for (const [text, error] of [
    ['', /empty/], ['civ13-terrain-heights 3\nsize 2 1\nz 1\n00\n', /header/], ['civ13-terrain-heights 2\nz 1\n', /size/],
    ['civ13-terrain-heights 2\nsize 3 1\nz 1\n000\n', /does not match the map \(2x1\)/], ['civ13-terrain-heights 2\nsize 2 1\nz 2\n00\n', /bad or repeated z/],
    ['civ13-terrain-heights 2\nsize 2 1\nz 1\n00\nz 1\n00\n', /repeated/], ['civ13-terrain-heights 2\nsize 2 1\nz 1\n0w\n', /row 1/],
    ['civ13-terrain-heights 1\nsize 2 1\nz 1\n0g\n', /row 1/], ['civ13-terrain-heights 2\nsize 2 1\n', /no z levels/], ['civ13-terrain-heights 2\nsize 2 2\nz 1\n00\n', /row 2 must be/], ['civ13-terrain-heights 2\nsize 2 2\nz 1\n00', /has 1 of 2 rows/],
  ]) {
    const h = parseHeights(text, text.includes('size 2 2') ? { maxX: 2, maxY: 2, maxZ: 1 } : world);
    assert.match(h.error, error, text); assert.equal(h.at(1, 1, 1), 0);
  }
  assert.equal(parseHeights('civ13-terrain-heights 2\r\nsize 2 1\r\n\r\nz 1\r\n!+\r\n', world).at(2, 1, 1), 31.5);
});

test('shading and terrace keys match the game and its bake tool on every tile', () => {
  // Expected keys from Civ13's scripts/terrain_heights.py (corner_lights, terrace_key), which its
  // native test holds equal to the game's light_rows()/terrace_key(); rows north first.
  const expected = [
    'cdcd/- dddd/00112 dedd/10214 ecdc/10123 cbcb/11031 bcbc/01021',
    'cddd/- dddd/10102 dddd/00314 dcdc/10113 cbca/02042 bcaa/11031',
    'ddcc/- ddcb/10201 ddba/01403 dcaa/11301 caaa/04220 aaaa/13110',
    'cccc/- cbcb/01201 baba/11401 aaaa/03401 aaaa/04210 aaaa/13210',
    'cccc/- cbcc/- bacc/01201 aacb/11201 aaba/12110 aaaa/02110'];
  const k = shadingKeys(heights, 1), got = [];
  for (let y = 5; y >= 1; y--) got.push([1, 2, 3, 4, 5, 6].map(x => `${k.shade(x, y) ?? 'cccc'}/${k.terrace(x, y) ?? '-'}`).join(' '));
  assert.deepEqual(got, expected);
  assert.equal(k.shade(0, 1), null); assert.equal(k.terrace(1, 6), null);
  assert.equal(shadingKeys(heights, 2).shade(3, 3), null);
});

test('the height profile follows the type tree and the map names its own file', async () => {
  assert.equal(renderer.heights.profile, 'civ13');
  assert.equal(renderer.heights.resolver.fileFor(map), 'maps/heights/hills.txt');
  assert.equal(renderer.heights.resolver.fileFor(parseDmm('"a" = (/turf/floor,/area/zone)\n\n(1,1,1) = {"\na\n"}\n')), null);
  const plain = parseTypeTree(await readFile('fixtures/render/tree.xml', 'utf8'));
  assert.equal(detectHeightProfile(plain), 'none');
  const none = heightResolver(plain, () => null, new Map(), resolveVar);
  assert.equal(none.profile, 'none'); assert.equal(none.fileFor(map), null); assert.equal(none.derive(heights), null);
  assert.throws(() => heightResolver(plain, () => null, new Map(), resolveVar, { profile: 'tg' }), /heights must be one of/);
  assert.deepEqual(HEIGHT_PROFILE_NAMES, ['auto', 'none', 'civ13']); assert.deepEqual(HEIGHT_MODES, ['hills', 'map', 'off']);
});

test('hills shade natural ground only, as terrain_smoothed() and the water rule decide', () => {
  const derive = renderer.heights.resolver.derive(heights);
  const at = (x, y) => {
    const cell = map.inspectCell(x, y, 1).atoms, index = cell.findLastIndex(a => a.path.startsWith('/turf'));
    return derive({ map, x, y, z: 1, atom: cell[index], index, cell, kind: 'turf' });
  };
  const states = r => r?.overlays.map(o => `${o.icon.resource.split('/').pop()}:${o.icon_state}`);
  assert.deepEqual(states(at(3, 3)), ['terrain_shade.dmi:ddba', 'terrain_terrace.dmi:01403']); // grass
  assert.ok(at(3, 3).overlays.every(o => o.layer === 2.035 && o.color === undefined));
  assert.deepEqual(states(at(3, 4)), ['terrain_shade.dmi:dddd', 'terrain_terrace.dmi:00314']); // dirt
  assert.equal(at(2, 3), null); // built floor: level
  assert.equal(at(3, 2), null); // floor cover on grass: level
  assert.deepEqual(states(at(3, 1)), ['terrain_shade.dmi:bacc', 'terrain_terrace.dmi:01201']); // a cover wall does not level the ground
  assert.deepEqual(states(at(6, 2)), ['terrain_shade.dmi:aaaa', 'terrain_terrace.dmi:13210']); // rock walls keep the hill
  assert.deepEqual(at(5, 4).overlays[0].color, [1.07, 0, 0, 0, 1.27, 0, 0, 0, 2.8]); // snow
  assert.deepEqual(at(1, 2), { overlays: [], notes: [{ code: 'heights-unmodelled', detail: 'water flow lines on /turf/floor/beach/water' }] });
  assert.equal(at(1, 1).notes[0].code, 'heights-unmodelled'); // water under the map's metadata atom
  const cell = map.inspectCell(3, 3, 1).atoms;
  assert.equal(derive({ map, x: 3, y: 3, z: 1, atom: cell[0], index: 0, cell: [cell[0], ...cell], kind: 'turf' }), null); // only the top turf
  assert.equal(derive({ map, x: 3, y: 3, z: 2, atom: cell[0], index: 0, cell, kind: 'turf' }), null);
  assert.equal(renderer.heights.resolver.derive({ ...heights, error: 'x' }), null);
});

test('preview hooks compose: the first icon_state wins, overlays and notes add up', () => {
  const a = () => ({ icon_state: 'a', overlays: [1], notes: [] }), b = () => ({ icon_state: 'b', overlays: [2], notes: ['n'] });
  assert.deepEqual(composeDerive(a, null, b)({}), { icon_state: 'a', overlays: [1, 2], notes: ['n'] });
  assert.equal(composeDerive(null, a), a); assert.equal(composeDerive(null, null), null);
  assert.equal(composeDerive(() => null, () => null)({}), null);
});

const px = (png, x, y) => { const p = decodePng(png), i = (y * p.width + x) * 4; return [...p.rgba.subarray(i, i + 4)]; };
const tile = (tx, ty, ox = 0, oy = 0) => [(tx - 1) * 8 + ox, (5 - ty) * 8 + oy];
const over = (base, top) => { const a = top[3] / 255; return [0, 1, 2].map(k => Math.round(top[k] * a + base[k] * (1 - a))).concat(255); };

test('renders draw hills between the ground and objects, a height map, or nothing', async () => {
  const hills = await renderMap(renderer, { root: ROOT, map: MAP });
  assert.deepEqual(hills.provenance.heights, { mode: 'hills', profile: 'civ13', file: 'maps/heights/hills.txt', sha256: hills.provenance.heights.sha256, error: null, levels: [1] });
  assert.match(hills.provenance.heights.sha256, /^[0-9a-f]{64}$/);
  const off = await renderMap(renderer, { root: ROOT, map: MAP, heights: 'off' });
  assert.deepEqual(off.provenance.heights, { mode: 'off', profile: 'civ13' });
  assert.deepEqual(px(off.png, ...tile(3, 3)), COLOURS.grass);
  assert.deepEqual(px(hills.png, ...tile(3, 3)), over(COLOURS.grass, COLOURS.shade)); // shade: top-left pixel
  assert.deepEqual(px(hills.png, ...tile(3, 3, 7, 7)), over(COLOURS.grass, COLOURS.terrace)); // terrace: bottom-right
  assert.deepEqual(px(hills.png, ...tile(2, 3)), COLOURS.plating); // built floor stays level
  assert.deepEqual(px(hills.png, ...tile(4, 4)), COLOURS.pebble); // objects draw over the shading
  const snow = over(COLOURS.snow, [0, 0, 0, 128]);
  assert.deepEqual(px(hills.png, ...tile(5, 4)), snow); // black stays black through the snow matrix
  assert.deepEqual(px(hills.png, ...tile(5, 4, 7, 7)), over(COLOURS.snow, [255, 0, 0, 128])); // 255 * 1.07 clamps
  assert.deepEqual(hills.result.diagnostics.filter(d => d.code.startsWith('heights')), [{ code: 'heights-unmodelled', detail: 'water flow lines on /turf/floor/beach/water', count: 2 }]);
  const heightMap = await renderMap(renderer, { root: ROOT, map: MAP, heights: 'map' });
  assert.equal(heightMap.provenance.heights.mode, 'map');
  assert.notDeepEqual(px(heightMap.png, ...tile(1, 4, 2, 2)), COLOURS.grass); // tinted even where flat
  assert.notDeepEqual(px(heightMap.png, ...tile(1, 4, 2, 2)), px(heightMap.png, ...tile(4, 4, 2, 2))); // low and high differ
  await assert.rejects(renderMap(renderer, { root: ROOT, map: MAP, heights: 'shaded' }), /heights must be one of/);
});

test('a missing or mismatched height file is reported and the map renders flat', async () => {
  const missing = await renderMap(renderer, { root: ROOT, map: MAP, heightsFile: 'maps/heights/none.txt' });
  assert.deepEqual(missing.result.diagnostics.find(d => d.code === 'heights-ignored'), { code: 'heights-ignored', detail: 'maps/heights/none.txt: height file not found', count: 1 });
  const small = mapText.replace('aaaaaa\naabjca\n', '');
  const flat = await renderMap(renderer, { root: ROOT, mapText: small, heights: 'hills' });
  assert.match(flat.result.diagnostics.find(d => d.code === 'heights-ignored').detail, /size 6x5 does not match the map \(6x3\)/);
  assert.equal(flat.provenance.heights.error.includes('does not match'), true);
  const plain = await loadRenderer({ root: ROOT, dme: DME, treeFile: TREE, heights: 'none' });
  assert.deepEqual((await renderMap(plain, { root: ROOT, map: MAP })).provenance.heights, { mode: 'none', profile: 'none' });
});

test('the map editor renders elevation and shows a tile\'s ground level', async () => {
  const session = await openSession({ text: mapText, root: ROOT, mapRelative: MAP, dme: DME, treeFile: TREE, core: coreDir('vscode/lib') });
  const view = { x1: 1, y1: 1, x2: 6, y2: 5, z: 1 };
  const hills = await session.render(view);
  assert.equal(hills.heights.mode, 'hills'); assert.equal(hills.heights.file, 'maps/heights/hills.txt');
  assert.deepEqual(session.inspect(4, 4, 1).height, { level: 4, file: 'maps/heights/hills.txt' });
  assert.deepEqual(session.inspect(5, 5, 1).height, { level: 1.5, file: 'maps/heights/hills.txt' });
  const map = await session.render({ ...view, heights: 'map' }), off = await session.render({ ...view, heights: 'off' });
  assert.equal(map.heights.mode, 'map'); assert.equal(off.heights.mode, 'off');
  assert.notEqual(map.png, hills.png); assert.notEqual(off.png, hills.png);
  const compared = await session.compare({ ...view, heights: 'off', ref: 'HEAD' }).catch(e => e);
  assert.ok(compared instanceof Error || compared.png); // fixtures may be untracked in a working copy
});

test('the MCP map_render tool takes a heights mode', () => {
  const schema = TOOLS.find(t => t.name === 'map_render').inputSchema.properties.heights;
  assert.deepEqual(schema.enum, ['hills', 'map', 'off']);
});
