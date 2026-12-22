import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateHousePlan, housePlanFromSet, HousePlanError, HOUSE_PLAN_SIDE } from '../src/house-plan.js';
import { generateRoomSet } from '../src/room-gen.js';
import { houseCatalogue, KINDS, SIZES, LAYOUTS } from '../scripts/house-catalogue.js';

/** The tiles of a code as {'storey,x,y': keys}; a tile drawn twice or off the sheet fails. */
function tiles(code) {
  const [head, version, name, runs, notes, ...rest] = code.split('/');
  assert.deepEqual([head, version, notes, rest], ['C13HOUSE', '1', '', []]); assert.match(name, /^[A-Za-z0-9'_-]{1,40}$/);
  const out = {};
  for (const run of runs.split(';')) {
    const [s, x, y, n, keys] = run.split(',');
    assert.match(keys, /^[ws-][TSNMDRU-][w-][teasdwnclfrbvgjy]?$/); assert.ok(keys !== '---' && !(keys[1] !== '-' && keys[3]), keys);
    for (let i = 0; i < +n; i++) { const k = `${s},${+x + i},${y}`; assert.ok(+x + i >= 1 && +x + i <= HOUSE_PLAN_SIDE && !(k in out), k); out[k] = keys; }
  }
  return out;
}

test('a small room: walls, a door, one support in the middle reach, a roof over it all', () => {
  const { code, supports } = generateHousePlan({ name: 'the "snug" / den', width: 5, height: 5, storeys: ['living'], seed: 'a' });
  const t = tiles(code), all = Object.values(t);
  assert.equal(all.length, 49); assert.ok(all.every(k => k[2] === 'w'));
  assert.equal(all.filter(k => k[1] === 'D').length, 1); assert.equal(all.filter(k => k[1] === 'R').length, supports); assert.equal(supports, 1);
  assert.equal(code.split('/')[2], 'the_snug__den');
});

test('storeys: stairs with the tile above left open, upper walls on a roof, founded from three up', () => {
  const t = tiles(generateHousePlan({ width: 9, height: 7, storeys: ['kitchen', 'living', 'bedroom'], seed: 'tall' }).code);
  for (const s of [1, 2]) {
    const stairs = Object.keys(t).filter(k => k[0] === String(s) && t[k][1] === 'U');
    assert.equal(stairs.length, 1);
    assert.equal(t[stairs[0]][2], '-');
    assert.ok(['--w', undefined].includes(t[`${s + 1}${stairs[0].slice(1)}`]));
  }
  for (const [k, keys] of Object.entries(t)) {
    const below = t[`${k[0] - 1}${k.slice(1)}`];
    if (k[0] !== '1' && (keys[1] !== '-' || keys[3])) assert.equal(below[2], 'w', k);
    if (k[0] === '1' && 'TNR'.includes(keys[1])) assert.equal(keys[0], 's', k);
  }
});

test('stone changes the walls, windows and ground floor, not the layout', () => {
  const brief = { width: 8, height: 6, storeys: ['workshop'], seed: 's' };
  const timber = tiles(generateHousePlan(brief).code), stone = tiles(generateHousePlan(brief, { material: 'stone' }).code);
  for (const [k, keys] of Object.entries(timber)) assert.equal(stone[k], keys.replace(/^w/, 's').replace(/^(.)T/, '$1S').replace(/^(.)N/, '$1M'));
  assert.throws(() => generateHousePlan(brief, { material: 'gold' }), HousePlanError);
});

test('the largest house fits the sheet, and what a plan cannot hold is refused', () => {
  tiles(generateHousePlan({ width: 18, height: 18, storeys: ['hall'], seed: 'big' }).code);
  const { set } = generateRoomSet({ width: 6, height: 6, storeys: ['living'] });
  assert.throws(() => housePlanFromSet({ houses: [] }), /one house/);
  const odd = structuredClone(set); odd.houses[0].levels[0].items.push({ kind: 'bell', x: 5, y: 5 });
  assert.throws(() => housePlanFromSet(odd), /has no bell/);
  const wide = structuredClone(set); wide.houses[0].box = [0, 0, 20, 8];
  assert.throws(() => housePlanFromSet(wide), /a sheet is 20 by 20/);
});

test('the catalogue has every kind and size, with different layouts, the same each time', () => {
  const made = houseCatalogue();
  for (const k of KINDS) for (const s of SIZES) {
    const list = made.plans[k.id][s.id];
    assert.equal(new Set(list).size, LAYOUTS);
    for (const drawing of list) assert.equal(Object.values(tiles(`C13HOUSE/1/x/${drawing}/`)).filter(keys => keys[1] === 'D').length, 1);
  }
  assert.deepEqual(houseCatalogue(), made);
});

test('room-plan --house-plan gives the code', () => {
  const brief = join(mkdtempSync(join(tmpdir(), 'house-plan-')), 'brief.json'), cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  writeFileSync(brief, JSON.stringify({ width: 7, height: 6, storeys: ['inn'] }));
  const run = (...args) => spawnSync(process.execPath, [cli, 'room-plan', '--brief', brief, ...args], { encoding: 'utf8' });
  const { data } = JSON.parse(run('--house-plan', 'stone').stdout);
  assert.ok(data.passed && data.set && tiles(data.housePlan.code));
  assert.match(run('--house-plan', 'straw').stderr, /timber or stone/);
});
