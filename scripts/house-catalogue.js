#!/usr/bin/env node
/**
 * The ready rooms Civ13's "Plan a room" offers: house plan drawings by kind and size, a few layouts each,
 * every door to the south (the game turns them). Writes a new JSON file; Civ13 keeps it as
 * code/game/objects/room_plans.json and its tests read every plan in it with the game's own checks.
 *
 *   node scripts/house-catalogue.js --out room_plans.json
 */
import { writeFile } from 'node:fs/promises';
import { generateHousePlan } from '../src/house-plan.js';

export const KINDS = [
  { id: 'living', name: 'Living room', storeys: ['living'] },
  { id: 'bedroom', name: 'Bedroom', storeys: ['bedroom'] },
  { id: 'kitchen', name: 'Kitchen', storeys: ['kitchen'] },
  { id: 'workshop', name: 'Workshop', storeys: ['workshop'] },
  { id: 'smithy', name: 'Smithy', storeys: ['smithy'] },
  { id: 'store', name: 'Store', storeys: ['store'] },
  { id: 'inn', name: 'Tavern', storeys: ['inn'] },
  { id: 'hall', name: 'Meeting hall', storeys: ['hall'] },
  { id: 'home', name: 'House with a bedroom upstairs', storeys: ['kitchen', 'bedroom'] },
  { id: 'shophouse', name: 'Store with a home upstairs', storeys: ['store', 'living'] },
  { id: 'workhouse', name: 'Workshop with a bedroom upstairs', storeys: ['workshop', 'bedroom'] },
  { id: 'smithhouse', name: 'Smithy with a bedroom upstairs', storeys: ['smithy', 'bedroom'] },
  { id: 'lodging', name: 'Tavern with beds upstairs', storeys: ['inn', 'bedroom'] },
];
export const SIZES = [
  { id: 'small', name: 'Small', width: 5, height: 5 },
  { id: 'medium', name: 'Medium', width: 7, height: 6 },
  { id: 'large', name: 'Large', width: 10, height: 8 },
  { id: 'great', name: 'Very large', width: 13, height: 10 },
];
export const LAYOUTS = 4;

/** {kinds, sizes, plans: {kind: {size: [drawing, ...]}}}; a drawing is the runs of a C13HOUSE code. */
export function houseCatalogue() {
  const plans = {};
  for (const kind of KINDS) {
    plans[kind.id] = {};
    for (const size of SIZES) {
      const found = [];
      for (let i = 0; found.length < LAYOUTS && i < 40; i++) {
        const { code } = generateHousePlan({ width: size.width, height: size.height, storeys: kind.storeys, door: 'S', seed: `${kind.id} ${size.id} ${i}` });
        const drawing = code.split('/')[3];
        if (!found.includes(drawing)) found.push(drawing);
      }
      if (found.length < LAYOUTS) throw new Error(`Only ${found.length} layouts for a ${size.id} ${kind.id}`);
      plans[kind.id][size.id] = found;
    }
  }
  return { kinds: KINDS.map(({ id, name, storeys }) => ({ id, name, storeys: storeys.length })), sizes: SIZES, plans };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const at = process.argv.indexOf('--out'), out = at > 0 ? process.argv[at + 1] : null;
  if (!out) { console.error('Usage: node scripts/house-catalogue.js --out FILE.json'); process.exit(2); }
  const made = houseCatalogue();
  await writeFile(out, `${JSON.stringify(made, null, 1)}\n`, { flag: 'wx' });
  console.log(`${out}: ${KINDS.length} kinds, ${SIZES.length} sizes, ${LAYOUTS} layouts each`);
}
