import { itemCost } from '../content/items';
import { makeEvaluator, type EvalMode } from './evaluate';
import { METRICS, metricValue, type MetricId } from './metrics';
import type { CalcInput } from './types';

export interface OrderRequest {
  input: CalcInput;
  /** The build to order (up to 6 items). */
  items: number[];
  metric: MetricId;
  mode?: EvalMode;
}

export interface OrderStep {
  item: number;
  cost: number;
  /** Gold spent once this item is finished. */
  gold: number;
  /** Metric with every item up to and including this one. */
  value: number;
}

export interface OrderResponse {
  /** Metric with no items. */
  base: number;
  /** Best order. */
  steps: OrderStep[];
  /**
   * Average metric while building (each completed set weighted by the gold spent until the
   * next item), for the best order and for the build's current order.
   */
  average: number;
  currentAverage: number;
}

/**
 * The purchase order that keeps the metric highest while building: maximizes the metric
 * averaged over the gold spent, where the items owned count until the next one is bought
 * (an item bought early adds its value for longer). Gold earned at a steady rate makes this
 * the same as averaging over time.
 *
 * Exact: the metric of every subset of the build (2^n evaluations, 64 for 6 items), then a
 * dynamic program over subsets.
 */
export function bestBuildOrder(req: OrderRequest): OrderResponse {
  const items = [...new Set(req.items)].slice(0, 8);
  const n = items.length;
  const evaluator = makeEvaluator(req.input);
  const want = { ...METRICS[req.metric].want, mode: req.mode };
  const costs = items.map(itemCost);
  const total = costs.reduce((a, b) => a + b, 0);

  const value = new Array<number>(1 << n);
  for (let mask = 0; mask < 1 << n; mask++) {
    const set = items.filter((_, i) => mask & (1 << i));
    value[mask] = metricValue(evaluator(set, want), req.metric, false);
  }

  // best[mask]: largest metric × gold area to own `mask`; prev[mask]: the item bought last.
  const best = new Array<number>(1 << n).fill(-Infinity);
  const prev = new Array<number>(1 << n).fill(-1);
  best[0] = 0;
  for (let mask = 0; mask < 1 << n; mask++) {
    if (best[mask] === -Infinity) continue;
    for (let i = 0; i < n; i++) {
      if (mask & (1 << i)) continue;
      const next = mask | (1 << i);
      const area = best[mask] + value[mask] * costs[i];
      // Ties: keep the first found (cheaper sets are visited first), so the result is stable.
      if (area > best[next] + 1e-9) {
        best[next] = area;
        prev[next] = i;
      }
    }
  }

  const order: number[] = [];
  for (let mask = (1 << n) - 1; mask; mask &= ~(1 << prev[mask])) order.unshift(prev[mask]);
  const steps: OrderStep[] = [];
  let mask = 0;
  let gold = 0;
  for (const i of order) {
    mask |= 1 << i;
    gold += costs[i];
    steps.push({ item: items[i], cost: costs[i], gold, value: value[mask] });
  }

  // The current order, for comparison.
  let currentArea = 0;
  mask = 0;
  for (let i = 0; i < n; i++) {
    currentArea += value[mask] * costs[i];
    mask |= 1 << i;
  }
  const avg = (area: number) => (total > 0 ? area / total : value[0]);
  return { base: value[0], steps, average: avg(best[(1 << n) - 1]), currentAverage: avg(currentArea) };
}
