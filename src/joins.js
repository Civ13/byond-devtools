/**
 * Preview joins: deterministic, read-only stand-ins for icon updates a game makes from
 * neighbouring tiles at run time (floor edge blending, junction masks on channels). The static
 * renderer otherwise shows authored state and type defaults only, so joined art looks cut apart.
 *
 * Pure: answers from the parsed map and the type tree. Never runs DM, never changes the map.
 * Each rule is a data description of one game proc, written from the game's source; what a rule
 * cannot reproduce is reported as a diagnostic, never guessed.
 */
import { overrideAssignments } from './world.js';
import { parseValue } from './typetree.js';

const N = 1, S = 2, E = 4, W = 8, NE = 5, NW = 9, SE = 6, SW = 10;
const CARDINAL = [N, S, E, W];
const STEP = { [N]: [0, 1], [S]: [0, -1], [E]: [1, 0], [W]: [-1, 0], [NE]: [1, 1], [NW]: [-1, 1], [SE]: [1, -1], [SW]: [-1, -1] };
const REVERSE = { [N]: S, [S]: N, [E]: W, [W]: E, [NE]: SW, [SW]: NE, [NW]: SE, [SE]: NW };
const NS_FLIP = { [N]: S, [S]: N, [E]: E, [W]: W, [NE]: SE, [SE]: NE, [NW]: SW, [SW]: NW };
const OUTER = [[N, E, NE], [N, W, NW], [S, E, SE], [S, W, SW]]; // the game's corner order

/**
 * Rule sets by project. Civ13 (sources at Civ13 daf7a0c0):
 * - floor-edges: /turf/floor/update_icon() in code/game/turfs/floor_icon.dm (natural tier
 *   bleeding with the water/sand rule, and SMOOTH_ONLY_WITH_ITSELF carpets), plus
 *   water_diagonal_joins() (Civ13 #9153): open water (/decl/flooring.liquid) that meets water only
 *   across a corner draws its own water cut to a corner mask over the bank edges ("join_"), and each
 *   bank at the pinch gets the shallower water's tip ("nub_"). Without a `liquid` var nothing changes.
 * - junction: /obj/structure/sewer_piece/drain/sewer_update_icon() (code/modules/1713/sewers.dm)
 *   and /obj/structure/aqueduct/aqueduct_update_icon() (code/modules/1713/aqueducts.dm). A
 *   subtype that overrides the proc is left alone.
 * - tables: /obj/structure/table/update_icon() (code/game/objects/structures/table.dm): tables of
 *   one look on one storey draw as one top. Racks and other `fixedsprite` tables keep their state.
 */
export const JOIN_PROFILES = Object.freeze({
  none: Object.freeze([]),
  civ13: Object.freeze([
    Object.freeze({ rule: 'floor-edges', name: 'floor edges', floor: '/turf/floor', flooringVar: 'initial_flooring', skipVar: 'set_update_icon',
      edgesFlag: 'TURF_HAS_EDGES', cornersFlag: 'TURF_HAS_CORNERS', smoothOnlyFlag: 'SMOOTH_ONLY_WITH_ITSELF',
      diagonal: Object.freeze({ liquidVar: 'liquid', mask: 'icons/turf/water_diagonal_join.dmi', join: 'join_', nub: 'nub_' }) }),
    Object.freeze({ rule: 'junction', name: 'drains', root: '/obj/structure/sewer_piece', proc: 'sewer_update_icon', procOwner: '/obj/structure/sewer_piece/drain',
      prefixVar: 'junction_prefix', outfall: Object.freeze({ turf: '/turf/floor/beach/water', state: 'outfall' }),
      flagOverlays: Object.freeze([Object.freeze({ var: 'clogged', state: 'clog' })]),
      unmodelled: Object.freeze([Object.freeze({ near: '/obj/structure/sink/well', on: '/obj/structure/sewer_piece/drain/ditch', what: 'ditch join to a well runoff' })]) }),
    Object.freeze({ rule: 'junction', name: 'aqueducts', root: '/obj/structure/aqueduct', proc: 'aqueduct_update_icon', procOwner: '/obj/structure/aqueduct',
      prefixVar: 'junction_prefix', gateVar: 'junction_icon',
      unmodelledVars: Object.freeze([Object.freeze({ var: 'wet', what: 'aqueduct water overlay' })]) }),
    Object.freeze({ rule: 'tables', name: 'tables', root: '/obj/structure/table', proc: 'update_icon', fixedVar: 'fixedsprite', flippedVar: 'flipped',
      storeyVar: 'storey_fitting', window: '/obj/structure/window' }),
  ]),
});
export const JOIN_PROFILE_NAMES = Object.freeze(['auto', ...Object.keys(JOIN_PROFILES)]);

/** The profile whose types the tree has: civ13 when it declares /decl/flooring and /turf/floor.initial_flooring. */
export function detectJoinProfile(tree) {
  return tree.has('/decl/flooring') && tree.lookupVar('/turf/floor', 'initial_flooring') ? 'civ13' : 'none';
}

const kindOf = p => p.startsWith('/area') ? 'area' : p.startsWith('/turf') ? 'turf' : p.startsWith('/mob') ? 'mob' : 'obj';
const truthy = v => v !== null && v !== undefined && v !== 0 && v !== '';

/**
 * Build a join resolver. Returns {profile, rules, derive} where
 * derive({map, x, y, z, atom, index, cell, kind, ap}) is null or
 * {icon_state?, dir?, overlays: [{icon, icon_state, dir}], notes: [{code, detail}]}.
 * `ap` is the atom's resolved appearance; overlays use the game's icon for each piece.
 */
export function joinResolver(tree, sourceLine, defines, resolveVar, { profile = 'auto' } = {}) {
  const name = profile === 'auto' ? detectJoinProfile(tree) : profile;
  const rules = JOIN_PROFILES[name];
  if (!rules) throw new TypeError(`joins must be one of ${JOIN_PROFILE_NAMES.join(', ')}`);
  const typeVars = new Map();
  function typeVar(path, v) {
    const k = `${path}\u0000${v}`;
    if (!typeVars.has(k)) typeVars.set(k, resolveVar(tree.lookupVar(path, v), sourceLine, defines));
    return typeVars.get(k);
  }
  /** A var of one map atom: its last map override, else the type default. */
  function varOf(atom, v) {
    let found = null;
    for (const o of overrideAssignments(atom.overridesRaw)) if (o.key === v) found = o;
    return found ? parseValue(found.raw, defines) : typeVar(atom.path, v);
  }
  const valueOf = r => r.status === 'unset' ? null : r.value;
  /** Bit flags: a number, or `A | B | C` of numbers and macros. Undefined when unknown. */
  function flagsOf(r) {
    if (r.status === 'unset') return 0;
    if (typeof r.value === 'number') return r.value;
    if (r.status !== 'unresolved' || typeof r.raw !== 'string') return r.value == null ? 0 : undefined;
    let out = 0;
    for (const part of r.raw.split('|')) { const p = parseValue(part.trim(), defines); if (typeof p.value !== 'number') return undefined; out |= p.value; }
    return out;
  }
  const constant = macro => { const p = parseValue(macro, defines); return typeof p.value === 'number' ? p.value : undefined; };

  // Neighbour lookup. Outside the map is "no turf" (get_step returns null); a hole inside the
  // bounds holds world.turf, which no rule treats as a floor.
  function cellAt(map, x, y, z) {
    const w = map.world;
    if (x < 1 || y < 1 || x > w.maxX || y > w.maxY) return undefined;
    return map.inspectCell(x, y, z)?.atoms ?? [];
  }
  const realTurf = atoms => { let t = null; for (const a of atoms) if (kindOf(a.path) === 'turf') t = a; return t; };

  const built = rules.map(rule => rule.rule === 'floor-edges' ? floorEdges(rule) : rule.rule === 'tables' ? tables(rule) : junction(rule));
  function derive(args) {
    for (const r of built) { const out = r(args); if (out) return out; }
    return null;
  }
  return { profile: name, rules: rules.map(r => r.name), derive };

  function floorEdges(rule) {
    const EDGES = constant(rule.edgesFlag), CORNERS = constant(rule.cornersFlag), SMOOTH = constant(rule.smoothOnlyFlag);
    const decls = new Map();
    function decl(path) {
      if (decls.has(path)) return decls.get(path);
      let d = null;
      if (tree.has(path)) {
        const v = n => typeVar(path, n);
        const icon = valueOf(v('icon')), base = valueOf(v('icon_base')), tier = valueOf(v('tier')), flags = flagsOf(v('flags')), label = valueOf(v('name'));
        const liquid = rule.diagonal ? valueOf(v(rule.diagonal.liquidVar)) : null;
        d = { path, icon: icon && typeof icon === 'object' && icon.resource ? icon : null, base: typeof base === 'string' ? base : null,
          tier: typeof tier === 'number' ? tier : tier == null ? 0 : undefined, flags, name: typeof label === 'string' ? label : path, liquid: truthy(liquid) };
      }
      decls.set(path, d); return d;
    }
    /** Floor facts of one cell: undefined outside the map, {floor:false}, or {floor:true, flooring, unknown}. */
    function floorOf(atoms) {
      if (atoms === undefined) return undefined;
      const t = realTurf(atoms);
      if (!t || !tree.has(t.path) || !tree.isA(t.path, rule.floor)) return { floor: false };
      const f = varOf(t, rule.flooringVar);
      if (f.status === 'unset' || f.value === null) return { floor: true, flooring: null };
      const d = f.value && typeof f.value === 'object' && f.value.path ? decl(f.value.path) : null;
      return d && d.tier !== undefined ? { floor: true, flooring: d } : { floor: true, flooring: null, unknown: f.raw ?? String(f.value) };
    }
    const sameName = (a, b) => a && b && a.name === b.name;

    return function ({ map, x, y, z, atom, index, cell, kind, ap }) {
      if (kind !== 'turf' || EDGES === undefined || realTurf(cell) !== cell[index]) return null;
      const self = floorOf(cell);
      if (!self.floor) return null;
      const notes = [];
      if (self.unknown) return { overlays: [], notes: [{ code: 'join-unresolved', detail: `${atom.path}.${rule.flooringVar}` }] };
      const F = self.flooring;
      if (!F) return null;
      if (F.flags === undefined) return { overlays: [], notes: [{ code: 'join-unresolved', detail: `${F.path}.flags` }] };
      if (!(F.flags & EDGES)) return null;
      const skip = varOf(atom, rule.skipVar);
      if (skip.status === 'unresolved') return { overlays: [], notes: [{ code: 'join-unresolved', detail: `${atom.path}.${rule.skipVar}` }] };
      if (valueOf(skip) != null) return null; // a fixed look: the game skips edges
      const near = d => { const [dx, dy] = STEP[d], c = floorOf(cellAt(map, x + dx, y + dy, z)); if (c?.unknown) notes.push({ code: 'join-unresolved', detail: `neighbour ${rule.flooringVar} ${c.unknown}` }); return c; };
      const overlays = [], seen = new Set();
      const add = (d, suffix, dir) => {
        if (!d.icon || !d.base) { notes.push({ code: 'join-unresolved', detail: `${d.path}.${d.icon ? 'icon_base' : 'icon'}` }); return; }
        const k = `${d.icon.resource}\u0000${d.base}${suffix}\u0000${dir}`; if (seen.has(k)) return; seen.add(k); // overlays |= image
        overlays.push({ icon: d.icon, icon_state: `${d.base}${suffix}`, dir });
      };

      if (SMOOTH !== undefined && (F.flags & SMOOTH)) {
        // Carpets and the like: an edge wherever the neighbour is not the same flooring.
        let border = 0;
        for (const d of CARDINAL) { const c = near(d); if (!c?.floor || !c.flooring || !sameName(c.flooring, F)) { border |= d; add(F, '_edges', d); } }
        for (const [a, b, d] of OUTER) if ((border & a) && (border & b)) add(F, '_edges', d);
        if (CORNERS !== undefined && (F.flags & CORNERS)) for (const [a, b, d] of OUTER) {
          if ((border & a) || (border & b)) continue;
          const c = near(d); if (!c?.floor || !c.flooring || !sameName(c.flooring, F)) add(F, '_corners', d);
        }
      } else {
        // Natural floors: the higher tier bleeds onto the lower; water (2) and sand (3) swap.
        const byDir = new Map(), unique = [];
        for (const d of CARDINAL) {
          const c = near(d); let TF = null;
          if (!c || !c.floor || !c.flooring || c.flooring.tier === 0) TF = F;
          else if (F.tier === 2 && c.flooring.tier === 3) TF = F;
          else if (F.tier === 3 && c.flooring.tier === 2) TF = c.flooring;
          else if (c.flooring.tier > F.tier) TF = c.flooring;
          if (TF) { byDir.set(d, TF); if (!unique.includes(TF)) unique.push(TF); }
        }
        for (const TF of unique) {
          let border = 0;
          const reverse = TF !== F && !(TF.base ?? '').includes('grass'), rd = d => reverse ? REVERSE[d] : NS_FLIP[d];
          for (const d of CARDINAL) if (byDir.get(d) === TF) { border |= d; add(TF, '_edges', rd(d)); }
          for (const [a, b, d] of OUTER) if ((border & a) && (border & b)) add(TF, '_edges', rd(d));
          if (TF.flags === undefined) { notes.push({ code: 'join-unresolved', detail: `${TF.path}.flags` }); continue; }
          if (CORNERS === undefined || !(TF.flags & CORNERS)) continue;
          for (const [a, b, d] of OUTER) {
            if ((border & a) || (border & b)) continue;
            const c = near(d);
            const corner = !c || !c.floor ? TF === F : TF === F ? !c.flooring || c.flooring.tier === 0 : sameName(c.flooring, TF);
            if (corner) add(TF, '_corners', rd(d));
          }
        }
      }
      if (rule.diagonal && !(SMOOTH !== undefined && (F.flags & SMOOTH))) diagonalJoins(F, near, overlays, notes, ap);
      return overlays.length || notes.length ? { overlays, notes: [{ code: 'preview-join', detail: rule.name }, ...notes] } : null;
    };

    // water_diagonal_joins(): a channel through a corner where water meets water only diagonally.
    function diagonalJoins(F, near, overlays, notes, ap) {
      const D = rule.diagonal, maskIcon = { resource: D.mask };
      const liquid = c => !!(c?.floor && c.flooring?.liquid);
      const bank = (c, water) => !!(c?.floor && c.flooring && !c.flooring.liquid && c.flooring.flags !== undefined && (c.flooring.flags & EDGES)
        && !(water.tier === 2 && c.flooring.tier === 3) && c.flooring.tier > water.tier);
      const CORNER = [[NE, N, E, 'ne'], [NW, N, W, 'nw'], [SE, S, E, 'se'], [SW, S, W, 'sw']];
      const piece = (water, ownAp, mask) => {
        // The game cuts the tile's own icon_state when its icon has it, else the flooring's base.
        const own = ownAp?.icon && typeof ownAp.icon === 'object' && ownAp.icon.resource;
        const icon = own ? ownAp.icon : water.icon, state = own ? String(ownAp.icon_state ?? '') : water.base;
        if (!icon || state == null) { notes.push({ code: 'join-unresolved', detail: `${water.path}.${water.icon ? 'icon_base' : 'icon'}` }); return; }
        overlays.push({ icon, icon_state: state, dir: S, mask: { icon: maskIcon, icon_state: mask } });
      };
      if (F.liquid) {
        for (const [d, v, h, n] of CORNER) {
          if (!liquid(near(d)) || !bank(near(v), F) || !bank(near(h), F)) continue;
          piece(F, ap, `${D.join}${n}`);
        }
        return;
      }
      for (const [d, v, h, n] of CORNER) {
        const V = near(v), H = near(h);
        if (!liquid(V) || !liquid(H) || liquid(near(d))) continue;
        const self = { floor: true, flooring: F };
        if (!bank(self, V.flooring) || !bank(self, H.flooring)) continue;
        piece(H.flooring.tier > V.flooring.tier ? H.flooring : V.flooring, null, `${D.nub}${n}`);
      }
    }
  }

  function junction(rule) {
    const applies = new Map();
    const covered = path => {
      if (!applies.has(path)) applies.set(path, tree.has(path) && tree.isA(path, rule.root) && tree.procOwner(path, rule.proc) === rule.procOwner);
      return applies.get(path);
    };
    const holds = (atoms, root) => atoms !== undefined && atoms.some(a => tree.has(a.path) && tree.isA(a.path, root));
    const authored = (atom, v) => overrideAssignments(atom.overridesRaw).some(o => o.key === v);

    return function ({ map, x, y, z, atom, kind, ap }) {
      if (kind !== 'obj' || !covered(atom.path)) return null;
      const notes = [{ code: 'preview-join', detail: rule.name }];
      if (rule.gateVar) {
        const g = varOf(atom, rule.gateVar);
        if (g.status === 'unresolved') return { overlays: [], notes: [{ code: 'join-unresolved', detail: `${atom.path}.${rule.gateVar}` }] };
        if (!truthy(valueOf(g))) return null;
      }
      const prefix = valueOf(varOf(atom, rule.prefixVar));
      if (typeof prefix !== 'string') return { overlays: [], notes: [{ code: 'join-unresolved', detail: `${atom.path}.${rule.prefixVar}` }] };
      const around = d => { const [dx, dy] = STEP[d]; return cellAt(map, x + dx, y + dy, z); };
      let mask = 0;
      for (const d of CARDINAL) if (holds(around(d), rule.root)) mask |= d;
      const out = { overlays: [], notes };
      // The map's own icon or icon_state wins: the preview never replaces authored appearance.
      if (authored(atom, 'icon_state') || authored(atom, 'icon')) notes.push({ code: 'join-kept-override', detail: `${atom.path}.icon_state` });
      else out.icon_state = `${prefix}${mask}`;
      const icon = ap?.icon && typeof ap.icon === 'object' ? ap.icon : null;
      if (rule.outfall && icon) {
        const d = CARDINAL.find(d => { const t = around(d) && realTurf(around(d)); return t && tree.has(t.path) && tree.isA(t.path, rule.outfall.turf); });
        if (d) out.overlays.push({ icon, icon_state: rule.outfall.state, dir: d });
      }
      for (const f of rule.flagOverlays ?? []) {
        const r = varOf(atom, f.var);
        if (r.status === 'unresolved') notes.push({ code: 'join-unresolved', detail: `${atom.path}.${f.var}` });
        else if (truthy(valueOf(r)) && icon) out.overlays.push({ icon, icon_state: f.state, dir: S });
      }
      for (const u of rule.unmodelled ?? []) if (tree.isA(atom.path, u.on) && CARDINAL.some(d => holds(around(d), u.near))) notes.push({ code: 'join-unmodelled', detail: u.what });
      for (const u of rule.unmodelledVars ?? []) if (authored(atom, u.var)) notes.push({ code: 'join-unmodelled', detail: u.what });
      return out;
    };
  }

  function tables(rule) {
    const applies = new Map();
    const covered = path => {
      if (!applies.has(path)) applies.set(path, tree.has(path) && tree.isA(path, rule.root) && tree.procOwner(path, rule.proc) === rule.root);
      return applies.get(path);
    };
    const facts = atom => {
      if (!tree.has(atom.path) || !tree.isA(atom.path, rule.root) || truthy(valueOf(varOf(atom, rule.fixedVar)))) return null;
      const icon = valueOf(varOf(atom, 'icon')), state = valueOf(varOf(atom, 'icon_state'));
      return { look: `${icon?.resource ?? icon}\u0000${state}`, state, storey: valueOf(varOf(atom, rule.storeyVar)) || 0 };
    };
    const windowAt = (atoms, d) => (atoms ?? []).some(a => tree.has(a.path) && tree.isA(a.path, rule.window) && valueOf(varOf(a, 'dir')) === d);

    return function ({ map, x, y, z, atom, cell, kind }) {
      if (kind !== 'obj' || !covered(atom.path)) return null;
      const self = facts(atom);
      if (!self || typeof self.state !== 'string' || truthy(valueOf(varOf(atom, rule.flippedVar)))) return null;
      const around = d => { const [dx, dy] = STEP[d]; return cellAt(map, x + dx, y + dy, z); };
      const beside = d => (around(d) ?? []).some(a => { const f = facts(a); return f && f.look === self.look && f.storey === self.storey; });
      let near = 0, corners = 0;
      for (const d of [...CARDINAL, NE, SE, SW, NW]) {
        if (windowAt(cell, d) || windowAt(around(d), REVERSE[d]) || !beside(d)) continue;
        if (CARDINAL.includes(d)) near |= d; else corners |= CORNER_BIT[d];
      }
      const [suffix, dir] = tableLook(near, corners, d => beside(d));
      return { icon_state: `${self.state}${suffix}`, dir, overlays: [], notes: [{ code: 'preview-join', detail: rule.name }] };
    };
  }
}

const CORNER_BIT = { [NE]: 16, [SE]: 32, [SW]: 64, [NW]: 128 };
// Three neighbours: for each open side, the one filled corner that has art (dir), the other one, and the dir for both and for neither.
const THREE = { 7: [[16, W], [32, E], E, E], 11: [[64, NE], [128, NW], W, W], 13: [[16, SW], [128, SE], N, N], 14: [[32, N], [64, S], S, S] };

/** The game's table state suffix and dir from its joined sides (near: N 1, S 2, E 4, W 8) and corners (NE 16, SE 32, SW 64, NW 128). */
export function tableLook(near, corners, tableAt = () => false) {
  if (near === 0) return ['', S];
  if (CARDINAL.includes(near)) return ['_1tileendtable', near];
  if (near === 3) return ['_1tilethick', S];
  if (near === 12) return ['_1tilethick', E];
  if ([NE, SE, NW, SW].includes(near)) return [tableAt(near) ? '_dir' : '_1tilethick', near];
  if (near === 15) return ['_middle', S];
  const [a, b, full, bare] = THREE[near];
  const both = a[0] | b[0];
  if ((corners & both) === both) return ['_dir', full];
  // The game only has art for one filled corner when no other corner is filled.
  if (corners === a[0]) return ['_dir3', a[1]];
  if (corners === b[0]) return ['_dir3', b[1]];
  return ['_dir2', bare];
}
