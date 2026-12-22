#!/usr/bin/env node
// Generates the original icons for fixtures/joins/project (the preview join tests) and, with a
// BYOND install, records its type tree. Deterministic; re-running produces identical bytes.
//   node scripts/make-join-fixtures.js               regenerate icons
//   node scripts/make-join-fixtures.js --byond BIN   also re-record fixtures/joins/tree.xml
import { writeFile } from 'node:fs/promises';
import { encodePng } from '../src/png.js';

export const ROOT = 'fixtures/joins/project', DME = 'joins.dme', TREE = 'fixtures/joins/tree.xml';
// DMI direction order for 4- and 8-direction states.
export const DIR_ORDER = [2, 1, 4, 8, 6, 10, 5, 9];

function dmi(size, states, columns = 8) {
  const icons = states.reduce((n, s) => n + s.dirs, 0), rows = Math.ceil(icons / columns);
  const width = size * columns, height = size * rows, rgba = new Uint8Array(width * height * 4);
  let desc = `# BEGIN DMI\nversion = 4.0\n\twidth = ${size}\n\theight = ${size}\n`, n = 0;
  for (const s of states) {
    desc += `state = "${s.name}"\n\tdirs = ${s.dirs}\n\tframes = 1\n`;
    for (let d = 0; d < s.dirs; d++, n++) {
      const ox = (n % columns) * size, oy = Math.floor(n / columns) * size;
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) rgba.set(s.paint(x, y, DIR_ORDER[d]), ((oy + y) * width + ox + x) * 4);
    }
  }
  return encodePng({ width, height, rgba }, { text: { Description: desc + '# END DMI\n' } });
}
const CLEAR = [0, 0, 0, 0];
const solid = c => () => c;
/** The pixel a direction marks on an 8px tile: the middle of that side, or that corner. */
export function marker(dir) {
  const x = dir & 4 ? 7 : dir & 8 ? 0 : 3, y = dir & 1 ? 0 : dir & 2 ? 7 : 3;
  return [x, y];
}
const mark = c => (x, y, dir) => { const [mx, my] = marker(dir); return x === mx && y === my ? c : CLEAR; };
/** Junction art: a centre pixel plus one arm pixel toward each joined side. */
const junctionStates = (prefix, c) => Array.from({ length: 16 }, (_, mask) => ({ name: `${prefix}${mask}`, dirs: 1,
  paint: (x, y) => (x === 3 && y === 3) || [1, 2, 4, 8].some(d => (mask & d) && marker(d)[0] === x && marker(d)[1] === y) ? c : CLEAR }));

export const COLOURS = { plating: [60, 60, 60, 255], wall: [20, 20, 20, 255], grass: [40, 160, 40, 255], moss: [20, 100, 60, 255], carpet: [160, 30, 30, 255],
  sand: [210, 190, 130, 255], seashallow: [60, 120, 200, 255], grassEdge: [0, 255, 0, 255], mossEdge: [0, 255, 128, 255], mossCorner: [255, 255, 0, 255],
  carpetEdge: [255, 0, 0, 255], carpetCorner: [255, 128, 0, 255], sandEdge: [255, 220, 150, 255], waterEdge: [0, 0, 255, 255],
  ditch: [120, 70, 20, 255], drain: [90, 90, 90, 255], outfall: [0, 200, 255, 255], clog: [255, 0, 255, 255], channel: [200, 200, 200, 255], table: [150, 150, 170, 255] };
const C = COLOURS;
/** Table art: each state marks its direction, as the junction arms do. */
const tableStates = base => ['', '_1tileendtable', '_1tilethick', '_dir', '_dir2', '_dir3', '_middle'].map(s => ({ name: base + s, dirs: 8, paint: mark(C.table) }));
export const ICONS = {
  'icons/floors.dmi': () => dmi(8, [
    { name: 'plating', dirs: 1, paint: solid(C.plating) }, { name: 'wall', dirs: 1, paint: solid(C.wall) },
    { name: 'grass', dirs: 1, paint: solid(C.grass) }, { name: 'grass_edges', dirs: 8, paint: mark(C.grassEdge) },
    { name: 'moss', dirs: 1, paint: solid(C.moss) }, { name: 'moss_edges', dirs: 8, paint: mark(C.mossEdge) }, { name: 'moss_corners', dirs: 8, paint: mark(C.mossCorner) },
    { name: 'carpet', dirs: 1, paint: solid(C.carpet) }, { name: 'carpet_edges', dirs: 8, paint: mark(C.carpetEdge) }, { name: 'carpet_corners', dirs: 8, paint: mark(C.carpetCorner) }]),
  'icons/beach.dmi': () => dmi(8, [
    { name: 'sand', dirs: 1, paint: solid(C.sand) }, { name: 'sand_edges', dirs: 8, paint: mark(C.sandEdge) },
    { name: 'seashallow', dirs: 1, paint: solid(C.seashallow) }, { name: 'seashallow_edges', dirs: 8, paint: mark(C.waterEdge) }]),
  'icons/sewers.dmi': () => dmi(8, [...junctionStates('ditch', C.ditch), ...junctionStates('drain', C.drain),
    { name: 'outfall', dirs: 4, paint: (x, y, dir) => { const [mx, my] = marker(dir); return Math.abs(x - mx) + Math.abs(y - my) === 1 ? C.outfall : CLEAR; } },
    { name: 'clog', dirs: 1, paint: (x, y) => x === 4 && y === 4 ? C.clog : CLEAR },
    { name: 'floor_drain', dirs: 1, paint: (x, y) => x === 3 && y === 3 ? C.drain : CLEAR },
    { name: 'cesspit', dirs: 1, paint: (x, y) => x === 3 && y === 3 ? C.ditch : CLEAR },
    { name: 'well', dirs: 1, paint: (x, y) => x === 3 && y === 3 ? C.wall : CLEAR }]),
  // Diagonal water join masks (Civ13 water_diagonal_joins): white where the water shows, in that corner.
  'icons/turf/water_diagonal_join.dmi': () => dmi(8, ['ne', 'nw', 'se', 'sw'].flatMap(c => [['join_', 3], ['nub_', 2]].map(([p, n]) => ({ name: `${p}${c}`, dirs: 1,
    paint: (x, y) => (c[1] === 'e' ? x >= 8 - n : x < n) && (c[0] === 'n' ? y < n : y >= 8 - n) ? [255, 255, 255, 255] : CLEAR })))),
  'icons/aqueducts.dmi': () => dmi(8, [...junctionStates('channel', C.channel), { name: 'qanat', dirs: 1, paint: (x, y) => x === 3 && y === 3 ? C.channel : CLEAR }]),
  'icons/tables.dmi': () => dmi(8, [...tableStates('table'), ...tableStates('wood'), { name: 'rack', dirs: 1, paint: solid(C.table) }, { name: 'window', dirs: 4, paint: mark(C.wall) }]),
};

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('make-join-fixtures.js')) {
  for (const [file, make] of Object.entries(ICONS)) await writeFile(`${ROOT}/${file}`, make());
  console.log('wrote', Object.keys(ICONS).length, 'icons');
  const i = process.argv.indexOf('--byond');
  if (i > 0) {
    const { loadProjectTypes } = await import('../src/project.js');
    const p = await loadProjectTypes({ root: ROOT, dme: DME, binDir: process.argv[i + 1] });
    if (p.compiler.errorCount) throw new Error(p.compiler.errors.join('\n'));
    await writeFile(TREE, p.xml);
    console.log(`recorded ${TREE}`);
  }
}
