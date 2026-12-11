import { STAT_KEYS, type StatKey } from '../engine/types';
import type { Evaluation, Want } from './evaluate';

export type MetricId = 'combo' | 'dps' | 'ehp' | 'dpsEhp' | 'comboEhp';

export interface MetricDef {
  id: MetricId;
  label: string;
  short: string;
  want: Want;
  get(e: Evaluation): number;
  digits: number;
  /** Which effect behaviors can influence the metric: sim hooks (damage), defense (eHP), or both. */
  kind: 'damage' | 'ehp' | 'both';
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

/**
 * Stats any modeled effect can read, for every metric. Kits and items read far more than the
 * obvious ones (Malphite's armor, Rammus's MR, mana conversions, move speed for Dead Man's Plate
 * and Energized, AP/AD in shields), so pruning compares all of them except stats nothing reads.
 * A narrower list would make dominance pruning drop builds that can win.
 */
const IRRELEVANT: StatKey[] = ['healthRegen', 'lifeSteal', 'omnivamp', 'tenacity', 'goldPer10'];
const RELEVANT_STATS: StatKey[] = STAT_KEYS.filter((s) => !IRRELEVANT.includes(s));

export const METRICS: Record<MetricId, MetricDef> = {
  combo: {
    id: 'combo',
    label: 'Combo damage',
    short: 'Combo',
    want: { combo: true },
    get: (e) => e.combo?.total ?? 0,
    digits: 0,
    kind: 'damage',
    relevantStats: RELEVANT_STATS,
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
    relevantStats: RELEVANT_STATS,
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
    relevantStats: RELEVANT_STATS,
    exactStats: [],
  },
  // Proportional to the damage you deal before dying, for a fixed enemy damage rate:
  // time to die = eHP / enemy raw DPS, so damage dealt = DPS × eHP / enemy raw DPS.
  // Both factors only grow with more stats, so dominance pruning stays exact.
  dpsEhp: {
    id: 'dpsEhp',
    label: 'DPS × eHP',
    short: 'DPS × eHP',
    want: { dps: true, ehp: true },
    get: (e) => (e.dps?.dps ?? 0) * (e.ehp?.ehp ?? 0),
    digits: 0,
    kind: 'both',
    relevantStats: RELEVANT_STATS,
    exactStats: [],
  },
  // Burst while staying alive: combo damage × effective HP. Inherits the combo's exact
  // (timing) stats, since a faster combo isn't always more damage.
  comboEhp: {
    id: 'comboEhp',
    label: 'Combo × eHP',
    short: 'Combo × eHP',
    want: { combo: true, ehp: true },
    get: (e) => (e.combo?.total ?? 0) * (e.ehp?.ehp ?? 0),
    digits: 0,
    kind: 'both',
    relevantStats: RELEVANT_STATS,
    exactStats: ['abilityHaste', 'basicAbilityHaste', 'ultimateHaste', 'itemHaste', 'attackSpeed'],
  },
};

export const METRIC_LIST = Object.values(METRICS);

/** Metric value, optionally per 1000 gold. */
export function metricValue(e: Evaluation, id: MetricId, perGold: boolean) {
  const v = METRICS[id].get(e);
  return perGold ? (e.cost > 0 ? (v / e.cost) * 1000 : 0) : v;
}

export const ALL_METRICS_WANT: Want = { combo: true, dps: true, ehp: true };
