import test from 'node:test'; import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { loadRenderer, renderMap } from '../src/render-project.js';
import { parseDmm } from '../src/dmm.js';
import { decodePng } from '../src/png.js';
import { detectJoinProfile, joinResolver, tableLook, JOIN_PROFILE_NAMES } from '../src/joins.js';
import { parseTypeTree, resolveVar } from '../src/typetree.js';
import { openSession, coreDir } from '../vscode/lib/session.mjs';
import { openMapModel } from '../vscode/lib/mapdoc.mjs';
import { ROOT, DME, TREE, ICONS, COLOURS, marker } from '../scripts/make-join-fixtures.js';

const renderer = await loadRenderer({ root: ROOT, dme: DME, treeFile: TREE });

/** A one-level map from a legend and rows written top (highest y) first. */
function dmm(legend, rows) {
  const defs = Object.entries(legend).map(([k, v]) => `"${k}" = (${v},/area/zone)`).join('\n');
  return `${defs}\n\n(1,1,1) = {"\n${rows.join('\n')}\n"}\n`;
}
const LEGEND = {
  s: '/turf/floor/beach/sand', w: '/turf/floor/beach/water', g: '/turf/floor/grass', m: '/turf/floor/moss', c: '/turf/floor/carpet',
  p: '/turf/floor', X: '/turf/wall', u: '/turf/floor/grass{set_update_icon = "grass"}', r: '/turf/floor/grass{initial_flooring = pick(1,2)}',
  d: '/obj/structure/sewer_piece/drain/ditch,/turf/floor/beach/sand', a: '/obj/structure/aqueduct,/turf/floor/beach/sand',
  q: '/obj/structure/aqueduct/qanat,/turf/floor/beach/sand', k: '/obj/structure/sewer_piece/cesspit,/turf/floor/beach/sand',
  l: '/obj/structure/sink/well,/turf/floor/beach/sand', f: '/obj/structure/sewer_piece/drain/floor,/turf/floor/beach/sand',
  D: '/obj/structure/sewer_piece/drain/ditch{clogged = 1},/turf/floor/beach/sand',
  O: '/obj/structure/sewer_piece/drain/ditch{icon_state = "ditch15"},/turf/floor/beach/sand',
  n: '/obj/structure/aqueduct{junction_icon = 0},/turf/floor/beach/sand',
};
// Straight shore along y=1..2, a 2x2 pond (convex corners), and an inlet at x=6 (concave corners).
const SHORE = parseDmm(dmm(LEGEND, ['sssssss', 'sssssss', 'swwssss', 'swwssws', 'sssssws', 'wwwwwww', 'wwwwwww']));
const FLOORS = parseDmm(dmm(LEGEND, ['ggpcc', 'Xmgcg', 'gggcc', 'pgggg']));
const CHANNELS = parseDmm(dmm(LEGEND, ['sdssaq', 'ddsdaa', 'dsssas', 'wwwwww']));
const ODD = parseDmm(dmm(LEGEND, ['DlOfnu', 'ksssss']));

/** What the resolver derives for the top atom of `kind` on a tile. */
function joined(map, x, y, kind = 'turf') {
  const cell = map.inspectCell(x, y, 1).atoms;
  const index = kind === 'turf' ? cell.findLastIndex(a => a.path.startsWith('/turf')) : cell.findIndex(a => a.path.startsWith('/obj'));
  const atom = cell[index];
  return renderer.derive({ map, x, y, z: 1, atom, index, cell, kind, ap: renderer.appearance(atom) });
}
const edges = (map, x, y) => (joined(map, x, y)?.overlays ?? []).map(o => `${o.icon_state}:${o.dir}`);
const junction = (map, x, y) => joined(map, x, y, 'obj');

test('join fixture icons are reproducible from the generator', async () => {
  for (const [file, make] of Object.entries(ICONS)) assert.deepEqual(await readFile(`${ROOT}/${file}`), make(), file);
});
test('the join profile follows the type tree and can be chosen or turned off', async () => {
  assert.equal(renderer.joins.profile, 'civ13');
  assert.deepEqual(renderer.joins.rules, ['floor edges', 'drains', 'aqueducts', 'tables']);
  const plain = parseTypeTree(await readFile('fixtures/render/tree.xml', 'utf8'));
  assert.equal(detectJoinProfile(plain), 'none');
  assert.deepEqual(joinResolver(plain, () => null, new Map(), resolveVar).rules, []);
  assert.throws(() => joinResolver(plain, () => null, new Map(), resolveVar, { profile: 'tg' }), /joins must be one of/);
  assert.deepEqual(JOIN_PROFILE_NAMES, ['auto', 'none', 'civ13']);
  const off = await loadRenderer({ root: ROOT, dme: DME, treeFile: TREE, joins: 'none' });
  assert.equal(off.derive, null);
});

// Expectations follow /turf/floor/update_icon() in Civ13's floor_icon.dm; the same rules were
// checked overlay for overlay against a booted Civ13 world (see the PR).
test('shoreline: sand shows the water edge, water shows its own, convex corners stay plain', () => {
  assert.deepEqual(edges(SHORE, 4, 3), ['seashallow_edges:1']); // straight shore, water to the south
  assert.deepEqual(edges(SHORE, 4, 4), ['seashallow_edges:4']); // pond to the west
  assert.deepEqual(edges(SHORE, 3, 3), ['seashallow_edges:2', 'seashallow_edges:1']); // water north and south
  assert.equal(joined(SHORE, 4, 6), null); // only a diagonal pond corner: water has no corner overlays
  // Inlet mouth: sand with water south and east gets both edges and the outer corner.
  assert.deepEqual(edges(SHORE, 5, 3), ['seashallow_edges:1', 'seashallow_edges:8', 'seashallow_edges:9']);
  // Water beside sand (tier 2 against 3) keeps its own edge, flipped north/south.
  assert.deepEqual(edges(SHORE, 6, 3), ['seashallow_edges:4', 'seashallow_edges:8']);
  assert.deepEqual(edges(SHORE, 6, 4), ['seashallow_edges:2', 'seashallow_edges:4', 'seashallow_edges:8', 'seashallow_edges:6', 'seashallow_edges:10']);
  // Past the map edge counts as no turf: the tile shows its own edge there.
  assert.deepEqual(edges(SHORE, 4, 7), ['sand_edges:2']);
  assert.deepEqual(edges(SHORE, 1, 1), ['seashallow_edges:1', 'seashallow_edges:8', 'seashallow_edges:9']);
});
test('tiers, inner corners and self-smoothing floors', () => {
  // Moss (tier 6, with corners) bleeds onto grass, reversed because its base is not grass.
  assert.deepEqual(edges(FLOORS, 2, 2), ['moss_edges:2']);
  // Carpet is tier 0: grass beside it shows its own edge.
  assert.deepEqual(edges(FLOORS, 3, 2), ['grass_edges:4']);
  // Moss beside a wall shows its own edge, and an inner corner toward the bare plating.
  assert.deepEqual(edges(FLOORS, 2, 3), ['moss_edges:8', 'moss_corners:6']);
  // SMOOTH_ONLY_WITH_ITSELF: edges wherever the neighbour is not carpet, unflipped.
  assert.deepEqual(edges(FLOORS, 4, 3), ['carpet_edges:4', 'carpet_edges:8']);
  assert.deepEqual(edges(FLOORS, 4, 4), ['carpet_edges:1', 'carpet_edges:8', 'carpet_edges:9', 'carpet_corners:6']);
  assert.equal(joined(FLOORS, 1, 3), null); // a wall is not a floor
});
test('drain ditches and aqueducts take their junction from cardinal neighbours', () => {
  assert.equal(junction(CHANNELS, 1, 3).icon_state, 'ditch6'); // bend: south and east
  assert.equal(junction(CHANNELS, 2, 3).icon_state, 'ditch9'); // bend: north and west
  assert.equal(junction(CHANNELS, 2, 4).icon_state, 'ditch2'); // end
  assert.equal(junction(CHANNELS, 4, 3).icon_state, 'ditch0'); // the gap stays open
  const outfall = junction(CHANNELS, 1, 2);
  assert.equal(outfall.icon_state, 'ditch1');
  assert.deepEqual(outfall.overlays.map(o => `${o.icon_state}:${o.dir}`), ['outfall:2']);
  assert.equal(junction(CHANNELS, 5, 3).icon_state, 'channel7'); // T-junction
  assert.equal(junction(CHANNELS, 5, 4).icon_state, 'channel6'); // a qanat still counts as a neighbour
  assert.equal(junction(CHANNELS, 6, 3).icon_state, 'channel9');
  assert.equal(junction(CHANNELS, 6, 4), null); // the qanat overrides the proc: left alone
});
test('tables of one look on one storey draw as one top', () => {
  const T = { t: '/obj/structure/table,/turf/floor', o: '/obj/structure/table/wood,/turf/floor', r: '/obj/structure/table/rack,/turf/floor', p: '/turf/floor',
    u: '/obj/structure/table{storey_fitting = 2},/turf/floor', v: '/obj/structure/table,/obj/structure/window{dir = 4},/turf/floor' };
  const map = parseDmm(dmm(T, ['tttpvt', 'tttpot', 'tttpru', 'pppppp', 'ttpppp', 'tppppp']));
  const look = (x, y) => { const j = junction(map, x, y); return `${j.icon_state}:${j.dir}`; };
  assert.equal(look(2, 5), 'table_middle:2'); // the middle of a 3x3 top
  assert.equal(look(1, 6), 'table_dir:6'); // its corner, filled
  assert.equal(look(2, 6), 'table_dir:2'); // its north side
  assert.equal(look(1, 5), 'table_dir:4');
  assert.equal(look(1, 2), 'table_1tilethick:6'); // an L: the tile inside the bend is bare
  assert.equal(look(2, 2), 'table_1tileendtable:8');
  assert.equal(look(5, 6), 'table:2'); // a window on its east side, wood to the south
  assert.equal(look(6, 6), 'table_1tileendtable:2');
  assert.equal(look(6, 5), 'table_1tileendtable:1'); // the table to the south is on another storey
  assert.equal(look(5, 5), 'wood:2'); // wood never joins steel
  assert.equal(junction(map, 5, 4), null); // racks keep their own state
});
test('three joined sides follow the game: art for one filled corner only when no other is filled', () => {
  assert.deepEqual(tableLook(7, 16), ['_dir3', 8]);
  assert.deepEqual(tableLook(7, 16 | 64), ['_dir2', 4]);
  assert.deepEqual(tableLook(7, 16 | 32 | 128), ['_dir', 4]);
  assert.deepEqual(tableLook(11, 64), ['_dir3', 5]);
  assert.deepEqual(tableLook(13, 128), ['_dir3', 6]);
  assert.deepEqual(tableLook(14, 32), ['_dir3', 1]);
  assert.deepEqual(tableLook(14, 0), ['_dir2', 2]);
});
test('authored vars: clog overlay, kept icon_state, fixed floors and what is not modelled', () => {
  const clogged = junction(ODD, 1, 2);
  assert.equal(clogged.icon_state, 'ditch2'); // the cesspit below joins; the well beside does not
  assert.deepEqual(clogged.overlays.map(o => o.icon_state), ['clog']);
  assert.ok(clogged.notes.some(n => n.code === 'join-unmodelled' && n.detail === 'ditch join to a well runoff'));
  const kept = junction(ODD, 3, 2);
  assert.equal(kept.icon_state, undefined);
  assert.ok(kept.notes.some(n => n.code === 'join-kept-override'));
  assert.equal(junction(ODD, 4, 2), null); // floor drains draw their own way
  assert.equal(junction(ODD, 5, 2), null); // junction_icon = 0
  assert.equal(joined(ODD, 6, 2), null); // set_update_icon fixes the look
  const unknown = parseDmm(dmm(LEGEND, ['rs']));
  assert.deepEqual(joined(unknown, 1, 1).notes, [{ code: 'join-unresolved', detail: '/turf/floor/grass.initial_flooring' }]);
});

const pixel = (png, tile, x, y, iconSize = 8) => { const img = decodePng(png); const i = ((y) * img.width + (tile - 1) * iconSize + x) * 4; return [...img.rgba.subarray(i, i + 4)]; };
test('a crop reads the tiles around it, and the map text is never changed', async () => {
  const text = dmm(LEGEND, ['sssssss', 'sssssss', 'swwssss', 'swwssws', 'sssssws', 'wwwwwww', 'wwwwwww']);
  const crop = await renderMap(renderer, { root: ROOT, mapText: text, x1: 4, y1: 3, x2: 4, y2: 3 });
  assert.deepEqual(pixel(crop.png, 1, ...marker(1)), COLOURS.waterEdge); // the water is outside the crop
  assert.deepEqual(pixel(crop.png, 1, 0, 0), COLOURS.sand);
  assert.ok(crop.result.diagnostics.some(d => d.code === 'preview-join' && d.detail === 'floor edges'));
  assert.deepEqual(crop.provenance.joins, { profile: 'civ13', rules: ['floor edges', 'drains', 'aqueducts', 'tables'] });
  const plain = await renderMap(renderer, { root: ROOT, mapText: text, x1: 4, y1: 3, x2: 4, y2: 3, joins: false });
  assert.deepEqual(pixel(plain.png, 1, ...marker(1)), COLOURS.sand);
  assert.deepEqual(plain.provenance.joins, { profile: 'none', rules: [] });
});

test('the editor refreshes joined neighbours after paint, erase and undo', async () => {
  const core = coreDir(path.resolve('vscode/lib'));
  const model = await openMapModel({ text: dmm(LEGEND, ['ssss', 'sdds', 'ssss', 'ssss']), core });
  const s = await openSession({ text: () => model.text, root: ROOT, mapRelative: 'maps/joins.dmm', dme: DME, treeFile: TREE, core });
  const view = async () => Buffer.from((await s.render({ x1: 2, y1: 2, x2: 3, y2: 3, z: 1 })).png, 'base64');
  // Tiles (2,3) and (3,3) are the top row of the view; each ditch joins the other.
  let png = await view();
  assert.deepEqual(pixel(png, 1, ...marker(4)), COLOURS.ditch); assert.deepEqual(pixel(png, 2, ...marker(8)), COLOURS.ditch);
  // Erase the east ditch: the west one loses its arm.
  const erased = model.erase([{ x: 3, y: 3, z: 1 }]);
  png = await view();
  assert.notDeepEqual(pixel(png, 1, ...marker(4)), COLOURS.ditch);
  // Undo brings the join back.
  model.setCells(erased.before);
  png = await view();
  assert.deepEqual(pixel(png, 1, ...marker(4)), COLOURS.ditch);
  // Paint water south of the view's bottom-left tile: that sand tile (2,2) gets the water edge.
  const bottom = (p, x, y) => pixel(p, 1, x, y + 8);
  assert.notDeepEqual(bottom(png, ...marker(1)), COLOURS.waterEdge);
  model.place([{ x: 2, y: 1, z: 1 }], '/turf/floor/beach/water');
  png = await view();
  assert.deepEqual(bottom(png, ...marker(1)), COLOURS.waterEdge);
  // The saved patch holds only the painted tile, never derived appearance.
  assert.deepEqual(model.savePatch().edits.map(e => [e.x, e.y, e.set.join(',')]), [[2, 1, '/turf/floor/beach/water,/area/zone']]);
});

// Civ13 water_diagonal_joins(): water meeting water only across a corner draws a channel.
const DIAGONAL = parseDmm(dmm(LEGEND, ['gggg', 'ggwg', 'gwgg', 'gggg']));
const cuts = (map, x, y) => (joined(map, x, y)?.overlays ?? []).filter(o => o.mask).map(o => `${o.icon_state}/${o.mask.icon_state}`);
test('diagonal water joins: each water tile cuts its corner, each bank gets the water tip', async () => {
  assert.deepEqual(cuts(DIAGONAL, 2, 2), ['seashallow/join_ne']);
  assert.deepEqual(cuts(DIAGONAL, 3, 3), ['seashallow/join_sw']);
  assert.deepEqual(cuts(DIAGONAL, 3, 2), ['seashallow/nub_nw']);
  assert.deepEqual(cuts(DIAGONAL, 2, 3), ['seashallow/nub_se']);
  assert.deepEqual(cuts(DIAGONAL, 1, 1), []); // grass away from the pinch
  assert.deepEqual(cuts(SHORE, 4, 6), []); // sand banks: water already bleeds onto sand
  const mapText = dmm(LEGEND, ['gggg', 'ggwg', 'gwgg', 'gggg']);
  const on = await renderMap(renderer, { root: ROOT, mapText, x1: 2, y1: 2, x2: 3, y2: 3 });
  const off = await renderMap(renderer, { root: ROOT, mapText, x1: 2, y1: 2, x2: 3, y2: 3, joins: false });
  const at = (png, x, y) => { const img = decodePng(png); const i = (y * img.width + x) * 4; return [...img.rgba.subarray(i, i + 4)]; };
  // The bank south-east of the pinch (bottom-right tile) shows water in its north-west corner.
  assert.deepEqual(at(on.png, 8, 8), COLOURS.seashallow);
  assert.deepEqual(at(on.png, 10, 10), COLOURS.grass);
  assert.deepEqual(at(off.png, 8, 8), COLOURS.grass);
});
