import test from 'node:test'; import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises'; import { spawnSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { ROOM_ASK_MAX, ROOM_ASK_SCHEMA, readRoomAsk, roomAskMessages, roomAskSchema } from '../src/room-ask.js';
import { drawHousePlan, readHousePlan, stairsClimb } from '../src/plan-picture.js';
import { planRoom, woodenPlan } from '../src/room-planner.js';
import { generateHousePlan } from '../src/house-plan.js';
import { decodePng } from '../src/png.js';
import { judgeRoomAsk } from '../scripts/room-ask-eval.js';
import { plannerFiles } from '../scripts/export-room-planner.js';

const form = (more = {}) => ({ is_building: true, storeys: ['workshop'], size: 'unsaid', width: 0, depth: 0, door: 'unsaid', walls: 'unsaid', wooden_furniture_only: false, cannot: [], ...more });
/** A flat 32 by 32 tile, its colour the state's own; remembers what was drawn. */
const flat = (drawn = []) => (file, state, dir) => { drawn.push(`${state}@${dir}`); return { width: 32, height: 32, rgba: new Uint8Array(4096).fill(state === 'wood_table' ? 255 : 128) }; };

test('the request goes out last, on one line, and never too long', () => {
  const messages = roomAskMessages('a small\nsmithy');
  assert.equal(messages[0].role, 'system'); assert.equal(messages.at(-1).content, 'Request: a small smithy');
  for (const m of messages.filter(m => m.role === 'assistant')) { const f = JSON.parse(m.content); assert.deepEqual(Object.keys(f).sort(), [...ROOM_ASK_SCHEMA.required].sort()); readRoomAsk(f); }
  assert.throws(() => roomAskMessages(' '), /what the room is for/); assert.throws(() => roomAskMessages('x'.repeat(ROOM_ASK_MAX + 1)), /under 400/);
});

test('a filled form becomes a brief, with defaults for what was not said', () => {
  assert.deepEqual(readRoomAsk(form()), { brief: { width: 7, height: 6, storeys: ['workshop'], door: 'S' }, material: 'timber', wooden: false, said: { size: false, door: false, walls: false }, cannot: [] });
  const asked = readRoomAsk(JSON.stringify(form({ width: 30, depth: 2, door: 'east', walls: 'stone', cannot: ['a  moat'] })));
  assert.deepEqual([asked.brief.width, asked.brief.height, asked.brief.door, asked.material], [18, 3, 'E', 'stone']);
  assert.deepEqual(asked.cannot, ['a moat', '30 by 2 tiles: made 18 by 3']);
  assert.equal(readRoomAsk(form({ is_building: false })), null);
  for (const bad of ['no', '{}', form({ storeys: ['dungeon'] }), form({ storeys: Array(5).fill('hall') })]) assert.throws(() => readRoomAsk(bad), { name: 'RoomAskError' });
});

test('a request that names a room cannot be filled in as no building, and a mood is not left out of a plan', async () => {
  const sets = JSON.parse(await readFile(new URL('./fixtures/room-ask/requests.json', import.meta.url), 'utf8'));
  const sure = ask => JSON.stringify(roomAskSchema(ask).properties.is_building.enum) === '[true]';
  for (const ask of ['a cozy tavern with beds upstairs', 'A small stone smithy with a bedroom upstairs', 'can you make me a house', 'tavern. Change: make it bigger']) { assert.ok(sure(ask), ask); assert.equal(roomAskSchema(ask).properties.storeys.minItems, 1); }
  for (const r of [...sets.practice, ...sets.test].filter(r => r.room === false)) assert.equal(roomAskSchema(r.ask), ROOM_ASK_SCHEMA, r.ask);
  for (const ask of ['how do I build a house', 'where is the tavern?', 'demolish the inn', 'hello']) assert.ok(!sure(ask), ask);
  assert.deepEqual(readRoomAsk(form({ cannot: ['cozy', 'warm and cosy', 'warm bath', 'a moat'] })).cannot, ['warm bath', 'a moat']);
});

test('small rooms keep the foot of the stairs open to the room, and the stairs are drawn the way they climb', () => {
  for (const [width, height] of [[4, 4], [5, 5], [6, 5]]) for (const door of ['N', 'S', 'E', 'W']) for (const purpose of ['workshop', 'kitchen', 'inn', 'store']) for (let seed = 1; seed <= 4; seed++) {
    const { code, set } = generateHousePlan({ width, height, door, storeys: [purpose, 'bedroom'], seed: String(seed) }, { material: 'stone' });
    const what = `${purpose} ${width}x${height} ${door} ${seed}`, storeys = readHousePlan(code), [ground] = storeys, { cell, foot, top } = set.houses[0].links[0];
    const find = piece => [...ground].find(([, c]) => c.piece === piece)[0].split(',').map(Number), stairs = find('U'), door0 = find('D');
    const open = c => c?.piece === '-' && ['', 'a', 's', 'd'].includes(c.furniture), seen = new Set([String(door0)]), todo = [door0];
    while (todo.length) { const [x, y] = todo.pop(); for (const c of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) if (!seen.has(String(c)) && open(ground.get(String(c)))) { seen.add(String(c)); todo.push(c); } }
    assert.ok(seen.has(String([stairs[0] + foot[0] - cell[0], stairs[1] + foot[1] - cell[1]])), what);
    assert.equal(stairsClimb(storeys, 0, ...stairs), top[0] > cell[0] ? 4 : 2, what);
  }
});

test('the test requests are 50, none of them practised on, and the judge can tell right from wrong', async () => {
  const sets = JSON.parse(await readFile(new URL('./fixtures/room-ask/requests.json', import.meta.url), 'utf8'));
  assert.equal(sets.test.length, 50);
  const practised = new Set([...sets.practice.map(r => r.ask), ...roomAskMessages('x').map(m => m.content.replace('Request: ', ''))]);
  for (const r of sets.test) assert.ok(!practised.has(r.ask), r.ask);
  const want = { ask: 'x', storeys: ['workshop'], walls: 'stone' };
  assert.deepEqual(judgeRoomAsk(want, form({ walls: 'stone' })), []);
  assert.deepEqual(judgeRoomAsk(want, form()), ['walls unsaid']);
  assert.deepEqual(judgeRoomAsk({ ask: 'x', room: false }, form()), ['took it for a building']);
});

test('a plan is drawn a storey at a time, joined walls, chairs facing their table', () => {
  const { code } = generateHousePlan({ width: 7, height: 6, storeys: ['inn', 'bedroom'], seed: 'a' }, { material: 'stone' });
  const drawn = [], pics = drawHousePlan(code, flat(drawn));
  assert.deepEqual(pics.map(p => [p.storey, p.width, p.height]), [[1, 11 * 32, 10 * 32], [2, 11 * 32, 10 * 32]]);
  assert.ok(pics.every(p => p.rgba.length === p.width * p.height * 4));
  // two storeys of four corners, each joined to its two neighbours only
  for (const mask of [6, 10, 5, 9]) assert.equal(drawn.filter(d => d === `new_stonebrick${mask}@2`).length, 2, `corner ${mask}`);
  assert.ok(drawn.includes('wood@2') && drawn.includes('wood_stairs@4'));
  const chair = `C13HOUSE/1/x/1,5,5,1,w-wt;1,6,5,1,w-wa/`; drawn.length = 0; drawHousePlan(chair, flat(drawn));
  assert.ok(drawn.includes('chair@8'));
  for (const bad of ['', 'C13HOUSE/2/x/1,1,1,1,w-w/', 'C13HOUSE/1/x//', 'C13HOUSE/1/x/1,19,1,5,w-w/', 'C13HOUSE/1/x/9,1,1,1,w-w/', 'C13HOUSE/1/x/1,1,1,1,w/']) assert.throws(() => readHousePlan(bad), { name: 'PlanPictureError' }, bad);
  assert.throws(() => drawHousePlan(chair, () => null), /No sprite/);
});

test('the planner answers a form or a pick with the plan and a picture of each storey', () => {
  const sprites = () => flat();
  assert.equal(planRoom({ op: 'ask', request: 'a barn' }).messages.at(-1).content, 'Request: a barn');
  const made = planRoom({ op: 'room', answer: form({ storeys: ['store', 'living'], cannot: ['a moat'] }), root: '/x', seed: 4 }, sprites);
  assert.ok(made.ok && made.code.startsWith('C13HOUSE/1/')); assert.deepEqual(made.cannot, ['a moat']);
  assert.deepEqual(made.pictures.map(p => p.purpose), ['store', 'living']);
  const png = decodePng(Buffer.from(made.pictures[0].png, 'base64')); assert.equal(png.width, 11 * 64);
  const again = planRoom({ op: 'room', room: made.room, root: '/x', seed: 4 }, sprites), other = planRoom({ op: 'room', room: made.room, seed: 5 });
  assert.equal(again.code, made.code); assert.notEqual(other.code, made.code); assert.deepEqual(other.pictures, []);
  assert.equal(planRoom({ op: 'room', answer: form({ is_building: false }) }).reason, 'not-a-building');
  assert.equal(planRoom({ op: 'room', answer: 'sorry' }).reason, 'words');
  for (const room of [{}, { storeys: ['inn'], width: 2, height: 9 }, { storeys: ['inn', 'inn'], width: 3, height: 9 }, { storeys: ['inn'], width: 7, height: 6, door: 'Q' }, { storeys: ['inn'], width: 7, height: 6, walls: 'straw' }]) assert.equal(planRoom({ op: 'room', room }).reason, 'words');
});

test('wooden furniture only: no stove and no metal rack, the rest as it was', () => {
  assert.equal(woodenPlan('C13HOUSE/1/r_v/1,1,1,2,w-wv;1,3,1,1,w-wr;1,4,1,1,wDw/'), 'C13HOUSE/1/r_v/1,1,1,2,w-wh;1,3,1,1,w-wf;1,4,1,1,wDw/');
  const things = room => readHousePlan(planRoom({ op: 'room', room, seed: 1 }).code).flatMap(s => [...s.values()].map(c => c.furniture)).join('');
  const room = { storeys: ['kitchen', 'store'], width: 9, height: 7 };
  assert.match(things(room), /v/); assert.doesNotMatch(things({ ...room, wooden: true }), /[vr]/);
});

test('it runs as a program, and the export finds all it needs', async () => {
  const run = input => spawnSync(process.execPath, [fileURLToPath(new URL('../src/room-planner.js', import.meta.url))], { input, encoding: 'utf8' });
  assert.equal(JSON.parse(run('{"op":"room","room":{"storeys":["hall"],"width":10,"height":8}}').stdout).room.walls, 'timber');
  assert.notEqual(run('nonsense').status, 0);
  assert.deepEqual(await plannerFiles(), ['dmi.js', 'house-plan.js', 'image.js', 'pillar-layouts.js', 'pillars.js', 'plan-picture.js', 'png.js', 'room-ask.js', 'room-gen.js', 'room-planner.js', 'rooms.js']);
});
