import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRoomSet, validateRoomSet, resolveRoomProfile, lightPlan, RoomSetError } from '../src/rooms.js';

// A one-room workshop, 5x4 inside, door in the south wall onto a lane, window east, no power.
function cottage() {
  return {
    name: 'test cottage', box: [0, 0, 6, 5], street: [[3, 6]], electric: false, links: [],
    levels: [{
      purpose: 'workshop', doors: [{ x: 3, y: 5 }], windows: [[6, 2]],
      items: [{ kind: 'workbench', x: 1, y: 1 }, { kind: 'shelf', x: 5, y: 1 }, { kind: 'barrel', x: 1, y: 4 }, { kind: 'crate', x: 5, y: 4 }, { kind: 'stool', x: 2, y: 1 }],
    }],
  };
}
const set = (houses, yards = []) => ({ kind: 'byond-devtools-room-set', schemaVersion: 1, houses, yards });
const rules = r => r.problems.map(p => p.rule);
const texts = r => r.problems.map(p => p.text);

test('a furnished workshop with a way in passes', () => {
  const r = checkRoomSet(set([cottage()]));
  assert.deepEqual(r.problems, []);
  assert.equal(r.passed, true); assert.equal(r.profile, 'civ13');
});

test('ways in and routes: R1, R2, R4', () => {
  const h = cottage(); h.street = [];
  assert.deepEqual(rules(checkRoomSet(set([h]))), ['R1', 'R4', 'R4', 'R4', 'R4', 'R4']);   // with no way in, nothing inside can be reached
  const corner = cottage(); corner.levels[0].doors.push({ x: 0, y: 0 });
  assert.ok(texts(checkRoomSet(set([corner]))).includes('test cottage, storey 0: R2 door (0, 0) is not in a wall run'));
  const walled = cottage(); walled.levels[0].items.push({ kind: 'rack', x: 2, y: 4 }, { kind: 'rack', x: 3, y: 4 }, { kind: 'rack', x: 4, y: 4 });
  const t = texts(checkRoomSet(set([walled])));
  assert.ok(t.includes('test cottage, storey 0: R9 something stands inside door (3, 5)'));
  assert.ok(t.some(x => /R4 \d+ floor tiles are sealed off/.test(x)) || t.some(x => x.includes('R4')), t.join('\n'));
});

test('purpose, light and furnishing: R5, R6, R7, R11', () => {
  const bare = cottage(); bare.levels[0].items = [{ kind: 'workbench', x: 1, y: 1 }]; bare.levels[0].windows = [];
  const t = texts(checkRoomSet(set([bare])));
  assert.ok(t.includes('test cottage, storey 0: R5 a workshop needs a storage'));
  assert.ok(t.includes('test cottage, storey 0: R6 no window and no lamp'));
  assert.ok(t.includes('test cottage, storey 0: R7 barren: only 1 things on 20 tiles'));
  assert.ok(t.includes('test cottage, storey 0: R7 the south-east quarter is empty'));
  const odd = cottage(); odd.levels[0].purpose = 'attic';
  assert.ok(texts(checkRoomSet(set([odd]))).includes("test cottage, storey 0: R5 no known purpose ('attic')"));
  const full = cottage(); for (let x = 1; x <= 5; x++) for (const y of [2, 3]) if (x !== 3) full.levels[0].items.push({ kind: 'crate', x, y });
  assert.ok(rules(checkRoomSet(set([full]))).includes('R11'));
});

test('storeys: stairs, opening, chimney and upper doors (R3, R8, R9, R10)', () => {
  const h = cottage();
  h.levels[0].items.push({ kind: 'stove', x: 5, y: 2 });
  h.levels.push({ purpose: 'bedroom', windows: [[0, 2]], doors: [{ x: 6, y: 3 }],
    items: [{ kind: 'bed', x: 1, y: 1 }, { kind: 'dresser', x: 5, y: 1 }, { kind: 'bed', x: 1, y: 4 }, { kind: 'dresser', x: 5, y: 4 }], holes: [] });
  let t = texts(checkRoomSet(set([h])));
  assert.ok(t.includes('test cottage, storey 1: R3 no stairs up from the storey below'));
  assert.ok(t.includes('test cottage, storey 1: R8 no chimney over the stove at (5, 2)'));
  assert.ok(t.includes('test cottage, storey 1: R10 door (6, 3) opens onto nothing'));
  h.links.push({ kind: 'stairs', lower: 0, cell: [3, 2], foot: [3, 3], top: [3, 1] });
  h.levels[1].holes = [[3, 2]];
  h.levels[1].items.push({ kind: 'chimney', x: 5, y: 2 });
  h.levels[1].ledges = [[7, 3]];
  t = texts(checkRoomSet(set([h])));
  assert.deepEqual(t, []);
  h.levels[1].items.push({ kind: 'crate', x: 3, y: 2 });
  assert.ok(texts(checkRoomSet(set([h]))).includes('test cottage, storey 1: R9 crate at (3, 2) is in a stair opening'));
});

test('upgrades fit their rooms (U1-U6)', () => {
  const h = cottage(); const lv = h.levels[0];
  lv.doors[0].style = 'glazed';
  lv.carpets = [{ x0: 2, y0: 2, x1: 4, y1: 3 }];
  lv.paintings = [{ x: 3, y: 0 }];
  lv.shutters = [[6, 2], [6, 3]];
  const t = texts(checkRoomSet(set([h])));
  for (const want of ['U1 a glazed door does not fit a workshop', 'U5 carpet does not fit a workshop', 'U6 a painting does not fit a workshop', 'U4 shutters at (6, 3) are not on a ground window'])
    assert.ok(t.includes(`test cottage, storey 0: ${want}`), want);
});

test('power: fuse box, outlets, supply and poles (E1, E2, E3, E6, L1, L4)', () => {
  const h = cottage(); h.electric = true; h.levels[0].items.push({ kind: 'fridge', x: 4, y: 1 }, { kind: 'pendant', x: 1, y: 2 });
  const t = texts(checkRoomSet(set([h])));
  for (const want of ['test cottage, storey 0: E1 fridge at (4, 1) has no outlet within 3 tiles', 'test cottage, storey 0: E2 a powered building with no fuse box',
    'test cottage, storey 0: E2 no supply cable to the fuse box (call wire)', 'test cottage, storey 0: L4 ceiling lights with no light switch by the way in (call wire)',
    "test cottage, storey 0: L1 pendant at (1, 2) is not where the room's size puts it", 'test cottage: E3 a powered building with no pole or transformer near it'])
    assert.ok(t.includes(want), want);
  assert.deepEqual(lightPlan(validateRoomSet(set([h])).houses[0], 0), { kind: 'pendant', cells: [[3, 3]] });
});

test('yards: settings, paths, easements, loose goods and growth (O1-O4, S1, S5, G1, G3, G4, Z1)', () => {
  const yard = { name: 'the lane', setting: 'lane', path: [[3, 6], [3, 7], [3, 8]], extent: [8, 9], easements: [[0, 8], [1, 8]], zones: [[0, 8], [1, 8], [7, 0]],
    props: [{ kind: 'barrel', x: 7, y: 7 }, { kind: 'well', x: 3, y: 7 }, { kind: 'pole', x: 2, y: 8 }, { kind: 'sofa', x: 0, y: 7 }, { kind: 'tree', x: 5, y: 8 }, { kind: 'crate', x: 1, y: 8 }],
    grown: [{ kind: 'bush', x: 3, y: 8 }, { kind: 'bush', x: 7, y: 0 }] };
  const t = texts(checkRoomSet(set([cottage()], [yard])));
  for (const want of ['the lane: O2 well at (3, 7) stands on the path', 'the lane: O3 barrel at (7, 7) stands alone in the open', 'the lane: S1 pole at (2, 8) is not in an easement beside the street',
    'the lane: O4 sofa at (0, 7) is not an outdoor thing', 'the lane: O1 a lane has no tree', 'the lane: G3 bush grows on the path at (3, 8)', 'the lane: S5 crate at (1, 8) stands in an easement', 'the lane: G4 wild bush in kept ground at (7, 0)', 'the lane: G1 open grass is bare (0 of 20 tiles grown)', 'E6 poles feed nothing'])
    assert.ok(t.includes(want), `${want}\n${t.join('\n')}`);
  const street = { name: 'high street', setting: 'street', path: [[3, 6]], extent: null, props: [], grown: [] };
  const s = texts(checkRoomSet(set([cottage()], [street])));
  assert.ok(s.includes('high street: Z1 the door of test cottage at (3, 5) does not open onto a sidewalk'));
  assert.ok(s.includes('high street: G1 open ground not declared (call grow)'));
});

test('profiles extend civ13 by key; bad sets are refused with a path', () => {
  const p = resolveRoomProfile({ extends: 'civ13', name: 'mine', purposes: { forge: ['work', 'hearth'] }, furniture: { anvil: { role: 'work', blocks: true } } });
  assert.equal(p.name, 'mine'); assert.ok(p.purposes.kitchen && p.purposes.forge && p.furniture.anvil && p.furniture.table);
  assert.throws(() => resolveRoomProfile({ colours: {} }), /Unknown room profile key colours/);
  assert.throws(() => resolveRoomProfile('dwarves'), RoomSetError);
  const h = cottage(); h.levels[0].purpose = 'forge'; h.levels[0].items.push({ kind: 'anvil', x: 4, y: 4 }, { kind: 'oven', x: 5, y: 2 });
  assert.deepEqual(texts(checkRoomSet(set([h]), p)), []);
  assert.throws(() => checkRoomSet({ houses: [] }), /byond-devtools-room-set/);
  const bad = cottage(); bad.levels[0].items.push({ kind: 'throne', x: 2, y: 2 });
  assert.throws(() => checkRoomSet(set([bad])), /houses\[0\]\.levels\[0\]\.items\[5\]: unknown furniture "throne"/);
  const tiny = cottage(); tiny.box = [0, 0, 1, 5];
  assert.throws(() => checkRoomSet(set([tiny])), /houses\[0\]\.box/);
});

test('rooms CLI prints the report and exits 3 on a break', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rooms-cli-'));
  const good = join(dir, 'good.json'), bad = join(dir, 'bad.json');
  writeFileSync(good, JSON.stringify(set([cottage()])));
  const b = cottage(); b.street = []; writeFileSync(bad, JSON.stringify(set([b])));
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const ok = spawnSync(process.execPath, [cli, 'rooms', '--set', good], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr); assert.equal(JSON.parse(ok.stdout).data.passed, true);
  const no = spawnSync(process.execPath, [cli, 'rooms', '--set', bad, '--profile', 'civ13'], { encoding: 'utf8' });
  assert.equal(no.status, 3); assert.deepEqual(JSON.parse(no.stdout).data.rules, { R1: 1, R4: 5 });
  const unknown = spawnSync(process.execPath, [cli, 'rooms', '--set', good, '--profile', 'nope'], { encoding: 'utf8' });
  assert.equal(unknown.status, 1); assert.match(unknown.stderr, /Unknown --profile/);
});
