import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os'; import path from 'node:path';
import { stepMapFile } from '../src/edit-project.js';
import { parseDmm } from '../src/dmm.js';
import { planEdit } from '../src/edit.js';
import { planResize } from '../src/resize.js';
import { planLevels, planStoreys, StoreysError } from '../src/storeys.js';

// Three levels: the surface (z1), a first floor (z2) and a second (z3).
const DICT = [
  '"g" = (/turf/grass,/area/out)',
  '"h" = (/turf/floor/wood,/area/house)',
  '"s" = (/obj/covers/stairs{dir = 1},/turf/floor/wood,/area/house)',
  '"l" = (/obj/structure/multiz/ladder,/turf/floor/wood,/area/house)',
  '"o" = (/turf/sky,/area/out)',
  '"r" = (/obj/roof,/turf/sky,/area/out)',
  '"f" = (/obj/structure/table{dir = 4},/obj/item/gun{name = "rifle"},/turf/floor/wood,/area/deck)',
  '"w" = (/turf/wall/wood,/area/deck)',
  '"k" = (/turf/wall/stone,/area/deck)',
  '"t" = (/obj/structure/multiz/ladder{istop = 1},/turf/floor/wood,/area/deck)',
  '"m" = (/mob/cat,/turf/floor/wood,/area/deck)',
  '"d" = (/obj/effect/landmark{name = "spawn"},/turf/floor/wood,/area/deck)',
  '"p" = (/obj/structure/wild/bush,/turf/floor/wood,/area/deck)',
  '"u" = (/obj/machinery/washer{name = "washer"},/turf/floor/wood,/area/deck)',
].join('\n');
const SRC = `${DICT}
(1,1,1) = {"
ghg
hhl
rsg
"}
(1,1,2) = {"
wfk
mft
rod
"}
(1,1,3) = {"
puo
ooo
ooo
"}
`;
const PARENTS = {
  '/turf/grass': '/turf', '/turf/floor/wood': '/turf', '/turf/sky': '/turf', '/turf/wall/wood': '/turf', '/turf/wall/stone': '/turf',
  '/area/out': '/area', '/area/house': '/area', '/area/deck': '/area',
  '/obj/covers/stairs': '/obj/covers', '/obj/structure/multiz/ladder': '/obj/structure/multiz', '/obj/structure/multiz': '/obj/structure',
  '/obj/structure/table': '/obj/structure', '/obj/structure/bookcase': '/obj/structure', '/obj/structure/wild/bush': '/obj/structure/wild', '/obj/structure/wild': '/obj/structure',
  '/obj/item/gun': '/obj/item', '/obj/machinery/washer': '/obj/machinery', '/obj/machinery': '/obj', '/obj/roof': '/obj', '/obj/covers': '/obj', '/obj/structure': '/obj', '/obj/item': '/obj',
  '/obj/effect/landmark': '/obj/effect', '/obj/effect': '/obj', '/mob/cat': '/mob',
  '/obj/structure/loft': '/obj/structure', '/obj/structure/loft/built': '/obj/structure/loft', '/obj/structure/loft/built/roof_top': '/obj/structure/loft/built',
  '/obj/structure/loft/wall': '/obj/structure/loft', '/obj/structure/loft/wall/built': '/obj/structure/loft/wall', '/obj/structure/loft/wall/built/stone': '/obj/structure/loft/wall/built',
  '/obj/structure/loft_stairs': '/obj/structure', '/obj/structure/loft_stairs/built': '/obj/structure/loft_stairs', '/obj/structure/loft_stairs/upper_ladder': '/obj/structure/loft_stairs',
  '/obj/effect/decal/cleanable/blood': '/obj/effect/decal', '/obj/effect/decal': '/obj/effect',
};
const VALUES = {
  '/turf/floor/wood': { icon: "'icons/floor.dmi'", icon_state: '"wood"' },
  '/turf/wall/wood': { density: 'TRUE', icon: "'icons/walls.dmi'", icon_state: '"wood"' },
  '/turf/wall/stone': { density: '1', icon: "'icons/walls.dmi'", icon_state: '"stone"' },
  '/obj/covers/stairs': { stairs: 'TRUE', icon: "'icons/stairs.dmi'", icon_state: '"wood_stairs"', name: '"stairs"' },
  '/obj/structure/multiz/ladder': { icon: "'icons/ladder.dmi'", icon_state: '"ladder"', istop: 'FALSE' },
  '/obj/structure/table': { opacity: '0' },
  '/obj/structure/bookcase': { opacity: '1' },
  '/area/deck': { location: '1' },
  '/obj/structure/loft': { storey: '1', invisibility: '30' },
  '/obj/structure/loft_stairs': { storey: '1', from_storey: '0' },
};
const facts = (defines = {}) => ({
  isA(p, base) { for (let t = p; t; t = PARENTS[t]) if (t === base) return true; return false; },
  value(p, name) { for (let t = p; t; t = PARENTS[t]) if (VALUES[t]?.[name] !== undefined) return VALUES[t][name]; return null; },
  define: name => defines[name] ?? null,
});
const after = (src, patch) => parseDmm(planEdit(src, patch).text);
const stack = (map, x, y, z = 1) => map.inspectCell(x, y, z).atoms.map(a => a.raw.trim());

test('folds upper levels into storeys of the surface by the migration rules', () => {
  const plan = planStoreys(parseDmm(SRC), { surface: 1, facts: facts() });
  assert.deepEqual(plan.resize, { maxZ: 1 });
  assert.equal(plan.patch.bounds.z, 1);
  const m = after(SRC, plan.patch);
  // A floor under a floor of the level above is a room; furniture is a fitting, items lie on the floor.
  assert.deepEqual(stack(m, 2, 3), [
    "/obj/structure/loft/built{icon = 'icons/floor.dmi'; icon_state = \"wood\"}",
    '/obj/structure/table{dir = 4; storey_fitting = 1; invisibility = 30; layer = 9.15}',
    '/obj/item/gun{name = "rifle"; loft_item = 1; invisibility = 30; layer = 9.2}',
    "/obj/structure/loft/built/roof_top{icon = 'icons/floor.dmi'; icon_state = \"wood\"; storey = 2; hide_level = 31; invisibility = 31}",
    // A machine is a fitting too, carried up with its storey.
    '/obj/machinery/washer{name = "washer"; storey_fitting = 2; invisibility = 31; layer = 9.15}',
    '/turf/floor/wood', '/area/house']);
  // Dense turfs become loft walls on a floor: wooden or stone by the turf.
  assert.deepEqual(stack(m, 1, 3).slice(0, 2), ['/obj/structure/loft/built', "/obj/structure/loft/wall/built{icon = 'icons/walls.dmi'; icon_state = \"wood\"}"]);
  assert.equal(stack(m, 3, 3)[1], "/obj/structure/loft/wall/built/stone{icon = 'icons/walls.dmi'; icon_state = \"stone\"}");
  // The ladder's foot on the surface becomes a ladder to storey 1; its top end goes.
  assert.deepEqual(stack(m, 3, 2), ["/obj/structure/loft_stairs/upper_ladder{icon = 'icons/ladder.dmi'; icon_state = \"ladder\"}", "/obj/structure/loft/built/roof_top{icon = 'icons/floor.dmi'; icon_state = \"wood\"}", '/turf/floor/wood', '/area/house']);
  // Surface stairs under open air climb to storey 1, keeping their look and name.
  assert.equal(stack(m, 2, 1)[0], "/obj/structure/loft_stairs/built{icon = 'icons/stairs.dmi'; icon_state = \"wood_stairs\"; dir = 1; name = \"stairs\"}");
  // One roof per column comes down; landmarks come down; people stay and are reported.
  assert.equal(stack(m, 1, 1)[0], '/obj/roof');
  assert.equal(stack(m, 3, 1)[0], '/obj/effect/landmark{name = "spawn"}');
  const r = plan.report;
  assert.deepEqual([r.floors, r.rooftops, r.walls, r.ladders, r.fittings, r.items, r.landmarks, r.surfaceWays, r.roofs], [2, 7, 2, 0, 3, 2, 1, 2, 1]);
  assert.deepEqual(r.leftBehind.map(l => [l.x, l.y, l.z, l.atom, l.why]), [[1, 2, 2, '/mob/cat', 'not moved'], [1, 3, 3, '/obj/structure/wild/bush', 'not a fitting']]);
  assert.deepEqual(r.stairsToNothing, []);
  // The folded map then drops the upper levels.
  assert.equal(parseDmm(planResize(planEdit(SRC, plan.patch).text, plan.resize).text).world.maxZ, 1);
});

test('indoor areas roof their tiles over when the profile names the indoor define', () => {
  const plan = planStoreys(parseDmm(SRC), { surface: 1, facts: facts({ AREA_INSIDE: '1' }) });
  assert.equal(plan.report.rooftops, 0);
  assert.equal(plan.report.floors, 9);
});

test('a flight drawn on two levels is one flight; a flight with no floor at its top is reported', () => {
  const src = `${DICT}
"S" = (/obj/covers/stairs{dir = 1},/turf/floor/wood,/area/deck)
(1,1,1) = {"
h
h
"}
(1,1,2) = {"
u
S
"}
(1,1,3) = {"
o
S
"}
`;
  const plan = planStoreys(parseDmm(src), { surface: 1, facts: facts() });
  const m = after(src, plan.patch);
  assert.equal(plan.report.stairs, 1);
  assert.equal(plan.report.flightTops, 1);
  assert.equal(stack(m, 1, 1)[0], "/obj/structure/loft_stairs/built{icon = 'icons/stairs.dmi'; icon_state = \"wood_stairs\"; dir = 1; name = \"stairs\"; from_storey = 1; storey = 2; storey_fitting = 1; invisibility = 30; layer = 9.15}");
  assert.deepEqual(plan.report.stairsToNothing, [{ x: 1, y: 1, fromStorey: 1, dir: 1 }]);
});

test('refuses levels it cannot drop and missing facts', () => {
  const map = parseDmm(SRC);
  assert.throws(() => planStoreys(map, { surface: 1 }), StoreysError);
  assert.throws(() => planStoreys(map, { surface: 4, facts: facts() }), /not in the map/);
  assert.throws(() => planStoreys(map, { surface: 3, facts: facts() }), /No levels/);
  assert.throws(() => planStoreys(map, { surface: 1, levels: [2], facts: facts() }), /top of the map/);
  assert.throws(() => planStoreys(map, { surface: 1, levels: [3], facts: facts() }), /straight above/);
  assert.throws(() => planStoreys(map, { surface: 1, facts: facts(), profile: 'nope' }), /Unknown profile/);
});

// Pocket Stronghold: two cave levels (z1, z2), the surface (z3) and a sky level (z4).
const PS_DICT = [
  '"r" = (/turf/open/genturf,/area/cavesgen)',
  '"k" = (/turf/closed/mineral/stone,/area/cavesgen)',
  '"f" = (/turf/open/floor/rock,/area/fortress)',
  '"w" = (/turf/closed/wall/stone,/area/fortress)',
  '"o" = (/turf/open/openspace,/area/surface)',
  '"L" = (/obj/structure/ladder,/turf/open/floor/rock,/area/fortress)',
  '"S" = (/obj/structure/stairs{dir = 1},/turf/open/floor/rock,/area/fortress)',
  '"t" = (/obj/structure/table,/obj/item/ingot{amount = 2},/turf/open/floor/rock,/area/fortress)',
  '"c" = (/mob/living/cat,/turf/open/floor/rock,/area/fortress)',
  '"v" = (/turf/open/lava,/area/cavesgen)',
  '"g" = (/turf/open/floor/dirt/grass,/area/surface)',
  '"G" = (/obj/structure/ladder,/turf/open/floor/dirt/grass,/area/surface)',
  '"x" = (/turf/closed/indestructible/black,/area/surface)',
  '"m" = (/turf/closed/mineral/stone,/area/surface)',
  '"F" = (/turf/open/floor/wooden,/area/surface)',
].join('\n');
const PS_SRC = `${PS_DICT}
(1,1,1) = {"
rLv
fcr
"}
(1,1,2) = {"
rLk
twS
"}
(1,1,3) = {"
gGg
ggx
"}
(1,1,4) = {"
omo
oFx
"}
`;
const PS_PARENTS = {
  '/turf/open/genturf': '/turf/open', '/turf/open/floor/rock': '/turf/open/floor', '/turf/open/floor/dirt/grass': '/turf/open/floor', '/turf/open/floor/wooden': '/turf/open/floor',
  '/turf/open/floor': '/turf/open', '/turf/open/openspace': '/turf/open', '/turf/open/lava': '/turf/open', '/turf/open': '/turf',
  '/turf/closed/mineral/stone': '/turf/closed/mineral', '/turf/closed/mineral': '/turf/closed', '/turf/closed/wall/stone': '/turf/closed/wall', '/turf/closed/wall': '/turf/closed',
  '/turf/closed/indestructible/black': '/turf/closed/indestructible', '/turf/closed/indestructible': '/turf/closed', '/turf/closed': '/turf',
  '/area/cavesgen': '/area', '/area/fortress': '/area', '/area/surface': '/area',
  '/obj/structure/ladder': '/obj/structure', '/obj/structure/stairs': '/obj/structure', '/obj/structure/table': '/obj/structure', '/obj/structure/bookcase': '/obj/structure', '/obj/structure': '/obj',
  '/obj/item/ingot': '/obj/item', '/obj/item': '/obj', '/mob/living/cat': '/mob/living', '/mob/living': '/mob',
};
const PS_VALUES = {
  '/turf/closed': { density: 'TRUE' },
  '/turf/open/floor/rock': { icon: "'icons/rock.dmi'", icon_state: '"rock"' },
  '/turf/open/floor/wooden': { icon: "'icons/wood.dmi'", icon_state: '"wood"' },
  '/turf/closed/wall/stone': { icon: "'icons/wall.dmi'", icon_state: '"stone"' },
  '/turf/closed/mineral/stone': { icon: "'icons/mineral.dmi'", icon_state: '"rock"' },
  '/obj/structure/ladder': { icon: "'icons/ladder.dmi'", icon_state: '"ladder"' },
};
const psFacts = {
  isA(p, base) { for (let t = p; t; t = PS_PARENTS[t]) if (t === base) return true; return false; },
  value(p, name) { for (let t = p; t; t = PS_PARENTS[t]) if (PS_VALUES[t]?.[name] !== undefined) return PS_VALUES[t][name]; return null; },
};

test('ps13 folds cave levels into rock storeys and sky into storeys, keeping only the surface', () => {
  const plan = planStoreys(parseDmm(PS_SRC), { surface: 3, profile: 'ps13', facts: psFacts });
  assert.deepEqual(plan.resize, { maxZ: 1, offsetZ: -2 });
  const m = after(PS_SRC, plan.patch);
  // Undug rock lays nothing: a column of rock under grass stays plain grass.
  assert.deepEqual(stack(m, 1, 2, 3), ['/turf/open/floor/dirt/grass', '/area/surface']);
  // Dug cells keep their floor look; the deeper storey first; things keep their storey.
  assert.deepEqual(stack(m, 1, 1, 3), [
    "/obj/structure/storey/dug{icon = 'icons/rock.dmi'; icon_state = \"rock\"; storey = -2}",
    "/obj/structure/storey/dug{icon = 'icons/rock.dmi'; icon_state = \"rock\"; storey = -1}",
    '/obj/structure/table{storey = -1}',
    '/obj/item/ingot{amount = 2; storey = -1}',
    '/turf/open/floor/dirt/grass', '/area/surface']);
  // A built wall in a cave is a dug cell with a wall; stairs climb to the storey above.
  assert.deepEqual(stack(m, 2, 1, 3), [
    "/obj/structure/storey/dug{icon = 'icons/rock.dmi'; icon_state = \"rock\"; storey = -2}",
    '/mob/living/cat{storey = -2}',
    "/obj/structure/storey/dug{storey = -1}",
    "/obj/structure/storey/wall{icon = 'icons/wall.dmi'; icon_state = \"stone\"; storey = -1}",
    "/obj/structure/storey/floor{icon = 'icons/wood.dmi'; icon_state = \"wood\"; storey = 1}",
    '/turf/open/floor/dirt/grass', '/area/surface']);
  assert.equal(stack(m, 3, 1, 3)[1], '/obj/structure/storey/stairs{dir = 1; from_storey = -1; storey = 0}');
  // A ladder through three levels: two storey ladders, the surface one is the top end.
  assert.deepEqual(stack(m, 2, 2, 3), [
    "/obj/structure/storey/dug{icon = 'icons/rock.dmi'; icon_state = \"rock\"; storey = -2}",
    "/obj/structure/storey/ladder{icon = 'icons/ladder.dmi'; icon_state = \"ladder\"; from_storey = -2; storey = -1}",
    "/obj/structure/storey/dug{icon = 'icons/rock.dmi'; icon_state = \"rock\"; storey = -1}",
    "/obj/structure/storey/ladder{icon = 'icons/ladder.dmi'; icon_state = \"ladder\"; from_storey = -1; storey = 0}",
    "/obj/structure/storey/floor{storey = 1}",
    "/obj/structure/storey/wall{icon = 'icons/mineral.dmi'; icon_state = \"rock\"; natural = 1; storey = 1}",
    '/turf/open/floor/dirt/grass', '/area/surface']);
  const r = plan.report;
  assert.equal(r.edges, 1);
  assert.deepEqual([r.dug, r.walls, r.floors, r.stairs, r.ladders, r.ladderTops, r.fittings, r.items], [7, 2, 2, 1, 2, 1, 1, 1]);
  assert.equal(r.mobs, 1);
  assert.equal(stack(m, 2, 1, 3)[1], '/mob/living/cat{storey = -2}');
  assert.equal(r.leftBehindCount, 0);
  assert.deepEqual(r.unsupported.map(u => [u.x, u.y, u.z, u.atom]), [[3, 2, 1, '/turf/open/lava']]);
  assert.equal(r.areasDropped['/area/cavesgen'], 5);
  // Dropping the folded levels leaves the surface as level 1.
  const flat = parseDmm(planResize(planEdit(PS_SRC, plan.patch).text, plan.resize).text);
  assert.equal(flat.world.maxZ, 1);
  assert.equal(flat.inspectCell(3, 1, 1).atoms.at(-2).raw.trim(), '/turf/closed/indestructible/black');
});

test('ps13 refuses partial folds; civ13 refuses levels below', () => {
  const map = parseDmm(PS_SRC);
  assert.throws(() => planStoreys(map, { surface: 3, below: [2], profile: 'ps13', facts: psFacts }), /bottom of the map/);
  assert.throws(() => planStoreys(map, { surface: 3, below: [1], profile: 'ps13', facts: psFacts }), /straight under/);
  assert.throws(() => planStoreys(map, { surface: 1, below: [1], facts: psFacts }), /does not fold levels under/);
});

test('resize offsetZ drops the lowest levels', () => {
  const r = planResize(PS_SRC, { maxZ: 2, offsetZ: -2 });
  const m = parseDmm(r.text);
  assert.equal(m.world.maxZ, 2);
  assert.equal(m.inspectCell(1, 1, 1).atoms[0].raw.trim(), '/turf/open/floor/dirt/grass');
  assert.deepEqual(r.offset, { x: 0, y: 0, z: -2 });
  assert.equal(r.croppedCells, 12);
});

test('a game profile from JSON extends a built-in one, and its hide levels set the storey cap', () => {
  const custom = { extends: 'civ13', floor: '/obj/structure/deck/floor', hideLevels: [30, 31, 32, 33, 34, 35, 36] };
  const plan = planStoreys(parseDmm(SRC), { surface: 1, facts: facts(), profile: custom });
  const text = JSON.stringify(plan.patch);
  assert.ok(text.includes('/obj/structure/deck/floor') && !text.includes('/obj/structure/loft/built"'));
  const tall = [DICT, ...Array.from({ length: 7 }, (_, i) => `(1,1,${i + 1}) = {"\n${i ? 'ooo\nooo\nooo' : 'ggg\nggg\nggg'}\n"}`)].join('\n') + '\n';
  assert.throws(() => planStoreys(parseDmm(tall), { surface: 1, facts: facts() }), /At most 5 storeys/);
  assert.doesNotThrow(() => planStoreys(parseDmm(tall), { surface: 1, facts: facts(), profile: custom }));
  assert.throws(() => planStoreys(parseDmm(SRC), { surface: 1, facts: facts(), profile: { extends: 'civ13', hideLevels: [30] } }), /At most 1 storeys/);
});

test('a game profile can name more decal roots, laid on the boards like decals', () => {
  const src = SRC.replace('"d" = (/obj/effect/landmark{name = "spawn"},', '"d" = (/obj/effect/landmark{name = "spawn"; storey_fitting = 1},/obj/effect/floor_decal/trim{dir = 4},');
  const withTrim = { ...facts(), isA(p, base) { return p === '/obj/effect/floor_decal/trim' ? ['/obj/effect/floor_decal/trim', '/obj/effect/floor_decal', '/obj/effect', '/obj'].includes(base) : facts().isA(p, base); } };
  const plain = planStoreys(parseDmm(src), { surface: 1, facts: withTrim });
  assert.ok(plain.report.leftBehind.some(row => row.atom.includes('floor_decal')), 'not a decal root of civ13');
  const plan = planStoreys(parseDmm(src), { surface: 1, facts: withTrim, profile: { extends: 'civ13', decals: ['/obj/effect/floor_decal'] } });
  const map = after(src, plan.patch);
  assert.ok(stack(map, 3, 1).includes('/obj/effect/floor_decal/trim{dir = 4; invisibility = 30; layer = 9.05}'));
  assert.ok(stack(map, 3, 1).includes('/obj/effect/landmark{name = "spawn"; storey_fitting = 1}'), 'a landmark keeps its overrides');
  assert.equal(plan.report.decals, 1);
  assert.throws(() => planStoreys(parseDmm(src), { surface: 1, facts: withTrim, profile: { extends: 'civ13', decals: '/obj/effect/floor_decal' } }), /decals must be a list of type paths/);
});

test('a game profile refuses unknown keys, bad shapes and a missing base', () => {
  const plan = profile => planStoreys(parseDmm(SRC), { surface: 1, facts: facts(), profile });
  assert.throws(() => plan({ floor: '/obj/x' }), /must extend one of civ13, ps13/);
  assert.throws(() => plan({ extends: 'civ13', flooor: '/obj/x' }), /flooor is not one civ13 has/);
  assert.throws(() => plan({ extends: 'civ13', floor: 'obj x' }), /floor must be a type path/);
  assert.throws(() => plan({ extends: 'civ13', open: '/turf/sky' }), /open must be a list of type paths/);
  assert.throws(() => plan({ extends: 'civ13', hideLevels: [] }), /hideLevels must be a list/);
  assert.throws(() => plan({ extends: 'ps13', kind: 'loft' }), /kind is not one ps13 has/);
});

// Levels from storeys: the folded map lifted back onto levels, and folded again.
const cells = text => { const m = parseDmm(text), out = []; for (let z = 1; z <= m.world.maxZ; z++) for (let y = 1; y <= m.world.maxY; y++) for (let x = 1; x <= m.world.maxX; x++) out.push(`${x},${y},${z}: ${stack(m, x, y, z).join(',')}`); return out; };
const fold = (src, surface = 1) => { const plan = planStoreys(parseDmm(src), { surface, facts: facts() }); return planResize(planEdit(src, plan.patch).text, plan.resize).text; };
const unfold = (src, options = {}) => { const plan = planLevels(parseDmm(src), { facts: facts(), ...options }); return { plan, text: planEdit(planResize(src, plan.resize).text, plan.patch).text }; };

test('lifts storeys onto levels without their storey vars (keeping their layer), and folding them again gives every tile back', () => {
  const folded = fold(SRC);
  const { plan, text } = unfold(folded);
  assert.deepEqual(plan.resize, { maxZ: 3, fill: ['/turf/sky', '/area/house'] });
  assert.deepEqual(plan.report.levels, [2, 3]);
  assert.equal(plan.report.normalised, 0);
  assert.equal(plan.report.keptCount, 0);
  const m = parseDmm(text);
  assert.equal(m.world.maxZ, 3);
  // The surface keeps its own things: the stairs from the ground, the column's roof, landmarks.
  assert.deepEqual(stack(m, 2, 3), ['/turf/floor/wood', '/area/house']);
  // Storey 1 and 2 stand on their own levels, drawn as editors draw anything.
  assert.deepEqual(stack(m, 2, 3, 2), ["/obj/structure/loft/built{icon = 'icons/floor.dmi'; icon_state = \"wood\"; invisibility = 0}", '/obj/structure/table{dir = 4; layer = 9.15}', '/obj/item/gun{name = "rifle"; layer = 9.2}', '/turf/sky', '/area/house']);
  assert.deepEqual(stack(m, 2, 3, 3), ["/obj/structure/loft/built/roof_top{icon = 'icons/floor.dmi'; icon_state = \"wood\"; invisibility = 0}", '/obj/machinery/washer{name = "washer"; layer = 9.15}', '/turf/sky', '/area/house']);
  // Folding the levels again is the folded map, tile for tile.
  assert.deepEqual(cells(fold(text)), cells(folded));
});

test('a turf painted on a lifted level folds by the level rules; ways from the ground stay', () => {
  const folded = fold(SRC);
  const { text } = unfold(folded);
  const m = parseDmm(text);
  // Paint a stone wall on storey 1 over open air, and a wooden floor on storey 2 beside the roof top.
  const patch = { edits: [
    { x: 3, y: 3, z: 2, expect: stack(m, 3, 3, 2), set: ['/turf/wall/stone', '/area/house'] },
    { x: 3, y: 1, z: 3, expect: stack(m, 3, 1, 3), set: ['/turf/floor/wood', '/area/house'] },
  ] };
  const edited = planEdit(text, patch).text;
  const back = parseDmm(fold(edited));
  assert.equal(back.world.maxZ, 1);
  assert.ok(stack(back, 3, 3).includes('/obj/structure/loft/wall/built/stone{icon = \'icons/walls.dmi\'; icon_state = "stone"}'));
  assert.ok(stack(back, 3, 1).some(a => a.startsWith('/obj/structure/loft/built/roof_top{icon = \'icons/floor.dmi\'; icon_state = "wood"; storey = 2')));
  // The ladder up from the ground stayed on the surface all along.
  assert.equal(stack(back, 3, 2)[0], "/obj/structure/loft_stairs/upper_ladder{icon = 'icons/ladder.dmi'; icon_state = \"ladder\"}");
});

test('keeps on the surface what folding back would change, and refuses what it cannot lift', () => {
  const src = `"a" = (/obj/structure/loft/built{storey = 1},/obj/structure/table{storey_fitting = 1; invisibility = 99},/obj/structure/loft/built{storey = -1; hide_level = 35; invisibility = 35},/obj/structure/table{layer = 9.15; storey_fitting = 2; invisibility = 31},/obj/effect/decal/cleanable/blood{invisibility = 30; layer = 9.05},/turf/floor/wood,/area/out)
(1,1,1) = {"
a
"}
`;
  const { plan, text } = unfold(src);
  assert.equal(plan.report.keptCount, 3);
  assert.deepEqual(plan.report.kept.map(k => k.why), ["storey vars differ from storey 1's", "storey vars differ from storey 1's", 'under the surface']);
  assert.equal(plan.report.fittings, 1);
  assert.equal(plan.report.decals, 1);
  assert.equal(plan.report.normalised, 1);
  const m = parseDmm(text);
  assert.deepEqual(stack(m, 1, 1, 2), ['/obj/effect/decal/cleanable/blood{layer = 9.05}', '/turf/sky', '/area/out']);
  assert.deepEqual(stack(m, 1, 1, 3), ['/obj/structure/table{layer = 9.15}', '/turf/sky', '/area/out']);
  assert.throws(() => planLevels(parseDmm(SRC), { facts: facts() }), /No storeys on the surface/);
  assert.throws(() => planLevels(parseDmm(SRC), { surface: 1, facts: facts() }), /must be the top level/);
  assert.throws(() => planLevels(parseDmm(src), { facts: facts(), profile: 'ps13' }), /keep their authored levels/);
  assert.throws(() => planLevels(parseDmm(src), { facts: facts(), fillArea: '/turf/sky' }), /not an area/);
});

test('stairs between storeys go up with the storey they climb from and come back the same', () => {
  const src = `${DICT}
(1,1,1) = {"
h
h
"}
(1,1,2) = {"
h
s
"}
(1,1,3) = {"
h
o
"}
`;
  const folded = fold(src);
  const { plan, text } = unfold(folded);
  assert.equal(plan.report.ways, 1);
  const m = parseDmm(text);
  assert.equal(stack(m, 1, 1, 2)[0], "/obj/structure/loft_stairs/built{icon = 'icons/stairs.dmi'; icon_state = \"wood_stairs\"; dir = 1; name = \"stairs\"; layer = 9.15}");
  assert.deepEqual(cells(fold(text)), cells(folded));
});

test('an opaque fitting comes back with the same text', () => {
  const src = `${DICT}
"B" = (/obj/structure/bookcase{name = "shelf"},/turf/floor/wood,/area/deck)
(1,1,1) = {"
h
"}
(1,1,2) = {"
B
"}
`;
  const folded = fold(src);
  assert.ok(stack(parseDmm(folded), 1, 1).includes('/obj/structure/bookcase{name = "shelf"; opacity = 0; storey_fitting = 1; invisibility = 30; layer = 9.15}'));
  const { plan, text } = unfold(folded);
  assert.equal(plan.report.normalised, 0);
  assert.deepEqual(cells(fold(text)), cells(folded));
});

test('stepMapFile lifts and folds back in one atomic write each, checking each patch base', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'storey-steps-'));
  try {
    const folded = fold(SRC);
    await writeFile(path.join(dir, 'm.dmm'), folded);
    const plan = planLevels(parseDmm(folded), { facts: facts() });
    const resized = await stepMapFile({ root: dir, map: 'm.dmm', steps: [{ resize: plan.resize }] });
    assert.equal(resized.applied, false);
    assert.equal(await readFile(path.join(dir, 'm.dmm'), 'utf8'), folded);
    await assert.rejects(stepMapFile({ root: dir, map: 'm.dmm', steps: [{ resize: plan.resize }, { edit: { base: 'f'.repeat(64), ...plan.patch } }], apply: true }), /patch was made for/);
    await assert.rejects(stepMapFile({ root: dir, map: 'm.dmm', steps: [{ resize: { ...plan.resize, base: '0'.repeat(64) } }], apply: true }), /resize was made for/);
    const lift = await stepMapFile({ root: dir, map: 'm.dmm', steps: [{ resize: plan.resize }, { edit: { base: resized.newSha256, ...plan.patch } }], apply: true });
    assert.deepEqual(lift.steps.map(st => st.kind), ['resize', 'edit']);
    const lifted = await readFile(path.join(dir, 'm.dmm'), 'utf8');
    assert.equal(parseDmm(lifted).world.maxZ, 3);
    const back = planStoreys(parseDmm(lifted), { surface: 1, facts: facts(), base: lift.newSha256 });
    await stepMapFile({ root: dir, map: 'm.dmm', steps: [{ edit: back.patch }, { resize: back.resize }], apply: true });
    assert.deepEqual(cells(await readFile(path.join(dir, 'm.dmm'), 'utf8')), cells(folded));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('planStoreys respects per-tile density overrides on upper-level turfs', () => {
  const src = [
    '"g" = (/turf/grass,/area/out)',
    '"a" = (/turf/wall/wood{density = 0},/area/deck)',
    '"b" = (/turf/floor/wood{density = 1},/area/deck)',
    '(1,1,1) = {"',
    'gg',
    '"}',
    '(1,1,2) = {"',
    'ab',
    '"}',
    '',
  ].join('\n');
  const folded = fold(src);
  const parsed = parseDmm(folded);
  const c1 = parsed.inspectCell(1, 1, 1).atoms.map(a => a.raw);
  const c2 = parsed.inspectCell(2, 1, 1).atoms.map(a => a.raw);
  assert.ok(!c1.some(r => r.startsWith('/obj/structure/loft/wall')), `expected no wall for density = 0, got ${c1.join(', ')}`);
  assert.ok(c1.some(r => r.startsWith('/obj/structure/loft/built{') || r.startsWith('/obj/structure/loft/built/roof_top')), `expected floor/rooftop for density = 0, got ${c1.join(', ')}`);
  assert.ok(c2.some(r => r.startsWith('/obj/structure/loft/wall')), `expected loft wall for density = 1, got ${c2.join(', ')}`);
});
