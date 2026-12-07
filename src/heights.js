/**
 * Terrain heights (hills): read-only stand-ins for the per-tile ground levels a game keeps
 * beside its maps, drawn the way the game shades them, or as a height map for authors.
 *
 * Pure: parses height text and answers from the parsed map and the type tree. Never runs DM,
 * never changes the map or the height file. Each profile is a data description of the game's
 * own rules, written from its source; what a profile cannot reproduce is reported, never guessed.
 */
import { overrideAssignments } from './world.js';
import { parseValue } from './typetree.js';

/**
 * Profiles by project. Civ13 (sources at Civ13 647f4bfd, docs/terrain-height.md):
 * - the map's /obj/map_metadata atom names the file in `terrain_height_file`
 *   (code/modules/1713/terrain_height.dm, terrain_heights_parse);
 * - shading: shade_key()/light_rows() and terrace_key() pick states of the baked sprites
 *   (scripts/terrain_heights.py bake-shading), layer TERRAIN_SHADE_LAYER on the turf's plane,
 *   lit from the north-west (sun_terrace_octant 7, no sun);
 * - terrain_smoothed(): built floors and walls, and any floor cover (/obj/covers, wall = FALSE)
 *   on natural ground, are level and unshaded; water wears flow lines instead (not modelled).
 * - snow (/turf/floor/winter) wears the sprites through TERRAIN_SNOW_COLOUR.
 */
export const HEIGHT_PROFILES = Object.freeze({
  none: null,
  civ13: Object.freeze({
    fileVar: 'terrain_height_file',
    shadeIcon: 'icons/turf/terrain_shade.dmi', terraceIcon: 'icons/turf/terrain_terrace.dmi', layer: 2.035,
    water: '/turf/floor/beach/water', snow: '/turf/floor/winter', snowColour: Object.freeze([1.07, 0, 0, 0, 1.27, 0, 0, 0, 2.8]),
    // terrain_smoothed(): TRUE for these roots, except the natural ground below them (covered only).
    level: Object.freeze(['/turf/floor', '/turf/wall']),
    natural: Object.freeze(['/turf/floor/grass', '/turf/floor/dirt', '/turf/floor/winter', '/turf/floor/beach', '/turf/floor/rocky', '/turf/floor/gravel',
      '/turf/floor/mining', '/turf/floor/trench', '/turf/floor/lava', '/turf/floor/tamped_earth', '/turf/wall/rockwall']),
    cover: '/obj/covers', coverWallVar: 'wall',
    unmodelled: Object.freeze([Object.freeze({ on: '/turf/floor/beach/water', what: 'water flow lines' })]),
    relief: 1.6, lightStep: 0.22, light: Object.freeze([-1, -1, 1.2]), terraceCap: 6,
  }),
});
export const HEIGHT_PROFILE_NAMES = Object.freeze(['auto', ...Object.keys(HEIGHT_PROFILES)]);
export const HEIGHT_MODES = Object.freeze(['hills', 'map', 'off']);

/** civ13 when the tree's /obj/map_metadata declares terrain_height_file. */
export function detectHeightProfile(tree) {
  return tree.lookupVar('/obj/map_metadata', 'terrain_height_file') ? 'civ13' : 'none';
}

// Version 2: 0-9 a-v whole levels 0-31, A-Z !#$%&+ half levels 0.5-31.5. Version 1: 0-9 a-f.
const WHOLE = '0123456789abcdefghijklmnopqrstuv', HALF = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ!#$%&+';
const LEVEL = new Float64Array(128).fill(NaN);
for (let i = 0; i < 32; i++) { LEVEL[WHOLE.charCodeAt(i)] = i; LEVEL[HALF.charCodeAt(i)] = i + 0.5; }
const VALID = { 1: /^[0-9a-f]*$/, 2: /^[0-9a-vA-Z!#$%&+]*$/ };

/**
 * Parse a height file as the game does (terrain_heights_parse). The game leaves the whole map
 * flat on any error, so a result with `error` has no levels. Returns
 * {version, maxx, maxy, levels: [z...], at(x, y, z), error}.
 */
export function parseHeights(text, world) {
  const fail = error => ({ error, levels: [], maxx: 0, maxy: 0, at: () => 0 });
  if (typeof text !== 'string' || !text.length) return fail('empty height file');
  const lines = text.replaceAll('\r', '').split('\n');
  let i = 0;
  const header = lines[i++].split(' ');
  if (header.length !== 2 || header[0] !== 'civ13-terrain-heights' || (header[1] !== '1' && header[1] !== '2')) return fail("missing 'civ13-terrain-heights 2' header");
  const version = Number(header[1]);
  const size = i < lines.length ? lines[i++].split(' ') : [];
  if (size.length !== 3 || size[0] !== 'size') return fail("missing 'size X Y' line");
  const maxx = Number(size[1]), maxy = Number(size[2]);
  if (world && (maxx !== world.maxX || maxy !== world.maxY)) return fail(`size ${size[1]}x${size[2]} does not match the map (${world.maxX}x${world.maxY})`);
  if (!Number.isSafeInteger(maxx) || !Number.isSafeInteger(maxy) || maxx < 1 || maxy < 1) return fail("missing 'size X Y' line");
  const rowsByZ = new Map();
  while (i < lines.length) {
    const line = lines[i++];
    if (!line.length) continue;
    const zline = line.split(' '), z = zline.length === 2 && zline[0] === 'z' ? Number(zline[1]) : NaN;
    if (!Number.isInteger(z) || z < 1 || (world && z > world.maxZ) || rowsByZ.has(z)) return fail(`bad or repeated z line '${line}'`);
    const rows = [];
    for (let r = 1; r <= maxy; r++) {
      if (i >= lines.length) return fail(`z ${z} has ${rows.length} of ${maxy} rows`);
      const row = lines[i++];
      if (row.length !== maxx || !VALID[version].test(row)) return fail(`z ${z} row ${r} must be ${maxx} height characters`);
      rows.push(row);
    }
    rowsByZ.set(z, rows);
  }
  if (!rowsByZ.size) return fail('no z levels');
  const at = (x, y, z) => { const rows = rowsByZ.get(z); return !rows || x < 1 || x > maxx || y < 1 || y > maxy ? 0 : LEVEL[rows[maxy - y].charCodeAt(x - 1)]; };
  return Object.freeze({ version, maxx, maxy, levels: [...rowsByZ.keys()].sort((a, b) => a - b), at, has: z => rowsByZ.has(z), error: null });
}

/**
 * Corner sampling shared by the shading and the height map. Corner (cx, cy) is 0-based from the
 * north-west, between rows cy/cy+1 and columns cx/cx+1, and reads the edge-clamped tiles around it.
 */
function cornerReader(heights, z) {
  const { maxx, maxy } = heights;
  const level = (row, col) => heights.at(Math.min(Math.max(col, 1), maxx), maxy - Math.min(Math.max(row, 1), maxy) + 1, z);
  const cache = new Map();
  return function corner(cy, cx) {
    cy = Math.min(Math.max(cy, 0), maxy); cx = Math.min(Math.max(cx, 0), maxx);
    const k = cy * (maxx + 1) + cx;
    let v = cache.get(k);
    if (v === undefined) { v = (level(cy, cx) + level(cy + 1, cx) + level(cy, cx + 1) + level(cy + 1, cx + 1)) / 4; cache.set(k, v); }
    return v;
  };
}

/**
 * Sprite keys for one level, exactly as the game builds them: shade(x, y) is the corner light
 * key (nw ne sw se, a-e; null when flat "cccc") and terrace(x, y) the terrace line key or null.
 */
export function shadingKeys(heights, z, profile = HEIGHT_PROFILES.civ13) {
  const { maxx, maxy } = heights, corner = cornerReader(heights, z);
  const [lx0, ly0, lz0] = profile.light, length = Math.hypot(lx0, ly0, lz0), lx = lx0 / length, ly = ly0 / length, lz = lz0 / length;
  function light(cy, cx) {
    const gx = (corner(cy, Math.min(cx + 1, maxx)) - corner(cy, Math.max(cx - 1, 0))) / 2;
    const gy = (corner(Math.min(cy + 1, maxy), cx) - corner(Math.max(cy - 1, 0), cx)) / 2;
    const nx = -gx * profile.relief, ny = -gy * profile.relief;
    const intensity = (nx * lx + ny * ly + lz) / Math.sqrt(nx * nx + ny * ny + 1) - lz;
    return String.fromCharCode(99 + Math.min(Math.max(Math.floor(intensity / profile.lightStep + 0.5), -2), 2));
  }
  const half = (cy, cx) => Math.floor(corner(cy, cx) * 2 + 0.5);
  const inside = (x, y) => heights.has(z) && x >= 1 && x <= maxx && y >= 1 && y <= maxy;
  return {
    shade(x, y) {
      if (!inside(x, y)) return null;
      const row = maxy - y, key = light(row, x - 1) + light(row, x) + light(row + 1, x - 1) + light(row + 1, x);
      return key === 'cccc' ? null : key;
    },
    terrace(x, y) {
      if (!inside(x, y)) return null;
      const row = maxy - y, c = [half(row, x - 1), half(row, x), half(row + 1, x - 1), half(row + 1, x)];
      const low = Math.min(...c), cap = profile.terraceCap, top = Math.min(Math.max(...c) - low, cap), rest = ((low % 2) + 2) % 2;
      if (rest + top < 2) return null;
      return `${rest}${c.map(v => Math.min(v - low, cap)).join('')}`;
    },
    corner,
  };
}

/**
 * Build a heights resolver. Returns {profile, fileFor(map), derive(heights)} where fileFor names
 * the project-relative height file a map's metadata atom points at (or null), and derive(heights)
 * returns a join-style hook ({map, x, y, z, atom, index, cell, kind, ap}) -> null or
 * {overlays: [{icon, icon_state, dir, layer, color}], notes} for the top turf of each tile.
 */
export function heightResolver(tree, sourceLine, defines, resolveVar, { profile = 'auto' } = {}) {
  const name = profile === 'auto' ? detectHeightProfile(tree) : profile;
  if (!(name in HEIGHT_PROFILES)) throw new TypeError(`heights must be one of ${HEIGHT_PROFILE_NAMES.join(', ')}`);
  const rules = HEIGHT_PROFILES[name];
  const typeVars = new Map();
  function typeVar(path, v) {
    const k = `${path}\u0000${v}`;
    if (!typeVars.has(k)) typeVars.set(k, resolveVar(tree.lookupVar(path, v), sourceLine, defines));
    return typeVars.get(k);
  }
  function varOf(atom, v) {
    let found = null;
    for (const o of overrideAssignments(atom.overridesRaw)) if (o.key === v) found = o;
    return found ? parseValue(found.raw, defines) : typeVar(atom.path, v);
  }
  const under = (path, root) => path === root || path.startsWith(root + '/');
  const isA = (path, root) => tree.has(path) ? tree.isA(path, root) : under(path, root);
  /** terrain_smoothed() for a turf on this tile; undefined when a cover's wall var is unknown. */
  function smoothed(turf, cell) {
    if (rules.level.some(r => isA(turf, r)) && !rules.natural.some(r => isA(turf, r))) return true;
    let unknown = false;
    for (const a of cell) {
      if (!isA(a.path, rules.cover)) continue;
      const w = varOf(a, rules.coverWallVar);
      if (w.status === 'unresolved') { unknown = true; continue; }
      const v = w.status === 'unset' ? null : w.value;
      if (!(v !== null && v !== undefined && v !== 0 && v !== '')) return true;
    }
    return unknown ? undefined : false;
  }
  return {
    profile: rules ? name : 'none',
    rules,
    fileFor(map) {
      if (!rules) return null;
      const seen = new Set();
      for (const d of map.definitions) for (const a of d.atoms) {
        if (seen.has(a.raw) || !tree.lookupVar(a.path, rules.fileVar)) continue;
        seen.add(a.raw);
        const r = varOf(a, rules.fileVar);
        if (r.status !== 'unset' && typeof r.value === 'string' && r.value) return r.value;
      }
      return null;
    },
    derive(heights) {
      if (!rules || !heights || heights.error) return null;
      const keys = new Map();
      const keysFor = z => { if (!keys.has(z)) keys.set(z, shadingKeys(heights, z, rules)); return keys.get(z); };
      return function derive({ x, y, z, atom, index, cell, kind }) {
        if (kind !== 'turf' || !heights.has(z)) return null;
        // The game shades the tile's turf; under a stacked turf only the top one is the turf.
        if (cell.findLastIndex(a => a.path.startsWith('/turf')) !== index) return null;
        if (isA(atom.path, rules.water)) {
          const u = rules.unmodelled.find(m => isA(atom.path, m.on));
          return u ? { overlays: [], notes: [{ code: 'heights-unmodelled', detail: `${u.what} on ${atom.path}` }] } : null;
        }
        const flat = smoothed(atom.path, cell);
        if (flat === undefined) return { overlays: [], notes: [{ code: 'heights-unresolved', detail: `${rules.cover}.${rules.coverWallVar} on (${x},${y},${z})` }] };
        if (flat) return null;
        const k = keysFor(z), shade = k.shade(x, y), terrace = k.terrace(x, y);
        if (!shade && !terrace) return null;
        const color = isA(atom.path, rules.snow) ? rules.snowColour : undefined;
        const overlay = (icon, state) => ({ icon: { resource: icon }, icon_state: state, dir: 2, layer: rules.layer, ...(color ? { color } : {}) });
        return { overlays: [...(shade ? [overlay(rules.shadeIcon, shade)] : []), ...(terrace ? [overlay(rules.terraceIcon, terrace)] : [])], notes: [] };
      };
    },
  };
}

/** Compose preview hooks: icon_state from the first that sets one, overlays and notes from all. */
export function composeDerive(...hooks) {
  const live = hooks.filter(Boolean);
  if (live.length < 2) return live[0] ?? null;
  return args => {
    let out = null;
    for (const h of live) {
      const r = h(args); if (!r) continue;
      out ??= { overlays: [], notes: [] };
      if (r.icon_state !== undefined && out.icon_state === undefined) out.icon_state = r.icon_state;
      out.overlays.push(...(r.overlays ?? [])); out.notes.push(...(r.notes ?? []));
    }
    return out;
  };
}

// Height map colours (hypsometric): green lowland (never blue, which would read as water), yellow, orange, brown, pale summits.
const RAMP = [[0, [50, 120, 70]], [3, [140, 190, 85]], [6, [235, 215, 90]], [10, [220, 130, 50]], [14, [140, 70, 45]], [18, [240, 236, 228]]];
function rampColour(h) {
  if (h <= RAMP[0][0]) return RAMP[0][1];
  for (let i = 1; i < RAMP.length; i++) if (h <= RAMP[i][0]) {
    const [a, ca] = RAMP[i - 1], [b, cb] = RAMP[i], t = (h - a) / (b - a);
    return ca.map((c, k) => c + (cb[k] - c) * t);
  }
  return RAMP.at(-1)[1];
}

/**
 * Paint a height map over a rendered region, in place: each pixel tinted by the ground level
 * (blended between tile corners, so slopes are smooth) and a dark contour at every whole level.
 * `region` is {x1, y2, z} of the render; tiles outside the height file are left alone.
 */
export function paintHeightMap(result, heights, { x1, y2, z }, iconSize, { alpha = 0.55 } = {}) {
  if (!heights || heights.error || !heights.has(z)) return 0;
  const { width, height, rgba } = result, { maxy } = heights, corner = cornerReader(heights, z);
  const tilesW = Math.ceil(width / iconSize), tilesH = Math.ceil(height / iconSize);
  const at = (px, py) => { // bilinear level at an image pixel centre
    const fx = px / iconSize, fy = py / iconSize, tx = Math.floor(fx), ty = Math.floor(fy), u = fx - tx, v = fy - ty;
    const cx = x1 - 1 + tx, cy = maxy - y2 + ty; // corner indices of the tile's north-west corner
    return corner(cy, cx) * (1 - u) * (1 - v) + corner(cy, cx + 1) * u * (1 - v) + corner(cy + 1, cx) * (1 - u) * v + corner(cy + 1, cx + 1) * u * v;
  };
  let painted = 0;
  for (let ty = 0; ty < tilesH; ty++) for (let tx = 0; tx < tilesW; tx++) {
    const wx = x1 + tx, wy = y2 - ty;
    if (wx < 1 || wx > heights.maxx || wy < 1 || wy > heights.maxy) continue;
    painted++;
    for (let py = ty * iconSize; py < Math.min(height, (ty + 1) * iconSize); py++) for (let px = tx * iconSize; px < Math.min(width, (tx + 1) * iconSize); px++) {
      const h = at(px + 0.5, py + 0.5);
      // A contour where a whole level falls between this pixel and its east or south neighbour.
      const line = Math.floor(h) !== Math.floor(at(px + 1.5, py + 0.5)) || Math.floor(h) !== Math.floor(at(px + 0.5, py + 1.5));
      const c = line ? [20, 20, 20] : rampColour(h), a = line ? 0.7 : alpha, i = (py * width + px) * 4;
      for (let k = 0; k < 3; k++) rgba[i + k] = Math.round(rgba[i + k] * (1 - a) + c[k] * a);
      rgba[i + 3] = Math.max(rgba[i + 3], Math.round(255 * a + rgba[i + 3] * (1 - a)));
    }
  }
  return painted;
}
