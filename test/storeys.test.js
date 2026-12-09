import test from 'node:test'; import assert from 'node:assert/strict';
import { parseDmm } from '../src/dmm.js';
import { planEdit } from '../src/edit.js';
import { planResize } from '../src/resize.js';
import { planStoreys, StoreysError } from '../src/storeys.js';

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
  '/obj/structure/table': '/obj/structure', '/obj/structure/wild/bush': '/obj/structure/wild', '/obj/structure/wild': '/obj/structure',
  '/obj/item/gun': '/obj/item', '/obj/machinery/washer': '/obj/machinery', '/obj/machinery': '/obj', '/obj/roof': '/obj', '/obj/covers': '/obj', '/obj/structure': '/obj', '/obj/item': '/obj',
  '/obj/effect/landmark': '/obj/effect', '/obj/effect': '/obj', '/mob/cat': '/mob',
};
const VALUES = {
  '/turf/floor/wood': { icon: "'icons/floor.dmi'", icon_state: '"wood"' },
  '/turf/wall/wood': { density: 'TRUE', icon: "'icons/walls.dmi'", icon_state: '"wood"' },
  '/turf/wall/stone': { density: '1', icon: "'icons/walls.dmi'", icon_state: '"stone"' },
  '/obj/covers/stairs': { stairs: 'TRUE', icon: "'icons/stairs.dmi'", icon_state: '"wood_stairs"', name: '"stairs"' },
  '/obj/structure/multiz/ladder': { icon: "'icons/ladder.dmi'", icon_state: '"ladder"', istop: 'FALSE' },
  '/obj/structure/table': { opacity: '0' },
  '/area/deck': { location: '1' },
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
  assert.equal(stack(m, 3, 1)[1], '/obj/effect/landmark{name = "spawn"}');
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
