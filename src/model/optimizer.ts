import { itemInfo } from '../content/items';
import { evaluate } from './evaluate';
import { ALL_METRICS_WANT, METRIC_LIST, METRICS, metricValue, type MetricId } from './metrics';
import type { CalcInput } from './types';

export interface OptimizeRequest {
  input: CalcInput;
  pool: number[];
  locked: number[];
  slots: number;
  metric: MetricId;
  perGold: boolean;
  topK: number;
}

export interface BuildResult {
  items: number[];
  cost: number;
  value: number;
  metrics: Record<MetricId, number>;
}

export interface OptimizeResponse {
  results: BuildResult[];
  evaluated: number;
  method: 'exhaustive' | 'beam';
  error?: string;
}

export const EXHAUSTIVE_LIMIT = 250_000;
const BEAM_WIDTH = 120;

function choose(n: number, k: number) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
}

const groupsFor = (id: number) => itemInfo.get(id)?.groups ?? [];

/** Group conflicts within a set of items (returns the first conflicting group or null). */
export function groupConflict(ids: number[]): string | null {
  const used = new Set<string>();
  for (const id of ids)
    for (const g of groupsFor(id)) {
      if (used.has(g)) return g;
      used.add(g);
    }
  return null;
}

/** Small bounded min-heap keyed by value. */
class TopK {
  items: { value: number; ids: number[] }[] = [];
  constructor(private k: number) {}
  get min() {
    return this.items.length < this.k ? -Infinity : this.items[this.items.length - 1].value;
  }
  push(value: number, ids: number[]) {
    if (value <= this.min) return;
    let i = this.items.length;
    while (i > 0 && this.items[i - 1].value < value) i--;
    this.items.splice(i, 0, { value, ids });
    if (this.items.length > this.k) this.items.pop();
  }
}

/** Pool items that can still join the locked items (not locked, no group clash with a locked item). */
function candidatesFor(pool: number[], locked: number[]) {
  const lockedGroups = new Set(locked.flatMap(groupsFor));
  return [...new Set(pool)].filter((id) => !locked.includes(id) && !groupsFor(id).some((g) => lockedGroups.has(g)));
}

/** Upper bound on builds to evaluate (ignores group clashes among candidates). */
export function countSearchSpace(req: Pick<OptimizeRequest, 'pool' | 'locked' | 'slots'>) {
  const locked = [...new Set(req.locked)];
  return choose(candidatesFor(req.pool, locked).length, Math.max(0, req.slots - locked.length));
}

/** Split an exhaustive search across workers: shard i scores every count-th combination. */
export interface Shard {
  index: number;
  count: number;
}

export function optimize(
  req: OptimizeRequest,
  onProgress?: (done: number, total: number) => void,
  shard: Shard = { index: 0, count: 1 },
): OptimizeResponse {
  const locked = [...new Set(req.locked)];
  const conflict = groupConflict(locked);
  if (conflict) return { results: [], evaluated: 0, method: 'exhaustive', error: `Locked items conflict (${conflict}).` };
  const k = req.slots - locked.length;
  if (k < 0) return { results: [], evaluated: 0, method: 'exhaustive', error: 'More locked items than slots.' };

  const candidates = candidatesFor(req.pool, locked);
  const want = METRICS[req.metric].want;
  let evaluated = 0;
  const score = (ids: number[]) => {
    evaluated++;
    return metricValue(evaluate({ ...req.input, items: ids }, want), req.metric, req.perGold);
  };

  const top = new TopK(req.topK);
  const total = choose(candidates.length, k);
  let method: OptimizeResponse['method'] = 'exhaustive';

  if (total <= EXHAUSTIVE_LIMIT) {
    const chosen: number[] = [];
    const usedGroups = new Map<string, number>();
    const progressEvery = Math.max(1, Math.floor(total / shard.count / 100));
    let counter = 0;
    const rec = (start: number) => {
      if (chosen.length === k) {
        if (counter++ % shard.count !== shard.index) return;
        const ids = [...locked, ...chosen];
        top.push(score(ids), ids);
        if (onProgress && evaluated % progressEvery === 0) onProgress(evaluated, Math.ceil(total / shard.count));
        return;
      }
      const remaining = k - chosen.length;
      for (let i = start; i <= candidates.length - remaining; i++) {
        const id = candidates[i];
        const gs = groupsFor(id);
        if (gs.some((g) => usedGroups.get(g))) continue;
        for (const g of gs) usedGroups.set(g, 1);
        chosen.push(id);
        rec(i + 1);
        chosen.pop();
        for (const g of gs) usedGroups.delete(g);
      }
    };
    rec(0);
  } else {
    // Beam search: grow builds one item at a time, keeping the best partial builds.
    method = 'beam';
    let beam: number[][] = [[]];
    for (let step = 0; step < k; step++) {
      const seen = new Set<string>();
      const next = new TopK(step === k - 1 ? Math.max(req.topK, BEAM_WIDTH) : BEAM_WIDTH);
      for (const partial of beam) {
        const used = new Set(partial.flatMap(groupsFor));
        for (const id of candidates) {
          if (partial.includes(id) || groupsFor(id).some((g) => used.has(g))) continue;
          const ids = [...partial, id].sort((a, b) => a - b);
          const key = ids.join(',');
          if (seen.has(key)) continue;
          seen.add(key);
          next.push(score([...locked, ...ids]), ids);
        }
      }
      beam = next.items.map((b) => b.ids);
      onProgress?.(step + 1, k);
    }
    for (const ids of beam) top.push(score([...locked, ...ids]), [...locked, ...ids]);
  }

  const results: BuildResult[] = top.items.map(({ value, ids }) => {
    const e = evaluate({ ...req.input, items: ids }, ALL_METRICS_WANT);
    const metrics = Object.fromEntries(METRIC_LIST.map((m) => [m.id, m.get(e)])) as Record<MetricId, number>;
    return { items: ids, cost: e.cost, value, metrics };
  });
  return { results, evaluated, method };
}
