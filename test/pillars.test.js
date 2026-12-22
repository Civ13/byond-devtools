import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fewestOnOneStorey, placePillars, unheld } from '../src/pillars.js';
import { generateRoomSet } from '../src/room-gen.js';
import { generateHousePlan } from '../src/house-plan.js';

// proved by scripts/pillar-proof.py: [width, height, fewest] for a house with storeys above
const PROVED = new Map(JSON.parse(readFileSync(new URL('./fixtures/pillars-fewest.json', import.meta.url), 'utf8')).flatMap(([w, h, n]) => [[`${w},${h}`, n], [`${h},${w}`, n]]));
const fewest = (w, h, storeys) => storeys > 1 ? PROVED.get(`${w},${h}`) : fewestOnOneStorey(w, h);
const middle = side => Math.floor((side + 1) / 2);
const mirrors = (places, side) => { const all = [...new Set(places)].sort((a, b) => a - b); return all.every((p, i) => Math.abs(p + all[all.length - 1 - i] - side - 1) <= (2 * i === all.length - 1 && side % 2 === 0 ? 1 : 0)); };

test('every size takes the fewest pillars there can be, and they hold the roof', () => {
  assert.equal(PROVED.size, 225);
  for (const storeys of [1, 2]) for (let w = storeys > 1 ? 4 : 3; w <= 18; w++) for (let h = storeys > 1 ? 4 : 3; h <= 18; h++) {
    // the door may stand one tile aside where the middle of its wall needs a pillar (the generator does the same)
    const [{ door, pillars }] = [0, 1].map(by => [middle(w) + by, h + 1]).filter(([x]) => x <= w).map(door => ({ door, pillars: placePillars({ width: w, height: h, storeys, door, keep: [[door[0], h]] }) })).sort((a, b) => a.pillars.length - b.pillars.length);
    assert.equal(pillars.length, fewest(w, h, storeys), `${w} by ${h}, ${storeys}`);
    assert.deepEqual(unheld({ width: w, height: h, pillars, upper: storeys > 1 }), []);
    assert.ok(mirrors(pillars.map(p => p[0]), w), `${w} by ${h} mirrors about the door: ${JSON.stringify(pillars)}`);
    // no two touch, and none stands where the door opens
    assert.ok(pillars.every((a, i) => pillars.every((b, j) => i === j || Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) > 1)));
    assert.ok(!pillars.some(([x, y]) => x === door[0] && y === h));
  }
});

test('one storey can do with no fewer: tiles seven apart never share a pillar', () => {
  for (let w = 3; w <= 18; w++) for (let h = 3; h <= 18; h++) {
    const apart = []; for (let y = 2; y < h; y += 7) for (let x = 2; x < w; x += 7) apart.push([x, y]);
    assert.equal(apart.length, fewestOnOneStorey(w, h));
  }
});

test('a small room keeps its floor clear: the pillar goes to the wall across from the door', () => {
  assert.deepEqual(placePillars({ width: 5, height: 5, door: [3, 6], keep: [[3, 5]] }), [[3, 1]]);
  assert.deepEqual(placePillars({ width: 5, height: 5, door: [6, 3], keep: [[5, 3]] }), [[1, 3]]);
  assert.deepEqual(placePillars({ width: 3, height: 1, door: [2, 2] }), []);
});

test('what may not be built on is left clear, and nobody is walled in', () => {
  const keep = [[1, 1], [2, 1], [3, 1], [6, 4]], pillars = placePillars({ width: 11, height: 4, storeys: 2, door: [6, 5], keep, holes: [[2, 1]] });
  assert.ok(!pillars.some(p => keep.some(k => k[0] === p[0] && k[1] === p[1])));
  assert.ok(!pillars.some(([x, y]) => x === 1 && y === 2), 'the corner behind the stairs can still be reached');
  assert.equal(placePillars({ width: 5, height: 5, door: [3, 6], keep: Array.from({ length: 25 }, (_, i) => [i % 5 + 1, Math.floor(i / 5) + 1]) }), null);
});

test('a generated house keeps to them: the same tiles on every storey, clear of furniture and windows', () => {
  for (const [w, h, storeys, door] of [[5, 5, 1, 'S'], [7, 6, 2, 'S'], [7, 11, 2, 'N'], [10, 8, 1, 'E'], [13, 10, 3, 'W'], [17, 11, 2, 'S'], [18, 18, 1, 'E']]) {
    const purposes = ['inn', 'living', 'bedroom'].slice(0, storeys), { set } = generateRoomSet({ width: w, height: h, storeys: purposes, door, seed: 'p' });
    const { pillars, levels, box } = set.houses[0], on = new Set(pillars.map(String));
    assert.equal(pillars.length, fewest(w, h, storeys), `${w} by ${h}`);
    for (const lv of levels) {
      assert.ok(!lv.items.some(i => on.has(`${i.x},${i.y}`)));
      for (const [x, y] of lv.windows) assert.ok(!on.has(`${x + (x === box[0]) - (x === box[2])},${y + (y === box[1]) - (y === box[3])}`), 'no pillar in front of a window');
    }
    assert.equal(generateHousePlan({ width: w, height: h, storeys: purposes, door, seed: 'p' }).supports, pillars.length * storeys);
  }
});
