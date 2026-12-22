#!/usr/bin/env node
/**
 * Copies the room planner (src/room-planner.js) and every module it imports into a game repository, so a
 * server host needs Node and nothing from here. The copies are never edited there.
 *
 *   node scripts/export-room-planner.js --out ../Civ13/tools/room-planner          # writes the files
 *   node scripts/export-room-planner.js --out ../Civ13/tools/room-planner --check  # exit 1 when they differ
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = fileURLToPath(new URL('../src/', import.meta.url));

/** The planner and what it imports from this repository, as file names under src/. */
export async function plannerFiles(first = 'room-planner.js') {
  const files = [first];
  for (const file of files) for (const [, next] of (await readFile(path.join(SOURCE, file), 'utf8')).matchAll(/^import .* from '\.\/([\w-]+\.js)';/gm)) if (!files.includes(next)) files.push(next);
  return files.sort();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const at = process.argv.indexOf('--out'), out = at > 0 ? process.argv[at + 1] : null, check = process.argv.includes('--check');
  if (!out) { console.error('Usage: node scripts/export-room-planner.js --out DIR [--check]'); process.exit(2); }
  const files = [['package.json', `${JSON.stringify({ name: 'room-planner', private: true, type: 'module', license: 'AGPL-3.0-only' }, null, 2)}\n`]];
  for (const file of await plannerFiles()) files.push([file, await readFile(path.join(SOURCE, file), 'utf8')]);
  if (!check) await mkdir(out, { recursive: true });
  let differ = 0;
  for (const [file, text] of files) {
    if (!check) { await writeFile(path.join(out, file), text); continue; }
    const there = await readFile(path.join(out, file), 'utf8').catch(() => null);
    if (there?.replace(/\r\n/g, '\n') !== text) { differ++; console.log(`${file} differs`); }
  }
  console.log(check ? `${files.length - differ} of ${files.length} files match` : `${files.length} files written`);
  process.exitCode = differ ? 1 : 0;
}
