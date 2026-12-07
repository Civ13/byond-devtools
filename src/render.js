/**
 * Static map preview: draws the authored map with icons from the native type tree.
 * Pure: the caller supplies `appearance(atom)` and `icon(path)` lookups; no I/O here.
 *
 * Truth layer: authored source + compiled type defaults. It is NOT a client screenshot.
 * Not modelled: New()/Initialize() changes, smoothing/overlays added at runtime, lighting,
 * (except the neighbour joins and hill shading a `derive` hook from src/joins.js and
 * src/heights.js reproduces, read-only),
 * filters, transforms, planes' render relays, see_invisible. Animated states show frame 1, or the
 * frame due at `timeDs` deciseconds when that is given (all animations started together).
 * Every atom that cannot be drawn exactly is counted in `diagnostics`, never silently skipped.
 */
import { overrideAssignments } from './world.js';
import { parseValue } from './typetree.js';
import { frameAt } from './dmi.js';

export const RENDER_VARS = Object.freeze(['icon', 'icon_state', 'dir', 'layer', 'plane', 'pixel_x', 'pixel_y', 'pixel_w', 'pixel_z', 'color', 'alpha', 'invisibility']);
const DEFAULTS = Object.freeze({ icon: null, icon_state: '', dir: 2, layer: null, plane: 0, pixel_x: 0, pixel_y: 0, pixel_w: 0, pixel_z: 0, color: null, alpha: 255, invisibility: 0 });
const KIND_LAYER = { area: 1, turf: 2, obj: 3, mob: 4 };
const kindOf = p => p.startsWith('/area') ? 'area' : p.startsWith('/turf') ? 'turf' : p.startsWith('/mob') ? 'mob' : 'obj';

/**
 * Build an appearance resolver from a type tree. Map overrides are applied when they are
 * plain values; an override the resolver cannot evaluate marks the atom `approximate`.
 */
export function appearanceResolver(tree, sourceLine, defines, resolveVar) {
  const typeCache = new Map();
  function typeAppearance(path) {
    if (typeCache.has(path)) return typeCache.get(path);
    const out = { ...DEFAULTS, layer: KIND_LAYER[kindOf(path)], unresolved: [] };
    for (const v of RENDER_VARS) {
      const r = resolveVar(tree.lookupVar(path, v), sourceLine, defines);
      if (r.status === 'unset') continue;
      if (r.status === 'unresolved') { out.unresolved.push(v); continue; }
      out[v] = r.value;
    }
    typeCache.set(path, out); return out;
  }
  return function appearance(atom) {
    if (!tree.has(atom.path)) return { unknownType: true };
    const a = { ...typeAppearance(atom.path) }; a.unresolved = [...a.unresolved];
    for (const o of overrideAssignments(atom.overridesRaw)) {
      if (!RENDER_VARS.includes(o.key)) continue;
      const r = parseValue(o.raw, defines);
      if (r.status === 'unresolved') { a.unresolved.push(o.key); continue; }
      a[o.key] = r.value; a.unresolved = a.unresolved.filter(k => k !== o.key);
    }
    return a;
  };
}

function parseColor(value) {
  if (value == null) return null;
  // A colour matrix as a list of 9 (rgb rows) or 12 (plus a constant row) numbers.
  if (Array.isArray(value) && (value.length === 9 || value.length === 12) && value.every(n => typeof n === 'number' && Number.isFinite(n))) return { matrix: value };
  const m = typeof value === 'string' && /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value);
  if (!m) return undefined; // matrices, names and lists are not modelled
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, m[2] ? parseInt(m[2], 16) : 255];
}

// Bound the extra work when a small view sits on a large map. Four tiles
// covers oversized canopy art and ordinary pixel offsets without scanning a level.
export const MAX_ANCHOR_MARGIN = 4;
export function renderScanBounds(map, { x1, y1, x2, y2 }, margin) {
  if (!margin) return { x1, y1, x2, y2 };
  return {
    x1: Math.max(1, x1 - margin),
    y1: Math.max(1, y1 - margin),
    x2: Math.max(x2, Math.min(map.world.maxX, x2 + margin)),
    y2: Math.max(y2, Math.min(map.world.maxY, y2 + margin)),
  };
}

/**
 * Render tiles x1..x2, y1..y2 on level z. Returns {width, height, rgba, diagnostics, drawn}.
 * Limits: at most `maxTiles` output tiles and `maxPixels` output pixels.
 * `anchorMargin` may look up to four tiles outside the output for overhanging sprites.
 */
export function renderRegion(map, { x1, y1, x2, y2, z, iconSize = 32, appearance, icon, areas = false, showInvisible = false, seeInvisible = 0, seeThrough = null, grid = 0,
  filter = null, timeDs = null, derive = null, anchorMargin = 0, maxTiles = 128 * 128, maxPixels = 16 * 1024 * 1024 }) {
  const keep = atomFilter(filter);
  for (const v of [x1, y1, x2, y2, z]) if (!Number.isSafeInteger(v) || v < 1) throw new TypeError('Region coordinates must be positive integers');
  if (x2 < x1 || y2 < y1) throw new RangeError('Empty region');
  if (!Number.isSafeInteger(seeInvisible) || seeInvisible < 0 || seeInvisible > 101) throw new RangeError('see_invisible must be an integer from 0 to 101');
  // seeThrough: {upTo, alpha?, color?} draws atoms hidden from this sight but with invisibility
  // up to upTo faintly, as a game's see-through copy of a storey overhead would look.
  const through = seeThrough == null ? null : { upTo: seeThrough.upTo, alpha: seeThrough.alpha ?? 60, color: seeThrough.color ?? null };
  if (through && (!Number.isSafeInteger(through.upTo) || through.upTo <= seeInvisible || through.upTo > 101)) throw new RangeError('see_through must be an integer above see_invisible, at most 101');
  if (through && (!Number.isSafeInteger(through.alpha) || through.alpha < 1 || through.alpha > 255)) throw new RangeError('see_through alpha must be an integer from 1 to 255');
  if (through && through.color !== null && !parseColor(through.color)) throw new RangeError('see_through colour must be #rrggbb');
  if (!Number.isInteger(anchorMargin) || anchorMargin < 0 || anchorMargin > MAX_ANCHOR_MARGIN) throw new RangeError('Invalid anchor margin');
  const tilesW = x2 - x1 + 1, tilesH = y2 - y1 + 1;
  if (tilesW * tilesH > maxTiles) throw new RangeError(`Region of ${tilesW * tilesH} tiles exceeds the ${maxTiles}-tile limit`);
  const width = tilesW * iconSize, height = tilesH * iconSize;
  if (width * height > maxPixels) throw new RangeError('Output pixel limit exceeded');
  const rgba = new Uint8Array(width * height * 4);
  const counts = new Map(), bump = (code, detail) => { const k = `${code}\u0000${detail}`; counts.set(k, (counts.get(k) || 0) + 1); };
  let drawn = 0, holes = 0;
  const sprites = [];
  const scan = renderScanBounds(map, { x1, y1, x2, y2 }, anchorMargin);
  for (let y = scan.y1; y <= scan.y2; y++) for (let x = scan.x1; x <= scan.x2; x++) {
    const inView = x >= x1 && x <= x2 && y >= y1 && y <= y2;
    const cell = map.inspectCell(x, y, z);
    if (!cell) { if (inView) holes++; continue; }
    // Native contents order: turfs (underlays first), then objs, then mobs; areas below all.
    const atoms = cell.atoms.map((a, i) => ({ a, i, kind: kindOf(a.path) }));
    const order = [...atoms.filter(t => t.kind === 'area'), ...atoms.filter(t => t.kind === 'turf'), ...atoms.filter(t => t.kind === 'obj'), ...atoms.filter(t => t.kind === 'mob')];
    order.forEach(({ a, i, kind }, stack) => {
      if (kind === 'area' && !areas) return;
      const shown = keep(a.path, kind);
      if (shown === 'hide') { if (inView) bump('filtered-out', a.path); return; }
      let ap = appearance(a);
      if (ap.unknownType) {
        if (inView) {
          bump('unknown-type', a.path);
          sprites.push({ x, y, plane: 0, layer: KIND_LAYER[kind], stack, placeholder: true });
        }
        return;
      }
      let faint = false;
      if (!showInvisible && typeof ap.invisibility === 'number' && ap.invisibility > seeInvisible) {
        if (!through || ap.invisibility > through.upTo) { if (inView) bump('invisible-skipped', a.path); return; }
        faint = true;
      }
      if (inView) for (const v of ap.unresolved) bump('approximate-var', `${a.path}.${v}`);
      if (ap.icon == null) return; // no icon: nothing to draw, as in game
      // Preview joins: a derived icon_state and overlays from the neighbours (never written back).
      const joined = derive ? derive({ map, x, y, z, atom: a, index: i, cell: cell.atoms, kind, ap }) : null;
      if (inView) for (const n of joined?.notes ?? []) bump(n.code, n.detail);
      if (joined?.icon_state !== undefined) ap = { ...ap, icon_state: joined.icon_state };
      if (faint) ap = { ...ap, alpha: Math.round((typeof ap.alpha === 'number' ? ap.alpha : 255) * through.alpha / 255), ...(through.color ? { color: through.color } : {}) };
      const plane = typeof ap.plane === 'number' ? ap.plane : 0, layer = typeof ap.layer === 'number' ? ap.layer : KIND_LAYER[kind];
      sprites.push({ x, y, plane, layer, stack, sub: 0, ap, inView, path: a.path, dim: shown === 'dim' });
      // Overlays draw with their atom, in list order, and take its offsets, colour and alpha.
      // An overlay with its own layer (an image given a layer, as the game's hill shading is) draws at that layer.
      (joined?.overlays ?? []).forEach((o, k) => sprites.push({ x, y, plane, layer: typeof o.layer === 'number' ? o.layer : layer, stack, sub: k + 1, inView, path: a.path, dim: shown === 'dim',
        ...(o.mask ? { mask: o.mask } : {}),
        ap: { ...ap, icon: o.icon, icon_state: o.icon_state, dir: o.dir, ...(o.color !== undefined ? { color: o.color } : {}) } }));
    });
  }
  // Draw order: plane, then layer, then position in the tile's stack, then south rows over north.
  sprites.sort((p, q) => p.plane - q.plane || p.layer - q.layer || q.y - p.y || p.stack - q.stack || (p.sub ?? 0) - (q.sub ?? 0) || p.x - q.x);
  for (const s of sprites) {
    const baseX = (s.x - x1) * iconSize, baseY = (y2 - s.y) * iconSize; // top-left of the tile in the image
    if (s.placeholder) { drawPlaceholder(rgba, width, height, baseX, baseY, iconSize); continue; }
    const ap = s.ap, file = ap.icon && typeof ap.icon === 'object' ? ap.icon.resource : null;
    const dmi = file ? icon(file) : null;
    if (!dmi) {
      if (s.inView) { bump('missing-icon', file ?? String(ap.icon)); drawPlaceholder(rgba, width, height, baseX, baseY, iconSize); }
      continue;
    }
    const ox = baseX + (Number(ap.pixel_x) || 0) + (Number(ap.pixel_w) || 0);
    const oy = baseY + iconSize - dmi.height - (Number(ap.pixel_y) || 0) - (Number(ap.pixel_z) || 0); // icons anchor bottom-left
    if (!s.inView && (ox >= width || oy >= height || ox + dmi.width <= 0 || oy + dmi.height <= 0)) continue;
    const state = dmi.findState(String(ap.icon_state ?? ''));
    if (!state) { bump('missing-state', `${file}:${ap.icon_state}`); continue; } // BYOND draws nothing for a missing state
    let pixels = dmi.frame(state, typeof ap.dir === 'number' ? ap.dir : 2, timeDs == null ? 1 : frameAt(state, timeDs), { display: true });
    if (s.mask) {
      // An overlay cut to a mask, as icon.Blend(mask, ICON_MULTIPLY) does in game.
      const mfile = s.mask.icon?.resource, mdmi = mfile ? icon(mfile) : null, mstate = mdmi?.findState(String(s.mask.icon_state));
      if (!mstate) { if (s.inView) bump(mdmi ? 'missing-state' : 'missing-icon', mdmi ? `${mfile}:${s.mask.icon_state}` : String(mfile)); continue; }
      const m = mdmi.frame(mstate, 2, 1, { display: true });
      pixels = Uint8ClampedArray.from(pixels);
      for (let i = 0; i < pixels.length; i += 4) {
        const mi = i < m.length ? i : -1;
        if (mi < 0) { pixels[i + 3] = 0; continue; }
        pixels[i] = pixels[i] * m[mi] / 255; pixels[i + 1] = pixels[i + 1] * m[mi + 1] / 255;
        pixels[i + 2] = pixels[i + 2] * m[mi + 2] / 255; pixels[i + 3] = pixels[i + 3] * m[mi + 3] / 255;
      }
    }
    const tint = parseColor(ap.color);
    if (tint === undefined) bump('approximate-var', `${s.path}.color`);
    let alpha = typeof ap.alpha === 'number' ? Math.max(0, Math.min(255, Math.trunc(ap.alpha))) : 255; // builtin alpha stores an integer
    if (s.dim) alpha = Math.round(alpha * 0.25);
    blit(rgba, width, height, pixels, dmi.width, dmi.height, ox, oy, tint || null, alpha);
    drawn++;
  }
  if (grid > 0) drawGrid(rgba, width, height, x1, y2, iconSize, grid);
  const diagnostics = [...counts].map(([k, n]) => { const [code, detail] = k.split('\u0000'); return { code, detail, count: n }; })
    .sort((p, q) => p.code.localeCompare(q.code) || q.count - p.count || p.detail.localeCompare(q.detail));
  return { width, height, rgba, drawn, holes, diagnostics, truthLayer: 'authored-source+type-defaults' };
}

/**
 * Atom filter for renderRegion. filter: {kinds, excludeKinds, types, excludeTypes, focus, mode}.
 * types match a path or any subtype. Returns (path, kind) -> 'show' | 'dim' | 'hide'.
 */
export function atomFilter(filter) {
  if (!filter) return () => 'show';
  const under = (path, roots) => roots.some(r => path === r || path.startsWith(r.endsWith('/') ? r : r + '/'));
  const { kinds, excludeKinds, types, excludeTypes, focus, mode = 'hide' } = filter;
  if (mode !== 'hide' && mode !== 'dim') throw new TypeError('filter mode must be hide or dim');
  return (path, kind) => {
    const ok = (!kinds?.length || kinds.includes(kind)) && !excludeKinds?.includes(kind)
      && (!types?.length || under(path, types)) && !(excludeTypes?.length && under(path, excludeTypes));
    if (!ok) return mode;
    // focus: atoms the other filters keep are dimmed unless they are (under) one of these types.
    return focus?.length && !under(path, focus) ? 'dim' : 'show';
  };
}

function blit(dst, dw, dh, src, sw, sh, ox, oy, tint, alpha) {
  for (let y = 0; y < sh; y++) {
    const ty = oy + y; if (ty < 0 || ty >= dh) continue;
    for (let x = 0; x < sw; x++) {
      const tx = ox + x; if (tx < 0 || tx >= dw) continue;
      const si = (y * sw + x) * 4; let a = src[si + 3]; if (!a) continue;
      let r = src[si], g = src[si + 1], b = src[si + 2];
      if (tint?.matrix) {
        const m = tint.matrix, c = m.length === 12 ? m.slice(9) : [0, 0, 0], r0 = r, g0 = g, b0 = b;
        r = Math.min(255, Math.max(0, r0 * m[0] + g0 * m[3] + b0 * m[6] + c[0] * 255));
        g = Math.min(255, Math.max(0, r0 * m[1] + g0 * m[4] + b0 * m[7] + c[1] * 255));
        b = Math.min(255, Math.max(0, r0 * m[2] + g0 * m[5] + b0 * m[8] + c[2] * 255));
      } else if (tint) { r = (r * tint[0]) / 255; g = (g * tint[1]) / 255; b = (b * tint[2]) / 255; a = (a * tint[3]) / 255; }
      a = (a * alpha) / 255;
      const di = (ty * dw + tx) * 4, da = dst[di + 3] / 255, sa = a / 255, oa = sa + da * (1 - sa);
      if (oa <= 0) continue;
      dst[di] = Math.round((r * sa + dst[di] * da * (1 - sa)) / oa);
      dst[di + 1] = Math.round((g * sa + dst[di + 1] * da * (1 - sa)) / oa);
      dst[di + 2] = Math.round((b * sa + dst[di + 2] * da * (1 - sa)) / oa);
      dst[di + 3] = Math.round(oa * 255);
    }
  }
}

/** Magenta/black checkerboard: impossible to mistake for real art. */
function drawPlaceholder(dst, dw, dh, ox, oy, size) {
  const cell = Math.max(1, size >> 2);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const tx = ox + x, ty = oy + y; if (tx < 0 || ty < 0 || tx >= dw || ty >= dh) continue;
    const on = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 0, di = (ty * dw + tx) * 4;
    dst[di] = on ? 255 : 0; dst[di + 1] = 0; dst[di + 2] = on ? 255 : 0; dst[di + 3] = 255;
  }
}

// 3x5 digits for coordinate labels.
const DIGITS = ['111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001', '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111'];
function drawText(dst, dw, dh, text, ox, oy) {
  [...text].forEach((ch, i) => {
    const glyph = DIGITS[ch.charCodeAt(0) - 48]; if (!glyph) return;
    for (let gy = -1; gy <= 5; gy++) for (let gx = -1; gx <= 3; gx++) {
      const tx = ox + i * 4 + gx, ty = oy + gy; if (tx < 0 || ty < 0 || tx >= dw || ty >= dh) continue;
      const on = gx >= 0 && gx < 3 && gy >= 0 && gy < 5 && glyph[gy * 3 + gx] === '1', di = (ty * dw + tx) * 4;
      const v = on ? 255 : 0; dst[di] = v; dst[di + 1] = v; dst[di + 2] = 0; dst[di + 3] = 255; // yellow on black
    }
  });
}
function drawGrid(dst, dw, dh, x1, yTop, size, every) {
  for (let tx = 0; tx * size < dw; tx++) for (let ty = 0; ty * size < dh; ty++) {
    const wx = x1 + tx, wy = yTop - ty;
    if (wx % every !== 0 && wy % every !== 0) continue;
    if (wx % every === 0) for (let y = 0; y < size; y++) { const di = ((ty * size + y) * dw + tx * size) * 4; dst[di] = 255; dst[di + 1] = 255; dst[di + 2] = 0; dst[di + 3] = 255; }
    if (wy % every === 0) for (let x = 0; x < size; x++) { const di = (((ty + 1) * size - 1) * dw + tx * size + x) * 4; dst[di] = 255; dst[di + 1] = 255; dst[di + 2] = 0; dst[di + 3] = 255; }
    // x above y in the tile's top-left corner (the font has digits only).
    if (wx % every === 0 && wy % every === 0) { drawText(dst, dw, dh, String(wx), tx * size + 2, ty * size + 2); drawText(dst, dw, dh, String(wy), tx * size + 2, ty * size + 9); }
  }
}
