/**
 * Ability mana costs per rank, from the kit reference data (reference/kits, written by
 * sync-kits.mjs), for champions whose resource is mana. Data Dragon's costs, as for cooldowns:
 * the game data's cost array is off by a rank (Annie's Disintegrate reads 65–85 there, 60–80
 * in Data Dragon and on the wiki).
 *   node scripts/gen-costs.mjs  →  src/data/generated/costs.json
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const champions = JSON.parse(readFileSync(join(root, 'src/data/generated/champions.json'), 'utf8'));
const out = {};
for (const file of readdirSync(join(root, 'reference/kits'))) {
  const kit = JSON.parse(readFileSync(join(root, 'reference/kits', file), 'utf8'));
  if (champions[kit.key]?.resource !== 'Mana') continue;
  const costs = {};
  for (const slot of ['Q', 'W', 'E', 'R']) {
    const ability = kit.abilities[slot];
    const c = ability?.ddragonCost ?? ability?.spells?.[0]?.cost;
    const ranks = ability?.maxRank ?? (slot === 'R' ? 3 : 5);
    const arr = Array.isArray(c) ? c.slice(0, ranks) : typeof c === 'number' ? Array(ranks).fill(c) : null;
    if (arr && arr.some((v) => v > 0)) costs[slot] = arr;
  }
  if (Object.keys(costs).length) out[kit.key] = costs;
}
writeFileSync(join(root, 'src/data/generated/costs.json'), JSON.stringify(out) + '\n');
console.log(`${Object.keys(out).length} champions`);
