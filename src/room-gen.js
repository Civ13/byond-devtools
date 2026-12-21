/**
 * Room generator: a furnished, checked set from a short brief. Pure: brief in, set out.
 *
 * A brief is {name?, width, height, storeys: [purpose, ...], door?: 'S'|'N'|'E'|'W', seed?, upgrades?}:
 * the inside floor size (3-18 by 3-18), one purpose per storey (bottom first, at most 4), the wall the
 * front door is in. The generator lines the walls the way a lived-in room is laid out (the work or the
 * hearth first, storage along the walls, a table with its seats where the room has one), cuts windows
 * into the walls without the door, carries stairs up through the storeys and chimneys up from the
 * hearths, plumbs a kitchen or inn on the ground with a sink, pipe, drain and cesspit, and lays a yard
 * round the house (path from the door, kept verge, wild growth on the open grass).
 *
 * Every candidate is checked with `checkRoomSet`; it tries other arrangements from the seed until one
 * passes, and throws RoomGenError with the last breaks when none does. The output is an ordinary
 * room set (src/rooms.js), so it can be checked, drawn or turned into a game's own plan format.
 * Nothing here is electric: lights are windows (and lamps on tables where a room has no window).
 */
import { checkRoomSet, resolveRoomProfile } from './rooms.js';

export class RoomGenError extends Error {
  constructor(message, problems = []) { super(message); this.name = 'RoomGenError'; this.problems = problems; }
}

// What a room of each purpose holds, in the order it is placed. `wall` pieces stand against a wall,
// `centre` pieces in the open with seats round them; `fill` is what lines the remaining wall and
// `more` is what a big room has more of (a room with `tables` gets more tables).
const FIT = {
  kitchen: { wall: ['stove', 'shelf', 'barrel'], centre: 'table', seats: 'stool', fill: ['barrel', 'shelf', 'crate'] },
  living: { wall: ['shelf', 'dresser'], centre: 'table', seats: 'chair', fill: ['shelf', 'dresser'], soft: true },
  bedroom: { wall: ['bed', 'dresser', 'bed'], fill: ['dresser', 'shelf'], soft: true, more: 'bed' },
  workshop: { wall: ['workbench', 'shelf', 'workbench', 'crate'], seats: 'stool', fill: ['crate', 'barrel', 'rack', 'shelf'], more: 'workbench' },
  store: { wall: ['rack', 'rack', 'crate'], centre: 'table', fill: ['crate', 'barrel', 'rack'] },
  inn: { wall: ['stove', 'keg', 'shelf'], centre: 'table', seats: 'stool', fill: ['keg', 'barrel', 'shelf'], tables: 2 },
  hall: { wall: ['shelf'], centre: 'table', seats: 'chair', fill: ['shelf', 'crate'], tables: 2 },
};
export const ROOM_GEN_PURPOSES = Object.freeze(Object.keys(FIT));
const SIDES = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] };
const MARGIN = 3, TRIES = 200;
const PROFILE = resolveRoomProfile('civ13'), FURNITURE = PROFILE.furniture, USED = new Set(PROFILE.used);

function rng(seed) {   // mulberry32 over a string seed: the same brief always gives the same set
  let h = 1779033703;
  for (const ch of String(seed)) h = Math.imul(h ^ ch.charCodeAt(0), 3432918353), h = (h << 13) | (h >>> 19);
  return () => { h += 0x6D2B79F5; let t = h; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const shuffle = (list, r) => { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const key = (x, y) => `${x},${y}`;

/** Checks a brief and fills in its defaults. */
export function validateBrief(brief) {
  if (!brief || typeof brief !== 'object') throw new RoomGenError('A brief is {width, height, storeys: [purpose, ...]}');
  for (const k of Object.keys(brief)) if (!['name', 'width', 'height', 'storeys', 'door', 'seed', 'upgrades'].includes(k)) throw new RoomGenError(`Unknown brief key ${k}`);
  const { width, height } = brief;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 3 || height < 3 || width > 18 || height > 18) throw new RoomGenError('width and height are the inside floor size, 3 to 18 tiles');
  const storeys = brief.storeys ?? ['workshop'];
  if (!Array.isArray(storeys) || !storeys.length || storeys.length > 4) throw new RoomGenError('storeys: 1 to 4 purposes, bottom first');
  for (const p of storeys) if (!Object.hasOwn(FIT, p)) throw new RoomGenError(`Unknown purpose ${JSON.stringify(p)} (known: ${ROOM_GEN_PURPOSES.join(', ')})`);
  if (storeys.length > 1 && (width < 4 || height < 4)) throw new RoomGenError('A house with stairs needs at least 4 by 4 inside');
  const door = brief.door ?? 'S';
  if (!Object.hasOwn(SIDES, door)) throw new RoomGenError('door: N, S, E or W');
  const name = brief.name ?? `the ${storeys[0]}`;
  if (typeof name !== 'string' || !name || name.length > 60) throw new RoomGenError('name: 1 to 60 characters');
  return { name, width, height, storeys: [...storeys], door, seed: String(brief.seed ?? 'room'), upgrades: brief.upgrades !== false };
}

function attempt(b, r) {
  const x0 = MARGIN, y0 = MARGIN, x1 = x0 + b.width + 1, y1 = y0 + b.height + 1;
  const W = x1 + MARGIN + 1, H = y1 + MARGIN + 1;
  const inside = [], ringSet = new Set();
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) (x === x0 || x === x1 || y === y0 || y === y1 ? ringSet.add(key(x, y)) : inside.push([x, y]));
  const corner = (x, y) => (x === x0 || x === x1) && (y === y0 || y === y1);
  const wallOf = ([x, y]) => x === x0 ? 'W' : x === x1 ? 'E' : y === y0 ? 'N' : 'S';
  // the front door: the middle of its wall, give or take one
  const mid = (a, c) => Math.floor((a + c) / 2) + (r() < 0.5 || c - a < 4 ? 0 : (r() < 0.5 ? -1 : 1));
  const door = { S: [mid(x0, x1), y1], N: [mid(x0, x1), y0], E: [x1, mid(y0, y1)], W: [x0, mid(y0, y1)] }[b.door];
  const [ox, oy] = SIDES[b.door], doorIn = [door[0] - ox, door[1] - oy], doorOut = [door[0] + ox, door[1] + oy];
  const path = []; for (let p = doorOut; p[0] >= 0 && p[1] >= 0 && p[0] < W && p[1] < H; p = [p[0] + ox, p[1] + oy]) path.push(p);
  // stairs: along the wall opposite the door on even storeys and beside it on odd ones, climbing along it
  const links = [];
  const stairRow = n => {
    const away = (n % 2 === 0) === (b.door === 'S' || b.door === 'E');
    if (b.door === 'S' || b.door === 'N') { const y = away ? y0 + 1 : y1 - 1; return { cell: [x0 + 2, y], foot: [x0 + 1, y], top: [x0 + 3, y] }; }
    const x = away ? x0 + 1 : x1 - 1; return { cell: [x, y0 + 2], foot: [x, y0 + 1], top: [x, y0 + 3] };
  };
  for (let n = 0; n + 1 < b.storeys.length; n++) links.push({ kind: 'stairs', lower: n, ...stairRow(n) });
  const levels = b.storeys.map((purpose, n) => ({ purpose, items: [], doors: [], windows: [], holes: [], ledges: [], rows: [], pairs: [], shutters: [], carpets: [], paintings: [], cables: [], pipes: [], drains: [], waterWall: null }));
  levels[0].doors.push({ x: door[0], y: door[1] });
  for (const ln of links) levels[ln.lower + 1].holes.push(ln.cell);
  // tiles no furniture may take on each storey: the stairs, their foot and head, the door's way in
  const keep = levels.map(() => new Set());
  for (const ln of links) { for (const c of [ln.cell, ln.foot]) keep[ln.lower].add(key(...c)); for (const c of [ln.cell, ln.top]) keep[ln.lower + 1].add(key(...c)); }
  keep[0].add(key(...doorIn));
  // a small room can't spare more than the tiles themselves; a larger one leaves room round them
  const small = Math.min(b.width, b.height) < 6;
  if (!small) for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) keep[0].add(key(doorIn[0] + dx, doorIn[1] + dy));
  if (!small) for (const ln of links) for (const c of [ln.foot, ln.top]) for (const [dx, dy] of Object.values(SIDES)) keep[ln.lower + (c === ln.top ? 1 : 0)].add(key(c[0] + dx, c[1] + dy));
  // windows: every few tiles along each wall without the door, never in a corner or touching another
  for (const lv of levels) {
    const walls = Object.keys(SIDES).filter(s => !(lv === levels[0] && s === b.door));
    for (const s of shuffle(walls, r).slice(0, lv.purpose === 'store' ? 1 : 2)) {
      const run = [...ringSet].map(k => k.split(',').map(Number)).filter(c => wallOf(c) === s && !corner(...c)).sort((a, c) => a[0] - c[0] || a[1] - c[1]);
      for (let i = 1; i < run.length; i += 4) lv.windows.push(run[Math.min(i + Math.floor(r() * 2), run.length - 1)]);
    }
    const seen = new Set(); lv.windows = lv.windows.filter(c => { const k = key(...c); if (seen.has(k)) return false; seen.add(k); return true; });
    lv.windows = lv.windows.filter((c, i) => !lv.windows.some((d, j) => j < i && Math.abs(c[0] - d[0]) + Math.abs(c[1] - d[1]) === 1));
  }
  const byWall = c => Object.values(SIDES).some(([dx, dy]) => ringSet.has(key(c[0] + dx, c[1] + dy)));
  const plainWall = (lv, c) => Object.values(SIDES).map(([dx, dy]) => [c[0] + dx, c[1] + dy]).find(w => ringSet.has(key(...w)) && !corner(...w) && !lv.windows.some(q => q[0] === w[0] && q[1] === w[1]) && !lv.doors.some(d => d.x === w[0] && d.y === w[1]));
  const hearths = [];
  levels.forEach((lv, n) => {
    const fit = FIT[lv.purpose], taken = new Set(keep[n]);
    for (const h of hearths) taken.add(key(...h));                       // the chimney rises here
    for (const c of lv.holes) taken.add(key(...c));
    const put = (kind, c) => { lv.items.push({ kind, x: c[0], y: c[1] }); taken.add(key(...c)); };
    const free = c => !taken.has(key(...c)) && c[0] > x0 && c[0] < x1 && c[1] > y0 && c[1] < y1;
    // a blocking piece goes down only where everyone can still walk to every floor tile and stand
    // beside every piece in use (R4); the start is the way in on the ground and the stair head above
    const starts = n === 0 ? [doorIn] : links.filter(ln => ln.lower + 1 === n).map(ln => ln.top);
    const walkable = () => {
      const solid = new Set([...lv.items.filter(i => FURNITURE[i.kind].blocks).map(i => key(i.x, i.y)), ...lv.holes.map(c => key(...c))]);
      const seen = new Set(), todo = [];
      for (const s of starts) if (!solid.has(key(...s))) { seen.add(key(...s)); todo.push(s); }
      while (todo.length) {
        const c = todo.pop();
        for (const [dx, dy] of Object.values(SIDES)) { const q = [c[0] + dx, c[1] + dy], k = key(...q); if (!seen.has(k) && !solid.has(k) && q[0] > x0 && q[0] < x1 && q[1] > y0 && q[1] < y1) { seen.add(k); todo.push(q); } }
      }
      if (inside.some(c => !solid.has(key(...c)) && !seen.has(key(...c)))) return false;
      return lv.items.every(i => !USED.has(FURNITURE[i.kind].role) || Object.values(SIDES).some(([dx, dy]) => seen.has(key(i.x + dx, i.y + dy))));
    };
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, quarter = c => `${c[0] > mx ? 'E' : 'W'}${c[1] > my ? 'S' : 'N'}`;
    const floor = inside.length - lv.holes.length, things = () => lv.items.filter(i => !['lamp', 'sink'].includes(i.kind)).length;
    const empty = q => !lv.items.some(i => quarter([i.x, i.y]) === q && !['lamp', 'sink'].includes(i.kind));
    // in a small room every piece has to open up a new quarter (R7) and half the floor stays clear (R11)
    // elsewhere a tall piece keeps off the windows
    const tall = kind => PROFILE.tall.includes(kind);
    const prefer = (kind, spots) => tall(kind) && !small ? [...spots.filter(c => plainWall(lv, c)), ...spots.filter(c => !plainWall(lv, c))] : small ? [...spots.filter(c => empty(quarter(c))), ...spots.filter(c => !empty(quarter(c)))] : spots;
    const place = (kind, spots) => {
      if (things() + 1 > floor / 2) return null;
      for (const c of prefer(kind, spots)) {
        if (!free(c)) continue;
        put(kind, c);
        if (walkable()) return c;
        lv.items.pop(); taken.delete(key(...c));
      }
      return null;
    };
    const wallSpots = shuffle(inside.filter(c => byWall(c) && free(c)), r);
    for (const h of hearths) put('chimney', h);
    // a sink on the ground floor of a kitchen or inn: against plain wall, nearest the door
    if (n === 0 && (lv.purpose === 'kitchen' || lv.purpose === 'inn')) {
      const spot = inside.filter(c => free(c) && plainWall(lv, c)).sort((a, c) => (Math.abs(a[0] - doorIn[0]) + Math.abs(a[1] - doorIn[1])) - (Math.abs(c[0] - doorIn[0]) + Math.abs(c[1] - doorIn[1])))[Math.floor(r() * 2)];
      if (spot) { put('sink', spot); lv.waterWall = plainWall(lv, spot); }
    }
    // a hearth's chimney rises through every storey above, so it stays off their stairs too
    const flue = c => !levels.some((_, m) => m > n && keep[m].has(key(...c)));
    const extra = fit.more ? Array(Math.floor(floor / 50)).fill(fit.more) : [];
    for (const kind of small ? fit.wall.slice(0, fit.wall[0] === 'stove' || !fit.centre ? 2 : 1) : [...fit.wall, ...extra]) {
      const c = place(kind, kind === 'stove' ? wallSpots.filter(flue) : wallSpots); if (!c) continue;
      if (kind === 'stove') hearths.push(c);
      if (fit.seats && (kind === 'workbench')) { const s = Object.values(SIDES).map(([dx, dy]) => [c[0] + dx, c[1] + dy]).find(q => free(q) && !byWall(q)); if (s) put(fit.seats, s); }
    }
    if (fit.centre) {
      // in the open with room round it where there is room, else nearer the wall, else against it
      const sides = q => Object.values(SIDES).filter(([dx, dy]) => free([q[0] + dx, q[1] + dy])).length;
      const open = shuffle(inside.filter(c => free(c) && !byWall(c)), r);
      for (let t = 0; t < (small || !fit.tables ? 1 : fit.tables + Math.floor(floor / 60)); t++) {
        const c = place(fit.centre, [...open.filter(q => sides(q) >= 3), ...open.filter(q => sides(q) === 2), ...open, ...wallSpots]);
        if (!c) break;
        if (!fit.seats) continue;
        const beside = shuffle(Object.values(SIDES), r).map(([dx, dy]) => [c[0] + dx, c[1] + dy]);
        for (let seats = 0; seats < (small ? 1 : 2) && place(fit.seats, beside); seats++);
      }
    }
    if (!lv.windows.length) { const t = lv.items.find(i => i.kind === 'table' || i.kind === 'desk'); if (t) lv.items.push({ kind: 'lamp', x: t.x, y: t.y }); }
    // line the walls until the room is furnished: a tenth of the floor and something in every quarter
    for (const q of ['WN', 'EN', 'WS', 'ES']) {
      if (!inside.some(c => quarter(c) === q) || !empty(q)) continue;
      place(fit.fill[Math.floor(r() * fit.fill.length)], [...wallSpots, ...inside].filter(s => quarter(s) === q));
    }
    // stored goods stand together: a new piece goes beside one already there, up to three in a run
    const storage = (x, y) => lv.items.find(i => i.x === x && i.y === y && FURNITURE[i.kind].role === 'storage');
    const run = c => Math.max(...[[1, 0], [0, 1]].map(([dx, dy]) => { let k = 0; for (const s of [1, -1]) for (let d = s; storage(c[0] + dx * d, c[1] + dy * d); d += s) k++; return k; }));
    const want = Math.ceil(floor * (0.12 + r() * 0.06));
    while (things() < want) {
      const spots = wallSpots.filter(free), beside = spots.filter(c => run(c) > 0 && run(c) < 3);
      const mate = beside.length && Object.values(SIDES).map(([dx, dy]) => storage(beside[0][0] + dx, beside[0][1] + dy)).find(Boolean);
      const kind = mate && fit.fill.includes(mate.kind) && r() < 0.6 ? mate.kind : fit.fill[Math.floor(r() * fit.fill.length)];
      if (!place(kind, [...beside, ...spots])) break;
    }
    // upgrades that fit: a carpet under the seating of a soft room, shutters on the ground windows
    if (b.upgrades && fit.soft && fit.centre) {
      const t = lv.items.find(i => i.kind === fit.centre);
      const hard = new Set(lv.items.filter(i => !['chair', 'stool', 'table', 'lamp', 'bed'].includes(i.kind)).map(i => key(i.x, i.y)));
      if (t) {
        const cp = { x0: t.x - 1, y0: t.y - 1, x1: t.x + 1, y1: t.y + 1 };
        let ok = true;
        for (let y = cp.y0; y <= cp.y1 && ok; y++) for (let x = cp.x0; x <= cp.x1; x++) if (x <= x0 || x >= x1 || y <= y0 || y >= y1 || hard.has(key(x, y)) || lv.holes.some(h => h[0] === x && h[1] === y) || keep[n].has(key(x, y)) && n === 0) { ok = false; break; }
        if (ok) lv.carpets.push(cp);
      }
    }
    if (b.upgrades && n === 0 && lv.windows.length && r() < 0.5) lv.shutters = lv.windows.map(c => [...c]);
  });
  // plumbing: the pipe comes in through the wall behind the sink, the drain runs out of the door to a cesspit
  const yard = { name: `${b.name}'s yard`, setting: 'yard', path: path.map(c => [...c]), props: [], zones: [], easements: [], sidewalks: [], extent: [W, H], grown: [] };
  const ground = levels[0], sink = ground.items.find(i => i.kind === 'sink');
  if (sink) {
    const ww = ground.waterWall, dx = ww[0] - sink.x, dy = ww[1] - sink.y, run = [ww];
    for (let q = [ww[0] + dx, ww[1] + dy]; q[0] >= 0 && q[1] >= 0 && q[0] < W && q[1] < H; q = [q[0] + dx, q[1] + dy]) run.push(q);
    ground.pipes = [run];
    const blocked = new Set(ground.items.filter(i => FURNITURE[i.kind].blocks).map(i => key(i.x, i.y)));
    const first = Object.values(SIDES).map(([a, c]) => [sink.x + a, sink.y + c]).find(q => inside.some(i => i[0] === q[0] && i[1] === q[1]) && !blocked.has(key(...q)));
    if (!first) return null;
    const prev = new Map([[key(...first), null]]), todo = [first];
    while (todo.length) {
      const c = todo.shift(); if (c[0] === doorIn[0] && c[1] === doorIn[1]) break;
      for (const [a, d] of Object.values(SIDES)) { const q = [c[0] + a, c[1] + d], k = key(...q); if (!prev.has(k) && !blocked.has(k) && q[0] > x0 && q[0] < x1 && q[1] > y0 && q[1] < y1 && !(q[0] === sink.x && q[1] === sink.y)) { prev.set(k, c); todo.push(q); } }
    }
    if (!prev.has(key(...doorIn))) return null;
    const inner = []; for (let c = doorIn; c; c = prev.get(key(...c))) inner.unshift(c);
    // the cesspit stands in the verge beside the path, one tile in from the edge of the plot
    const end = path[path.length - 1], side = b.door === 'S' || b.door === 'N' ? [1, 0] : [0, 1];
    const pit = [end[0] + side[0], end[1] + side[1]];
    const out = path.map(c => [...c]); out.push(pit);
    ground.drains = [[...inner, door, ...out]];
    yard.props.push({ kind: 'cesspit', x: pit[0], y: pit[1] });
    yard.easements.push(pit); yard.zones.push(pit);
  }
  // wild growth on the open grass, as the game's own: mostly tall grass, some flowers, bushes clear of paths
  const takenOut = new Set([...ringSet, ...inside.map(c => key(...c)), ...path.map(c => key(...c)), ...yard.zones.map(c => key(...c)), key(...doorOut)]);
  const near = (x, y) => { for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (takenOut.has(key(x + dx, y + dy))) return true; return false; };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (takenOut.has(key(x, y))) continue;
    const v = r();
    if (v < 0.30) yard.grown.push({ kind: 'tall_grass', x, y });
    else if (v < 0.35) yard.grown.push({ kind: 'flowers', x, y });
    else if (v < 0.40) yard.grown.push({ kind: near(x, y) ? 'tall_grass' : 'bush', x, y });
  }
  return { kind: 'byond-devtools-room-set', schemaVersion: 1,
    houses: [{ name: b.name, box: [x0, y0, x1, y1], street: [[...doorOut]], electric: false, links, levels }], yards: [yard] };
}

/**
 * A furnished set for a brief that passes every room rule, or RoomGenError. Returns
 * {set, attempt, seed, upgrades} where upgrades lists the optional patterns each storey took.
 */
export function generateRoomSet(brief) {
  const b = validateBrief(brief);
  let last = [];
  for (let i = 0; i < TRIES; i++) {
    const set = attempt(b, rng(`${b.seed}/${i}`));
    if (!set) continue;
    const report = checkRoomSet(set, 'civ13');
    if (report.passed) {
      const upgrades = set.houses[0].levels.map((lv, n) => ({ storey: n, purpose: lv.purpose, carpet: lv.carpets.length > 0, shutters: lv.shutters.length > 0 }));
      return { set, attempt: i + 1, seed: b.seed, upgrades };
    }
    last = report.problems;
  }
  throw new RoomGenError(`No arrangement of ${b.storeys.join(' over ')} at ${b.width} by ${b.height} passed the room rules in ${TRIES} tries`, last.slice(0, 20));
}
