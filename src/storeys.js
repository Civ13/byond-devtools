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
 *     decal lies on its boards, a landmark (a spawn point) comes down to the surface tile;
 *   - roofs fold into one roof on the surface tile (the highest kind), people and other
 *     movables are not moved and are listed in the report as left behind with their level.
 * The surface's own cover stairs under open air and lower ladder ends become storey stairs and
 * ladders too. These are the rules of Civ13's in-game migration (storey_upper_migration.dm),
 * applied to authored map text: a floor turf up there plays the part of a floor cover.
 * Nothing is evaluated; atoms keep their authored overrides.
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
});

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
 * Returns {patch, resize: {maxZ}, report}.
 */
export function planStoreys(map, { surface, levels, facts, profile = 'civ13', base } = {}) {
  const P = STOREY_PROFILES[profile];
  if (!P) throw new StoreysError(`Unknown profile ${profile}`);
  if (!facts?.isA || !facts?.value) throw new StoreysError('Type facts are required');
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
        if (isA(p, P.decal)) {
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
