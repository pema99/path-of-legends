import { kits } from '../content/champions';
import { SHARD_ROWS } from '../content/runes';
import { popularItems, runesById } from '../data';
import { autoRanks } from './ranks';
import type { CalcInput, RunePage } from './types';

export const DEFAULT_CHAMPION = 'TahmKench';

/** Riot stat-shard perk ids → our shard ids. */
const SHARD_IDS: Record<number, string> = {
  5008: 'adaptive',
  5005: 'attackSpeed',
  5007: 'abilityHaste',
  5010: 'moveSpeed',
  5001: 'healthScaling',
  5011: 'health',
  5013: 'tenacity',
};

/**
 * The most-played rune page in the champion's most-played role (Lolalytics snapshot, see
 * scripts/sync-popular.mjs), or undefined if the snapshot lacks it or it doesn't map onto
 * the current rune trees.
 */
export function recommendedRunes(champion: string): RunePage | undefined {
  const stats = popularItems.champions[champion];
  if (!stats?.runes) return undefined;
  const role = Object.keys(stats.runes).sort((a, b) => (stats.games[b] ?? 0) - (stats.games[a] ?? 0))[0];
  const page = stats.runes[role];
  const rune = (id: number) => runesById[id];
  if (!page || page.primary.length !== 4 || page.secondary.length !== 2 || ![...page.primary, ...page.secondary].every(rune)) return undefined;
  const [keystone, ...rest] = page.primary;
  const byRow = (ids: number[]) => [...ids].sort((a, b) => rune(a).row - rune(b).row);
  const shards = page.shards.map((id) => SHARD_IDS[id]);
  if (shards.length !== 3 || shards.some((s, row) => !s || !SHARD_ROWS[row].includes(s))) return undefined;
  return {
    primaryTree: rune(keystone).tree,
    keystone,
    primary: byRow(rest),
    secondaryTree: rune(page.secondary[0]).tree,
    secondary: byRow(page.secondary),
    shards,
  };
}

/** Starting state for the app: `defaultInput()` with what players actually run. */
export function initialInput(): CalcInput {
  const input = defaultInput();
  return { ...input, runes: recommendedRunes(input.champion) ?? input.runes };
}

/**
 * Deterministic defaults (fixed rune page), used by tests and the golden check.
 * The app starts from `initialInput()` instead.
 */
export function defaultInput(): CalcInput {
  const kit = kits[DEFAULT_CHAMPION];
  const level = 11;
  return {
    champion: DEFAULT_CHAMPION,
    level,
    ranks: autoRanks(level, kit.defaultMaxOrder, kit),
    items: [3047, 3084, 3068],
    runes: {
      primaryTree: 8400,
      keystone: 8437,
      primary: [8446, 8429, 8451],
      secondaryTree: 8300,
      secondary: [8345, 8347],
      shards: ['adaptive', 'healthScaling', 'healthScaling'],
    },
    enemy: { champion: 'Darius', level, bonusArmor: 0, bonusMr: 0, bonusHealth: 0, startHealthPct: 100 },
    scenario: {
      combo: [...kit.defaultCombo],
      priority: [...kit.defaultPriority],
      ehp: {
        physicalPct: 50,
        magicPct: 50,
        truePct: 0,
        enemyLethality: 0,
        enemyArmorPenPct: 0,
        enemyMagicPenFlat: 0,
        enemyMagicPenPct: 0,
        basicPct: 50,
        critPct: 50,
      },
      allyItems: [],
      allyBuffs: [],
    },
    options: {},
    settings: {},
  };
}
