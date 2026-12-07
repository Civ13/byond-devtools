#!/usr/bin/env node
// Generates the original icons for fixtures/heights/project (the terrain height tests) and, with a
// BYOND install, records its type tree. Deterministic; re-running produces identical bytes.
//   node scripts/make-height-fixtures.js               regenerate icons
//   node scripts/make-height-fixtures.js --byond BIN   also re-record fixtures/heights/tree.xml
import { writeFile } from 'node:fs/promises';
import { encodePng } from '../src/png.js';

export const ROOT = 'fixtures/heights/project', DME = 'heights.dme', TREE = 'fixtures/heights/tree.xml', MAP = 'maps/hills.dmm';

function dmi(size, states, columns = 32) {
  const rows = Math.ceil(states.length / columns), width = size * columns, height = size * rows, rgba = new Uint8Array(width * height * 4);
  let desc = `# BEGIN DMI\nversion = 4.0\n\twidth = ${size}\n\theight = ${size}\n`;
  states.forEach((s, n) => {
    desc += `state = "${s.name}"\n\tdirs = 1\n\tframes = 1\n`;
    const ox = (n % columns) * size, oy = Math.floor(n / columns) * size;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) rgba.set(s.paint(x, y), ((oy + y) * width + ox + x) * 4);
  });
  return encodePng({ width, height, rgba }, { text: { Description: desc + '# END DMI\n' } });
}
const solid = c => () => c;
export const COLOURS = { plating: [60, 60, 60, 255], grass: [40, 160, 40, 255], dirt: [120, 90, 50, 255], snow: [100, 100, 100, 255], water: [40, 80, 200, 255],
  wall: [20, 20, 20, 255], rock: [90, 80, 80, 255], boards: [150, 110, 60, 255], boardwall: [100, 70, 40, 255], pebble: [200, 200, 200, 255],
  shade: [0, 0, 0, 128], terrace: [255, 0, 0, 128] };
const C = COLOURS;
// Every state the game's sprite sheets have: shading keys (corner lights a-e, not "cccc") and
// terrace keys (rest 0/1, then four corner offsets 0-6 with at least one 0, crossing a level).
export const SHADE_STATES = [];
for (const a of 'abcde') for (const b of 'abcde') for (const c of 'abcde') for (const d of 'abcde') if (a + b + c + d !== 'cccc') SHADE_STATES.push(a + b + c + d);
export const TERRACE_STATES = [];
for (const rest of [0, 1]) for (let i = 0; i < 7 ** 4; i++) {
  const o = [Math.floor(i / 343), Math.floor(i / 49) % 7, Math.floor(i / 7) % 7, i % 7];
  if (Math.min(...o) === 0 && rest + Math.max(...o) >= 2) TERRACE_STATES.push(`${rest}${o.join('')}`);
}
// Shading darkens the top-left pixel, terrace lines redden the bottom-right one: easy to find.
export const ICONS = {
  'icons/ground.dmi': () => dmi(8, Object.keys(C).filter(k => k !== 'shade' && k !== 'terrace').map(name => ({ name, paint: solid(C[name]) }))),
  'icons/turf/terrain_shade.dmi': () => dmi(8, SHADE_STATES.map(name => ({ name, paint: (x, y) => x === 0 && y === 0 ? C.shade : [0, 0, 0, 0] }))),
  'icons/turf/terrain_terrace.dmi': () => dmi(8, TERRACE_STATES.map(name => ({ name, paint: (x, y) => x === 7 && y === 7 ? C.terrace : [0, 0, 0, 0] }))),
};

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('make-height-fixtures.js')) {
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
