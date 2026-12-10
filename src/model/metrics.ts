import type { StatKey } from '../engine/types';
import type { Evaluation, Want } from './evaluate';

export type MetricId = 'combo' | 'dps' | 'ehp';

export interface MetricDef {
  id: MetricId;
  label: string;
  short: string;
  want: Want;
  get(e: Evaluation): number;
  digits: number;
  /** Which effect behaviors can influence the metric: sim hooks (damage) or defense (eHP). */
  kind: 'damage' | 'ehp';
  /**
   * Stats the metric depends on, for dominance pruning. Must include every stat that
   * any modeled effect reads when computing this metric.
   */
  relevantStats: StatKey[];
  /**
   * Stats that must be *equal* (not just ≥) for one item to dominate another, because
   * more of them isn't always better. In a combo, faster cooldowns/attacks shorten the
   * combo and give time-based effects (immolate ticks) less time.
   */
  exactStats: StatKey[];
}

const DAMAGE_STATS: StatKey[] = [
  'health',
  'ad',
  'ap',
  'attackSpeed',
  'critChance',
  'critDamage',
  'abilityHaste',
  'basicAbilityHaste',
  'ultimateHaste',
  'itemHaste',
  'lethality',
  'armorPenPct',
  'magicPenFlat',
  'magicPenPct',
  'adaptiveForce',
];

export const METRICS: Record<MetricId, MetricDef> = {
  combo: {
    id: 'combo',
    label: 'Combo damage',
    short: 'Combo',
    want: { combo: true },
    get: (e) => e.combo?.total ?? 0,
    digits: 0,
    kind: 'damage',
    relevantStats: DAMAGE_STATS,
    exactStats: ['abilityHaste', 'basicAbilityHaste', 'ultimateHaste', 'itemHaste', 'attackSpeed'],
  },
  dps: {
    id: 'dps',
    label: 'DPS',
    short: 'DPS',
    want: { dps: true },
    get: (e) => e.dps?.dps ?? 0,
    digits: 1,
    kind: 'damage',
    relevantStats: DAMAGE_STATS,
    exactStats: [],
  },
  ehp: {
    id: 'ehp',
    label: 'Effective HP',
    short: 'eHP',
    want: { ehp: true },
    get: (e) => e.ehp?.ehp ?? 0,
    digits: 0,
    kind: 'ehp',
    relevantStats: ['health', 'armor', 'mr'],
    exactStats: [],
  },
};

export const METRIC_LIST = Object.values(METRICS);

/** Metric value, optionally per 1000 gold. */
export function metricValue(e: Evaluation, id: MetricId, perGold: boolean) {
  const v = METRICS[id].get(e);
  return perGold ? (e.cost > 0 ? (v / e.cost) * 1000 : 0) : v;
}

export const ALL_METRICS_WANT: Want = { combo: true, dps: true, ehp: true };
