/**
 * Storeys from levels: folds a map's upper building levels into storeys of its surface level,
 * as Civ13's storey pieces (/obj/structure/loft and friends), and returns an ordinary edit
 * patch for the surface plus the resize that drops the folded levels. Pure: no filesystem,
 * process or network access; the caller supplies type facts from the native type tree.
 *
 * Rules (the `civ13` profile), for each tile of upper level L, storey s = L - surface:
 *   - an open turf (open air, a broken floor) lays nothing; another turf lays a loft floor
 *     (/obj/structure/loft/built) where something roofs it over (a roof on that level, or a
 *     floor on the level above, or an indoor area) and a rooftop (/obj/structure/loft/built/roof_top) where
 *     nothing does, or a loft wall (/obj/structure/loft/wall/built, the stone kind when the
 *     turf is not wooden) standing on a floor when it is dense, wearing the turf's look;
 *   - a floor cover lays a loft floor in its look, a wall cover a loft wall, a cover staircase
 *     loft stairs (/obj/structure/loft_stairs/built) from s to s + 1 facing the same way;
 *   - the lower end of a ladder or stairs between levels (istop FALSE) becomes a ladder to the
 *     storey over it (/obj/structure/loft_stairs/upper_ladder) in its look; the upper end goes;
 *   - another structure or a machine becomes a fitting of storey s, an item lies on storey s's floor, a
 *     decal (or one of the profile's extra `decals`) lies on its boards, a landmark (a spawn point)
 *     comes down to the surface tile, keeping its overrides;
 *   - roofs fold into one roof on the surface tile (the highest kind), people and other
 *     movables are not moved and are listed in the report as left behind with their level.
 * The surface's own cover stairs under open air and lower ladder ends become storey stairs and
 * ladders too. These are the rules of Civ13's in-game migration (storey_upper_migration.dm),
 * applied to authored map text: a floor turf up there plays the part of a floor cover.
 * Nothing is evaluated; atoms keep their authored overrides.
 *
 * The `ps13` profile (Pocket Stronghold 13) folds the levels under the surface too, into rock
 * storeys -1, -2, ... (planRockStoreys below): undug rock is no object at all.
 */
import { compactAtom } from './edit.js';
import { overrideAssignments } from './world.js';

export class StoreysError extends Error { constructor(message) { super(message); this.name = 'StoreysError'; } }

const pathOf = raw => raw.trim().replace(/\{[\s\S]*$/, '').trim();
const kindOf = p => p === '/area' || p.startsWith('/area/') ? 'area' : p === '/turf' || p.startsWith('/turf/') ? 'turf' : 'movable';

export const STOREY_PROFILES = Object.freeze({
  civ13: Object.freeze({
    open: ['/turf/sky', '/turf/floor/broken_floor', '/turf/open'],
    floor: '/obj/structure/loft/built',
    roofTop: '/obj/structure/loft/built/roof_top',
    wall: '/obj/structure/loft/wall/built',
    stoneWall: '/obj/structure/loft/wall/built/stone',
    stairs: '/obj/structure/loft_stairs/built',
    ladder: '/obj/structure/loft_stairs/upper_ladder',
    covers: '/obj/covers',
    multiz: '/obj/structure/multiz',
    roof: '/obj/roof',
    structure: '/obj/structure',
    machinery: '/obj/machinery',
    item: '/obj/item',
    decal: '/obj/effect/decal',
    // More decal roots a game lays on its storeys' boards (floor trims and markings), beside `decal`.
    decals: [],
    landmark: '/obj/effect/landmark',
    // An indoor area roofs its tiles over on maps that roof rooms by area.
    inside: Object.freeze({ var: 'location', define: 'AREA_INSIDE' }),
    // Never fittings: pieces of a storey and ways between levels.
    notFittings: ['/obj/structure/loft', '/obj/structure/loft_stairs', '/obj/structure/multiz', '/obj/structure/wild'],
    fittingLayer: 9.15,
    itemLayer: 9.2,
    decalLayer: 9.05,
    // storey_hide_level(): storeys 1-5 are invisibility 30-34.
    hideLevels: [30, 31, 32, 33, 34],
  }),
  // Pocket Stronghold 13: a fortress of cave levels under a surface and sky over it.
  ps13: Object.freeze({
    kind: 'rock',
    // Under the surface: solid rock (and the generator's placeholder) is undug rock, laid as nothing.
    rock: ['/turf/open/genturf', '/turf/closed/mineral', '/turf/closed/rock_dormant'],
    // The map's edge on every level: the surface tile's own turf already bounds the column.
    edge: ['/turf/closed/indestructible'],
    // Over the surface: open air (and sky still to be generated) lays nothing.
    open: ['/turf/open/openspace', '/turf/open/genturf'],
    // Open air under the surface is a dug cell with no floor (a shaft).
    shaft: ['/turf/open/openspace'],
    // Fluids and pits wait for the fluid model; they are reported, not laid.
    unsupported: ['/turf/open/lava', '/turf/open/water', '/turf/open/chasm'],
    floor: '/obj/structure/storey/floor',
    wall: '/obj/structure/storey/wall',
    dug: '/obj/structure/storey/dug',
    stairs: '/obj/structure/storey/stairs',
    ladder: '/obj/structure/storey/ladder',
    levelStairs: '/obj/structure/stairs',
    levelLadder: '/obj/structure/ladder',
    structure: '/obj/structure',
    machinery: '/obj/machinery',
    item: '/obj/item',
    effect: '/obj/effect',
    maxUp: 8,
    maxDown: 32,
  }),
});

/**
 * A game's own storey profile: `{ "extends": "civ13" | "ps13", ...overrides }`, as JSON from the
 * game's repository (`storeys --profile-file`). Each override must be a key the base profile has,
 * of the same shape (a type path, a list of type paths, a number, or the `inside` object); a
 * longer `hideLevels` list lifts the storey cap for that game. Returns a frozen profile.
 */
export function resolveStoreyProfile(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new StoreysError('A storey profile must be an object');
  const baseName = spec.extends;
  const base = STOREY_PROFILES[baseName];
  if (!base) throw new StoreysError(`A storey profile must extend one of ${Object.keys(STOREY_PROFILES).join(', ')}`);
  const isPath = v => typeof v === 'string' && /^\/[A-Za-z0-9_/]+$/.test(v);
  const out = { ...base, extends: baseName };
  for (const [key, value] of Object.entries(spec)) {
    if (key === 'extends' || key === 'name' || key === 'description') continue;
    if (key === 'kind' && value === base.kind) continue;
    if (!(key in base) || key === 'kind') throw new StoreysError(`Profile key ${key} is not one ${baseName} has`);
    const was = base[key];
    if (key === 'hideLevels') {
      if (!Array.isArray(value) || !value.length || value.length > 64 || !value.every(Number.isSafeInteger)) throw new StoreysError('hideLevels must be a list of 1-64 whole numbers');
    } else if (Array.isArray(was)) {
      if (!Array.isArray(value) || value.length > 64 || !value.every(isPath)) throw new StoreysError(`${key} must be a list of type paths`);
    } else if (typeof was === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new StoreysError(`${key} must be a number`);
    } else if (typeof was === 'string') {
      if (!isPath(value)) throw new StoreysError(`${key} must be a type path`);
    } else if (key === 'inside') {
      if (value !== null && (typeof value !== 'object' || typeof value.var !== 'string' || typeof value.define !== 'string' || Object.keys(value).length !== 2)) throw new StoreysError('inside must be null or { "var", "define" }');
    } else {
      throw new StoreysError(`Profile key ${key} cannot be overridden`);
    }
    out[key] = Array.isArray(value) ? Object.freeze([...value]) : value && typeof value === 'object' ? Object.freeze({ ...value }) : value;
  }
  return Object.freeze(out);
}

/** Override text of an atom, without braces, or ''. */
function overridesOf(raw) {
  const i = raw.indexOf('{');
  return i < 0 ? [] : overrideAssignments(raw.slice(i)).map(p => [p.key, p.raw]);
}

/** `path{k = v; ...}` with pairs, later keys replacing earlier ones. */
function atom(path, pairs) {
  const merged = new Map();
  for (const [k, v] of pairs) merged.set(k, v);
  return merged.size ? `${path}{${[...merged].map(([k, v]) => `${k} = ${v}`).join('; ')}}` : path;
}

/**
 * Plan the fold. `facts` gives type facts from the type tree:
 *   isA(path, base) -> boolean
 *   value(path, name) -> the var's default as DM literal text (e.g. `"wood"`, `'icons/x.dmi'`, `1`), or null
 *   define(name) -> a macro's literal text, or null (optional; without it no area counts as indoors)
 * `below` (rock profiles only) lists the levels under the surface to fold (default: all of them).
 * Returns {patch, resize: {maxZ, offsetZ?}, report}.
 */
export function planStoreys(map, { surface, levels, below, facts, profile = 'civ13', base } = {}) {
  const P = typeof profile === 'string' ? STOREY_PROFILES[profile] : resolveStoreyProfile(profile);
  if (!P) throw new StoreysError(`Unknown profile ${profile}`);
  if (!facts?.isA || !facts?.value) throw new StoreysError('Type facts are required');
  if (P.kind === 'rock') return planRockStoreys(map, { surface, levels, below, facts, P, base });
  if (below?.length) throw new StoreysError(`Profile ${typeof profile === 'string' ? profile : profile.extends} does not fold levels under the surface`);
  if (map.diagnostics?.length) throw new StoreysError('Map has parser diagnostics');
  const maxZ = map.world.maxZ;
  if (!Number.isSafeInteger(surface) || surface < 1 || surface > maxZ) throw new StoreysError(`Surface level ${surface} is not in the map (1-${maxZ})`);
  levels = levels?.length ? [...levels].sort((a, b) => a - b) : Array.from({ length: maxZ - surface }, (_, i) => surface + 1 + i);
  if (!levels.length) throw new StoreysError('No levels above the surface to fold');
  levels.forEach((z, i) => {
    if (z !== surface + 1 + i) throw new StoreysError('Levels must be the ones straight above the surface, in order');
  });
  if (levels.at(-1) !== maxZ) throw new StoreysError(`Levels must run to the top of the map (${maxZ}) so they can be dropped`);
  if (levels.length > P.hideLevels.length) throw new StoreysError(`At most ${P.hideLevels.length} storeys`);

  const isA = (path, b) => facts.isA(path, b);
  const anyA = (path, list) => list.some(b => isA(path, b));
  const asNumber = v => v === null || v === undefined ? null : v === 'TRUE' ? 1 : v === 'FALSE' || v === 'null' ? 0 : Number(v);
  const num = (path, name) => asNumber(facts.value(path, name));
  const truthy = (raw, name) => {
    const own = overridesOf(raw).find(([k]) => k === name);
    return !!(own ? asNumber(own[1]) : num(pathOf(raw), name));
  };
  const look = raw => {
    const path = pathOf(raw), own = new Map(overridesOf(raw));
    const out = [];
    for (const k of ['icon', 'icon_state', 'dir', 'color']) {
      const v = own.has(k) ? own.get(k) : facts.value(path, k);
      if (v !== null && v !== undefined && v !== '' && v !== 'null') out.push([k, v]);
    }
    return out;
  };
  const storeyVars = (s, piece) => {
    const h = P.hideLevels[s - 1];
    return s === 1 && piece ? [] : piece ? [['storey', s], ['hide_level', h], ['invisibility', h]] : [];
  };
  const hide = s => P.hideLevels[s - 1];

  const report = { surface, levels, storeys: levels.length, floors: 0, rooftops: 0, walls: 0, stairs: 0, ladders: 0, fittings: 0, items: 0, decals: 0, roofs: 0, surfaceWays: 0, flightTops: 0, landmarks: 0, stairsToNothing: [], leftBehind: [], leftBehindCount: 0 };
  const left = (z, x, y, raw, why) => { if (report.leftBehind.length < 500) report.leftBehind.push({ x, y, z, atom: raw.trim(), why }); report.leftBehindCount++; };
  const cellAtoms = (x, y, z) => (map.inspectCell(x, y, z)?.atoms ?? []).map(a => a.raw.trim());
  /** TRUE when x,y on level z has something to stand on: a floor turf or a floor cover. */
  const standable = (x, y, z) => cellAtoms(x, y, z).some(r => {
    const p = pathOf(r), kind = kindOf(p);
    if (kind === 'turf') return !anyA(p, P.open);
    return isA(p, P.covers) && !truthy(r, 'wall');
  });
  /** TRUE when x,y on level z is roofed over: a roof there, or a floor on the next level up. */
  const insideValue = P.inside && facts.define ? facts.define(P.inside.define) : null;
  const indoors = r => insideValue !== null && insideValue !== undefined && kindOf(pathOf(r)) === 'area' && (new Map(overridesOf(r)).get(P.inside.var) ?? facts.value(pathOf(r), P.inside.var)) === insideValue;
  const roofed = (x, y, z) => cellAtoms(x, y, z).some(r => isA(pathOf(r), P.roof) || indoors(r)) || (z < maxZ && standable(x, y, z + 1));
  const stairsAt = (x, y, z) => z >= 1 && z <= maxZ && cellAtoms(x, y, z).some(r => isA(pathOf(r), P.covers) && truthy(r, 'stairs'));
  // A flight drawn on two levels (stairs on the same tile of both) is one flight, from the lower.
  const climbs = (x, y, z) => !standable(x, y, z + 1) || stairsAt(x, y, z + 1);
  const named = raw => { const v = new Map(overridesOf(raw)).get('name') ?? facts.value(pathOf(raw), 'name'); return v === null || v === undefined ? [] : [['name', v]]; };
  const fitting = s => s ? [['storey_fitting', s], ['invisibility', hide(s)], ['layer', P.fittingLayer]] : [];
  const DIRS = { 1: [0, 1], 2: [0, -1], 4: [1, 0], 8: [-1, 0] };
  const floorsLaid = new Set(), flights = [];

  const edits = [];
  for (let y = 1; y <= map.world.maxY; y++) for (let x = 1; x <= map.world.maxX; x++) {
    const ground = map.inspectCell(x, y, surface);
    if (!ground) continue;
    const cur = ground.atoms.map(a => a.raw.trim());
    const movables = [], turfs = [], areas = [];
    for (const r of cur) ({ movable: movables, turf: turfs, area: areas })[kindOf(pathOf(r))].push(r);
    const added = [];
    let changed = false;
    let roof = null;
    // The surface's own ways up.
    for (let i = 0; i < movables.length; i++) {
      const r = movables[i], p = pathOf(r);
      if (isA(p, P.covers) && truthy(r, 'stairs') && climbs(x, y, surface)) {
        const dir = Number(look(r).find(([k]) => k === 'dir')?.[1] ?? 1);
        movables[i] = atom(P.stairs, [...look(r), ...named(r)]);
        flights.push({ x, y, from: 0, dir });
        report.surfaceWays++; changed = true;
      } else if (isA(p, P.multiz) && !truthy(r, 'istop')) {
        movables[i] = atom(P.ladder, look(r));
        report.surfaceWays++; changed = true;
      }
    }
    for (const z of levels) {
      const s = z - surface, cell = map.inspectCell(x, y, z);
      if (!cell) continue;
      const pieceVars = storeyVars(s, true);
      let floorLook = null, hasFloor = false, wall = null;
      const rest = [];
      for (const a of cell.atoms) {
        const r = a.raw.trim(), p = pathOf(r), kind = kindOf(p);
        if (kind === 'area') continue;
        if (kind === 'turf') {
          if (anyA(p, P.open)) continue;
          if (num(p, 'density')) wall = atom(truthy(r, 'wooden') || /wood/.test(p) ? P.wall : P.stoneWall, [...look(r), ...pieceVars]);
          else { hasFloor = true; floorLook ??= look(r); }
          continue;
        }
        if (isA(p, P.roof)) { roof = r; report.roofs++; continue; }
        if (isA(p, P.covers)) {
          if (truthy(r, 'wall')) wall = atom(/wood/.test(p) ? P.wall : P.stoneWall, [...look(r), ...named(r), ...pieceVars]);
          else if (truthy(r, 'stairs') && stairsAt(x, y, z - 1)) { hasFloor = true; report.flightTops++; }
          else if (truthy(r, 'stairs') && climbs(x, y, z)) {
            const dir = Number(look(r).find(([k]) => k === 'dir')?.[1] ?? 1);
            added.push(atom(P.stairs, [...look(r), ...named(r), ['from_storey', s], ['storey', s + 1], ...fitting(s)]));
            flights.push({ x, y, from: s, dir });
            report.stairs++;
            hasFloor = true;
          } else { hasFloor = true; if (!truthy(r, 'stairs')) floorLook = look(r); }
          continue;
        }
        rest.push(r);
      }
      if (!hasFloor && !wall && !rest.length) continue;
      const kindOfFloor = roofed(x, y, z) ? P.floor : P.roofTop;
      added.push(atom(kindOfFloor, [...(floorLook ?? []), ...pieceVars]));
      floorsLaid.add(`${x},${y},${s}`);
      report[kindOfFloor === P.floor ? 'floors' : 'rooftops']++;
      if (wall) { added.push(wall); report.walls++; }
      for (const r of rest) {
        const p = pathOf(r);
        if (isA(p, P.multiz)) {
          if (truthy(r, 'istop')) continue; // the upper end of a way between levels
          added.push(atom(P.ladder, [...look(r), ['from_storey', s], ['storey', s + 1], ...fitting(s)]));
          report.ladders++;
          continue;
        }
        if (isA(p, P.item)) {
          added.push(atom(p, [...overridesOf(r), ['loft_item', 1], ['invisibility', hide(s)], ['layer', P.itemLayer]]));
          report.items++;
          continue;
        }
        if (isA(p, P.decal) || anyA(p, P.decals ?? [])) {
          added.push(atom(p, [...overridesOf(r), ['invisibility', hide(s)], ['layer', P.decalLayer]]));
          report.decals++;
          continue;
        }
        if (isA(p, P.landmark)) {
          // Spawn points and other markers come down to the tile under them.
          added.push(r);
          report.landmarks++;
          continue;
        }
        if ((isA(p, P.structure) || (P.machinery && isA(p, P.machinery))) && !anyA(p, P.notFittings)) {
          const pairs = [...overridesOf(r), ...fitting(s)];
          if (truthy(r, 'opacity')) pairs.push(['opacity', 0]);
          added.push(atom(p, pairs));
          report.fittings++;
          continue;
        }
        left(z, x, y, r, isA(p, P.structure) ? 'not a fitting' : 'not moved');
      }
    }
    // The surface tile keeps one roof: its own, or the highest roof of its column.
    if (roof && !movables.some(r => isA(pathOf(r), P.roof))) { movables.push(roof); changed = true; }
    if (added.length) changed = true;
    if (!changed) continue;
    const set = [...movables, ...added, ...turfs, ...areas];
    if (set.map(compactAtom).join(',') === cur.map(compactAtom).join(',')) continue;
    edits.push({ x, y, z: surface, expect: cur, set });
  }
  // Stairs climb toward a floor of the storey above, on the tile they face.
  for (const f of flights) {
    const [dx, dy] = DIRS[f.dir] ?? [0, 1];
    if (!floorsLaid.has(`${f.x + dx},${f.y + dy},${f.from + 1}`)) report.stairsToNothing.push({ x: f.x, y: f.y, fromStorey: f.from, dir: f.dir });
  }
  return {
    patch: { ...(base ? { base } : {}), bounds: { x1: 1, y1: 1, x2: map.world.maxX, y2: map.world.maxY, z: surface }, maxEdits: Math.max(1, edits.length), edits },
    resize: { maxZ: surface },
    report: { ...report, edits: edits.length },
  };
}

/**
 * Rock storeys (profile kind 'rock', e.g. `ps13`): every level of the map folds into the surface.
 * Level surface + n is storey n; level surface - n is rock storey -n. For each tile:
 *   - under the surface, rock turfs lay nothing (undug rock); a floor turf lays a dug cell
 *     (P.dug) in its look; open air lays a dug cell with no floor (`open = 1`); a built wall
 *     turf lays a dug cell and a wall (P.wall) in its look;
 *   - the map's edge (P.edge) lays nothing on any level;
 *   - over the surface, open air lays nothing; a floor turf lays a floor (P.floor) in its look;
 *     a dense turf lays a wall standing on a floor (`natural = 1` when it is rock);
 *   - level stairs (P.levelStairs) climb from their storey to the next one up, facing the
 *     same way; a level ladder with another ladder on the tile above is the foot of a
 *     storey ladder to that storey, and a ladder with one under it is a top end and goes;
 *   - every other movable (structures, machines, items, effects, landmarks, mobs) keeps its
 *     storey in its own `storey` var;
 *   - fluids and the areas of folded levels are reported, not carried.
 * Pieces carry `storey`. The resize keeps only the surface, moved to level 1.
 */
function planRockStoreys(map, { surface, levels, below, facts, P, base }) {
  const maxZ = map.world.maxZ;
  if (!Number.isSafeInteger(surface) || surface < 1 || surface > maxZ) throw new StoreysError(`Surface level ${surface} is not in the map (1-${maxZ})`);
  const above = levels?.length ? [...levels].sort((a, b) => a - b) : Array.from({ length: maxZ - surface }, (_, i) => surface + 1 + i);
  const under = below?.length ? [...below].sort((a, b) => b - a) : Array.from({ length: surface - 1 }, (_, i) => surface - 1 - i);
  if (!above.length && !under.length) throw new StoreysError('No levels over or under the surface to fold');
  above.forEach((z, i) => { if (z !== surface + 1 + i) throw new StoreysError('Levels must be the ones straight above the surface, in order'); });
  under.forEach((z, i) => { if (z !== surface - 1 - i) throw new StoreysError('Levels below must be the ones straight under the surface, in order'); });
  if (above.length && above.at(-1) !== maxZ) throw new StoreysError(`Levels must run to the top of the map (${maxZ}) so they can be dropped`);
  if (under.length && under.at(-1) !== 1) throw new StoreysError('Levels below must run to the bottom of the map (1) so they can be dropped');
  if (above.length > P.maxUp) throw new StoreysError(`At most ${P.maxUp} storeys over the surface`);
  if (under.length > P.maxDown) throw new StoreysError(`At most ${P.maxDown} rock storeys`);
  if (above.length + 1 + under.length !== maxZ) throw new StoreysError('Every level but the surface must fold, so the map can keep only the surface');

  const isA = (path, b) => facts.isA(path, b);
  const anyA = (path, list) => list.some(b => isA(path, b));
  const asNumber = v => v === null || v === undefined ? null : v === 'TRUE' ? 1 : v === 'FALSE' || v === 'null' ? 0 : Number(v);
  const look = raw => {
    const path = pathOf(raw), own = new Map(overridesOf(raw));
    const out = [];
    for (const k of ['icon', 'icon_state', 'dir', 'color']) {
      const v = own.has(k) ? own.get(k) : facts.value(path, k);
      if (v !== null && v !== undefined && v !== '' && v !== 'null') out.push([k, v]);
    }
    return out;
  };
  const named = raw => { const v = new Map(overridesOf(raw)).get('name'); return v === undefined ? [] : [['name', v]]; };
  const dense = raw => { const own = new Map(overridesOf(raw)); return !!asNumber(own.has('density') ? own.get('density') : facts.value(pathOf(raw), 'density')); };
  const cellAtoms = (x, y, z) => (map.inspectCell(x, y, z)?.atoms ?? []).map(a => a.raw.trim());
  const ladderAt = (x, y, z) => z >= 1 && z <= maxZ && cellAtoms(x, y, z).some(r => isA(pathOf(r), P.levelLadder));

  const report = { surface, levels: above, below: under, storeys: above.length, rockStoreys: under.length,
    floors: 0, walls: 0, dug: 0, shafts: 0, edges: 0, stairs: 0, ladders: 0, ladderTops: 0, fittings: 0, items: 0, effects: 0, mobs: 0,
    unsupported: [], unsupportedCount: 0, leftBehind: [], leftBehindCount: 0, areasDropped: {} };
  const left = (z, x, y, raw, why) => { if (report.leftBehind.length < 500) report.leftBehind.push({ x, y, z, atom: raw.trim(), why }); report.leftBehindCount++; };
  const unsupported = (z, x, y, raw) => { if (report.unsupported.length < 500) report.unsupported.push({ x, y, z, atom: raw.trim() }); report.unsupportedCount++; };

  /** The movables of level z at x,y, as atoms for the surface tile; storey s (0 = the surface). */
  const carry = (x, y, z, s, movables, out) => {
    for (const r of movables) {
      const p = pathOf(r);
      if (isA(p, P.levelStairs)) {
        out.push(atom(P.stairs, [...look(r), ...named(r), ['from_storey', s], ['storey', s + 1]]));
        report.stairs++;
      } else if (isA(p, P.levelLadder)) {
        if (ladderAt(x, y, z + 1)) { out.push(atom(P.ladder, [...look(r), ...named(r), ['from_storey', s], ['storey', s + 1]])); report.ladders++; }
        else if (ladderAt(x, y, z - 1)) report.ladderTops++;
        else left(z, x, y, r, 'ladder to nothing');
      } else if (s === 0) out.push(r);
      else {
        out.push(atom(p, [...overridesOf(r), ['storey', s]]));
        if (isA(p, P.item)) report.items++;
        else if (isA(p, P.effect)) report.effects++;
        else if (isA(p, P.structure) || isA(p, P.machinery)) report.fittings++;
        else report.mobs++;
      }
    }
  };

  const order = [...[...under].reverse(), surface, ...above]; // bottom to top
  const edits = [];
  for (let y = 1; y <= map.world.maxY; y++) for (let x = 1; x <= map.world.maxX; x++) {
    const ground = map.inspectCell(x, y, surface);
    if (!ground) continue;
    const cur = ground.atoms.map(a => a.raw.trim());
    const turfs = cur.filter(r => kindOf(pathOf(r)) === 'turf'), areas = cur.filter(r => kindOf(pathOf(r)) === 'area');
    const pieces = [];
    for (const z of order) {
      const s = z - surface;
      const atoms = z === surface ? cur : cellAtoms(x, y, z);
      const movables = atoms.filter(r => kindOf(pathOf(r)) === 'movable');
      if (z === surface) { carry(x, y, z, 0, movables, pieces); continue; }
      const laid = [];
      for (const r of atoms) {
        const p = pathOf(r), kind = kindOf(p);
        if (kind === 'area') { report.areasDropped[p] = (report.areasDropped[p] ?? 0) + 1; continue; }
        if (kind !== 'turf') continue;
        const at = [['storey', s]];
        if (anyA(p, P.edge)) { report.edges++; continue; }
        if (anyA(p, P.unsupported)) { unsupported(z, x, y, r); continue; }
        if (s < 0) {
          if (anyA(p, P.rock)) continue;
          if (anyA(p, P.shaft)) { laid.push(atom(P.dug, [['open', 1], ...at])); report.dug++; report.shafts++; }
          else if (dense(r)) { laid.push(atom(P.dug, at), atom(P.wall, [...look(r), ...at])); report.dug++; report.walls++; }
          else { laid.push(atom(P.dug, [...look(r), ...at])); report.dug++; }
        } else {
          if (anyA(p, P.open)) continue;
          if (dense(r)) { laid.push(atom(P.floor, at), atom(P.wall, [...look(r), ...(anyA(p, P.rock) ? [['natural', 1]] : []), ...at])); report.floors++; report.walls++; }
          else { laid.push(atom(P.floor, [...look(r), ...at])); report.floors++; }
        }
      }
      if (movables.length && !laid.length && s < 0) {
        // Things in undug rock: the cell must be dug to hold them.
        laid.push(atom(P.dug, [['storey', s]])); report.dug++;
      }
      pieces.push(...laid);
      carry(x, y, z, s, movables, pieces);
    }
    const set = [...pieces, ...turfs, ...areas];
    if (set.map(compactAtom).join(',') === cur.map(compactAtom).join(',')) continue;
    edits.push({ x, y, z: surface, expect: cur, set });
  }
  return {
    patch: { ...(base ? { base } : {}), bounds: { x1: 1, y1: 1, x2: map.world.maxX, y2: map.world.maxY, z: surface }, maxEdits: Math.max(1, edits.length), edits },
    resize: { maxZ: 1, ...(surface > 1 ? { offsetZ: 1 - surface } : {}) },
    report: { ...report, edits: edits.length },
  };
}
