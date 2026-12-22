import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateRoomSet, ROOM_GEN_PURPOSES, RoomGenError } from '../src/room-gen.js';
import { checkRoomSet } from '../src/rooms.js';

test('every purpose, size and door gives a set that passes the room rules', () => {
  for (const purpose of ROOM_GEN_PURPOSES) for (const [width, height] of [[3, 3], [4, 6], [7, 5], [12, 9], [18, 18]]) for (const door of ['N', 'S', 'E', 'W']) {
    const { set } = generateRoomSet({ width, height, storeys: [purpose], door, seed: `${purpose}${width}` });
    assert.deepEqual(checkRoomSet(set).problems, [], `${purpose} ${width}x${height} ${door}`);
  }
});

test('storeys stack: stairs to each, and a chimney over every hearth', () => {
  for (const [width, height] of [[4, 4], [6, 9], [14, 10]]) for (const door of ['N', 'S', 'E', 'W']) {
    const { set } = generateRoomSet({ width, height, storeys: ['inn', 'kitchen', 'living', 'bedroom'], door, seed: 'tall' });
    assert.deepEqual(checkRoomSet(set).problems, [], `${width}x${height} ${door}`);
    const h = set.houses[0];
    assert.equal(h.links.length, 3);
    for (const [n, lv] of h.levels.entries()) for (const s of lv.items.filter(i => i.kind === 'stove')) {
      for (const up of h.levels.slice(n + 1)) assert.ok(up.items.some(i => i.kind === 'chimney' && i.x === s.x && i.y === s.y));
    }
  }
});

test('a smithy has its forge on an outside wall, an anvil by it and somewhere for the fuel', () => {
  for (const [width, height] of [[3, 3], [5, 5], [7, 6], [12, 9]]) for (let seed = 0; seed < 8; seed++) {
    const { set } = generateRoomSet({ width, height, storeys: width > 3 ? ['smithy', 'bedroom'] : ['smithy'], seed: String(seed) });
    assert.deepEqual(checkRoomSet(set).problems, [], `${width}x${height} ${seed}`);
    const [ground, up] = set.houses[0].levels, of = kind => ground.items.filter(i => i.kind === kind), [forge] = of('forge'), [anvil] = of('anvil');
    assert.deepEqual([of('forge').length, of('anvil').length], [1, 1]);
    assert.ok(Math.hypot(forge.x - anvil.x, forge.y - anvil.y) < 4, `${width}x${height} ${seed}`);
    assert.ok(ground.items.some(i => ['crate', 'barrel', 'rack', 'shelf'].includes(i.kind)));
    if (up) assert.ok(up.items.some(i => i.kind === 'chimney' && i.x === forge.x && i.y === forge.y));
  }
});

test('a bedroom never has more wardrobes or chests than beds', () => {
  for (const [width, height] of [[3, 3], [5, 5], [7, 6], [10, 8], [18, 18]]) for (let seed = 0; seed < 8; seed++) {
    const { items } = generateRoomSet({ width, height, storeys: ['bedroom'], seed: String(seed) }).set.houses[0].levels[0], of = kind => items.filter(i => i.kind === kind).length;
    assert.ok(of('bed') >= 1 && of('dresser') <= of('bed') && of('chest') <= of('bed'), `${width}x${height} ${seed}`);
  }
});

test('the same seed repeats a house and another seed changes it', () => {
  const brief = { width: 9, height: 7, storeys: ['living'] };
  assert.deepEqual(generateRoomSet({ ...brief, seed: 'a' }), generateRoomSet({ ...brief, seed: 'a' }));
  assert.notDeepEqual(generateRoomSet({ ...brief, seed: 'a' }).set, generateRoomSet({ ...brief, seed: 'b' }).set);
  const plain = generateRoomSet({ ...brief, seed: 'a', upgrades: false }).set.houses[0].levels[0];
  assert.deepEqual([plain.carpets, plain.shutters], [[], []]);
});

test('bad briefs are refused', () => {
  for (const [brief, message] of [[null, /A brief is/], [{ width: 2, height: 5 }, /3 to 18/], [{ width: 5, height: 5, storeys: ['throne room'] }, /Unknown purpose "throne room"/],
    [{ width: 3, height: 5, storeys: ['living', 'bedroom'] }, /at least 4 by 4/], [{ width: 5, height: 5, door: 'up' }, /door/], [{ width: 5, height: 5, colour: 'red' }, /Unknown brief key colour/]]) {
    assert.throws(() => generateRoomSet(brief), e => e instanceof RoomGenError && message.test(e.message));
  }
});

test('room-plan CLI writes a set that rooms passes, and never overwrites', () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-plan-')), cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const brief = join(dir, 'brief.json'), out = join(dir, 'set.json');
  writeFileSync(brief, JSON.stringify({ width: 8, height: 6, storeys: ['kitchen', 'bedroom'] }));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  const shown = run('room-plan', '--brief', brief);
  assert.equal(shown.status, 0, shown.stderr);
  assert.equal(run('room-plan', '--brief', brief, '--out', out).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), JSON.parse(shown.stdout).data.set);
  assert.equal(run('rooms', '--set', out).status, 0);
  assert.equal(run('room-plan', '--brief', brief, '--out', out).status, 1);
});
