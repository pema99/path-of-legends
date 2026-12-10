import type { Evaluation, Want } from './evaluate';

export type MetricId = 'combo' | 'dps' | 'fightDamage' | 'ehp';

export interface MetricDef {
  id: MetricId;
  label: string;
  short: string;
  want: Want;
  get(e: Evaluation): number;
  digits: number;
}

export const METRICS: Record<MetricId, MetricDef> = {
  combo: {
    id: 'combo',
    label: 'Combo damage',
    short: 'Combo',
    want: { combo: true },
    get: (e) => e.combo?.total ?? 0,
    digits: 0,
  },
  dps: {
    id: 'dps',
    label: 'Sustained DPS',
    short: 'DPS',
    want: { sustained: true },
    get: (e) => e.sustained?.dps ?? 0,
    digits: 1,
  },
  fightDamage: {
    id: 'fightDamage',
    label: 'Damage over fight window',
    short: 'Fight dmg',
    want: { sustained: true },
    get: (e) => e.sustained?.total ?? 0,
    digits: 0,
  },
  ehp: {
    id: 'ehp',
    label: 'Effective HP',
    short: 'eHP',
    want: { ehp: true },
    get: (e) => e.ehp?.ehp ?? 0,
    digits: 0,
  },
};

export const METRIC_LIST = Object.values(METRICS);

/** Metric value, optionally per 1000 gold. */
export function metricValue(e: Evaluation, id: MetricId, perGold: boolean) {
  const v = METRICS[id].get(e);
  return perGold ? (e.cost > 0 ? (v / e.cost) * 1000 : 0) : v;
}

export const ALL_METRICS_WANT: Want = { combo: true, sustained: true, ehp: true };
