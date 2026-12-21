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
