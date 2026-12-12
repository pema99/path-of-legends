import { isMeleeAt } from '../content/champions';
import { buyableBy, canBuyBoots, itemCost, itemInfo, pseudoItem } from '../content/items';
import { getItem } from '../data';
import type { StatKey } from '../engine/types';
import { makeEvaluator, type EvalMode } from './evaluate';
import { ALL_METRICS_WANT, baseMetrics, metricDef, metricValue, type MetricId } from './metrics';
import type { CalcInput } from './types';

export interface OptimizeRequest {
  input: CalcInput;
  pool: number[];
  locked: number[];
  slots: number;
  metric: MetricId;
  perGold: boolean;
  topK: number;
  /** Simulate (default) or evaluate damage metrics as isolated-action expressions. */
  mode?: EvalMode;
  /** Dominance pruning (default on). Off is only useful for verification. */
  pruning?: boolean;
  /** Top-N screening of large pools (default on). Off is only useful for verification. */
  screening?: boolean;
  /**
   * Skip the results' context metrics (left empty): parallel searches fill them once, for the
   * merged top builds only, instead of every shard for its own.
   */
  noContext?: boolean;
}

export interface BuildResult {
  items: number[];
  cost: number;
  value: number;
  metrics: Record<string, number>;
}

export interface OptimizeResponse {
  results: BuildResult[];
  evaluated: number;
  method: 'exhaustive' | 'beam';
  /** Candidates removed up front because enough other items dominate them. */
  pruned?: number;
  error?: string;
}

export const EXHAUSTIVE_LIMIT = 250_000;
/**
 * Pools larger than this are screened down to it before searching, which keeps 6-item
 * searches exhaustive (C(30, 5) = 142,506 builds). See screenCandidates().
 */
export const MAX_CANDIDATES = 30;
const BEAM_WIDTH = 120;
/** Jack of All Trades rewards stat *variety*, which breaks stat-vector dominance. */
const JACK_OF_ALL_TRADES = 'rune:8316';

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

/** Small bounded list of the best builds, sorted descending. */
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

// ------------------------------------------------------------ dominance

interface Profile {
  id: number;
  /** Relevant stats the item always provides (wiki stats + constant stat modifiers). */
  vec: number[];
  /** True when nothing about the item affects the metric beyond `vec`. */
  linear: boolean;
  groups: string[];
  cost: number;
}

/**
 * Item A dominates item B for a metric when swapping B → A can never lower it:
 *  - B is "linear": its only effect on the metric is its stat vector,
 *  - A has ≥ every relevant stat (= for the metric's exact stats),
 *  - A fits wherever B fits (A's unique groups ⊆ B's),
 *  - per-gold: A costs no more.
 * A may have extra behavior; modeled behaviors never reduce a metric.
 * Fully-equal linear items are ordered by id so exactly one dominates the other.
 */
function dominates(a: Profile, b: Profile, exact: boolean[], perGold: boolean): boolean {
  if (a.id === b.id || !b.linear) return false;
  if (!a.groups.every((g) => b.groups.includes(g))) return false;
  if (perGold && a.cost > b.cost) return false;
  let allEqual = true;
  for (let i = 0; i < a.vec.length; i++) {
    const d = a.vec[i] - b.vec[i];
    if (exact[i] ? Math.abs(d) > 1e-9 : d < -1e-9) return false;
    if (Math.abs(d) > 1e-9) allEqual = false;
  }
  // Equal linear items would dominate each other and both be dropped: keep the cheaper (then lower id).
  if (allEqual && a.linear && a.groups.length === b.groups.length) return a.cost < b.cost || (a.cost === b.cost && a.id < b.id);
  return true;
}

export interface SearchPlan {
  locked: number[];
  /** Candidates in search order (dominators before the items they dominate). */
  candidates: number[];
  /** For each candidate index, indices of earlier candidates that dominate it. */
  dominators: number[][];
  /** Free slots to fill. */
  k: number;
  /** Upper bound on builds to evaluate. */
  total: number;
  pruned: number;
  /** Candidates dropped by screening (0 when the pool was small enough). */
  screened: number;
  error?: string;
}

/** What the metric scores a build (the search and the screening score alike). */
export function buildScorer(req: Pick<OptimizeRequest, 'input' | 'metric' | 'perGold' | 'mode'>) {
  const evaluator = makeEvaluator(req.input);
  const want = { ...metricDef(req.metric).want, mode: req.mode };
  return (ids: number[]) => metricValue(evaluator(ids, want), req.metric, req.perGold);
}

/** Scores for a list of builds (a worker's share of the screening). */
/** A build's cost and context metrics (every result variable, plus what the ranked metric needs). */
function contextOf(req: Pick<OptimizeRequest, 'input' | 'metric' | 'mode'>, ids: number[], evaluator = makeEvaluator(req.input)) {
  const e = evaluator(ids, { ...ALL_METRICS_WANT, ...metricDef(req.metric).want, mode: req.mode });
  return { cost: e.cost, metrics: baseMetrics(e) };
}

/** Context metrics for builds (a worker job: the merged results of a parallel search). */
export const contextMetrics = (req: Pick<OptimizeRequest, 'input' | 'metric' | 'mode'>, builds: number[][]) => {
  const evaluator = makeEvaluator(req.input);
  return builds.map((ids) => contextOf(req, ids, evaluator).metrics);
};

export const scoreBuilds = (req: Pick<OptimizeRequest, 'input' | 'metric' | 'perGold' | 'mode'>, builds: number[][]) => {
  const score = buildScorer(req);
  return builds.map((ids) => score(ids));
};

/**
 * Planning, as steps that hand out the builds the screening needs scored (all of a step's
 * builds at once, so they can be scored in parallel) and take their scores back, in order.
 */
type PlanSteps = Generator<number[][], SearchPlan, number[]>;

/** Work out the candidate set, apply dominance pruning, and size the search. */
/**
 * @param screen Run the top-N screening (costs ~1000 evaluations). Off for quick UI
 *   estimates, which only need the resulting search size.
 */
export function planSearch(req: Omit<OptimizeRequest, 'topK'>, screen = true): SearchPlan {
  const steps = planSteps(req, screen);
  let score: ((ids: number[]) => number) | undefined;
  for (let step = steps.next(); ; ) {
    if (step.done) return step.value;
    score ??= buildScorer(req);
    step = steps.next(step.value.map((ids) => score!(ids)));
  }
}

/** planSearch with the screening's builds scored elsewhere (spread over workers). */
export async function planSearchWith(req: Omit<OptimizeRequest, 'topK'>, scoreBatch: (builds: number[][]) => Promise<number[]>): Promise<SearchPlan> {
  const steps = planSteps(req, true);
  for (let step = steps.next(); ; ) {
    if (step.done) return step.value;
    step = steps.next(await scoreBatch(step.value));
  }
}

/** The most items of a pool one build can hold together (at most one per unique group). */
function maxFillable(ids: number[]) {
  const taken = new Set<string>();
  let n = 0;
  // Items in fewer groups first: they block less.
  for (const id of [...ids].sort((a, b) => groupsFor(a).length - groupsFor(b).length)) {
    const gs = groupsFor(id);
    if (gs.some((g) => taken.has(g))) continue;
    for (const g of gs) taken.add(g);
    n++;
  }
  return n;
}

function* planSteps(req: Omit<OptimizeRequest, 'topK'>, screen: boolean): PlanSteps {
  // Ignore ids that aren't buildable items (e.g. from older saved settings).
  const locked = [...new Set(req.locked)].filter((id) => itemInfo.has(id));
  const empty = { locked, candidates: [], dominators: [], k: 0, total: 0, pruned: 0, screened: 0 };
  const conflict = groupConflict(locked);
  if (conflict) return { ...empty, error: `Locked items conflict (${conflict}).` };
  let k = req.slots - locked.length;
  if (k < 0) return { ...empty, error: 'More locked items than slots.' };

  const lockedGroups = new Set(locked.flatMap(groupsFor));
  const isMelee = isMeleeAt(req.input.champion, req.input.level);
  let ids = [...new Set(req.pool)].filter(
    (id) => itemInfo.has(id) && !locked.includes(id) && !groupsFor(id).some((g) => lockedGroups.has(g)) && buyableBy(id, isMelee, req.input.champion),
  );
  // A pool too small (or too grouped: one boots, one Lifeline...) to fill every free slot fills
  // as many as it can: the most items any valid build can take from it.
  k = Math.min(k, maxFillable(ids));

  const metric = metricDef(req.metric);
  if (metric.error) return { ...empty, error: `Metric: ${metric.error}` };
  const evaluator = makeEvaluator(req.input);
  // Dominance needs a metric that never drops as stats grow: custom expressions with
  // subtraction or division by a variable turn pruning off.
  const usePruning = req.pruning !== false && metric.monotone && !evaluator.runeIds.includes(JACK_OF_ALL_TRADES);
  const relevant: StatKey[] = metric.relevantStats;
  const exact = relevant.map((s) => metric.exactStats.includes(s));
  const relevantSet = new Set<StatKey>(relevant);

  const profile = (id: number): Profile => {
    const info = itemInfo.get(id);
    // itemModifiers already holds the item's own stats (and its behavior's adds): start empty.
    const block: Partial<Record<StatKey, number>> = {};
    const b = info?.behavior;
    // Hooks and actives both add damage beyond the stat vector, so either makes it non-linear.
    const damageLinear = !b?.hooks && !b?.active;
    let linear =
      metric.kind === 'damage' ? damageLinear : metric.kind === 'ehp' ? !b?.defense : metric.kind === 'stats' ? true : damageLinear && !b?.defense;
    for (const m of evaluator.itemModifiers(id)) {
      if (!relevantSet.has(m.stat)) continue;
      const constantAdd = m.op === 'add' && typeof m.value === 'number' && (m.stage ?? 1) <= 1;
      if (constantAdd) block[m.stat] = (block[m.stat] ?? 0) + (m.value as number);
      else linear = false;
    }
    return { id, vec: relevant.map((s) => block[s] ?? 0), linear, groups: groupsFor(id), cost: getItem(id)?.cost ?? 0 };
  };

  let profiles = ids.map(profile);
  let pruned = 0;
  if (usePruning && k > 0) {
    // Item-level: B is never needed if at least k candidates dominate it, because a build
    // holding B has k-1 other free slots, so one dominator is always missing and can be
    // swapped in. (Dominators that clash with each other share a group with B, so none
    // of them can be in B's build.)
    const keep = profiles.filter(
      (b) => profiles.filter((a) => dominates(a, b, exact, req.perGold)).length < k,
    );
    pruned = profiles.length - keep.length;
    profiles = keep;
  }
  let screened = 0;
  if (req.screening !== false && profiles.length > MAX_CANDIDATES && k > 0) {
    screened = profiles.length - MAX_CANDIDATES;
    if (screen) {
      const keep = yield* screenCandidates(locked, profiles.map((p) => p.id), k);
      profiles = profiles.filter((p) => keep.has(p.id));
    }
  }
  // Order so dominators come first: componentwise ≥ implies a larger (or equal) sum.
  profiles.sort(
    (a, b) =>
      b.vec.reduce((s, v) => s + v, 0) - a.vec.reduce((s, v) => s + v, 0) ||
      Number(a.linear) - Number(b.linear) ||
      a.groups.length - b.groups.length ||
      a.cost - b.cost ||
      a.id - b.id,
  );
  ids = profiles.map((p) => p.id);
  const dominators = profiles.map((b, j) =>
    usePruning ? profiles.slice(0, j).flatMap((a, i) => (dominates(a, b, exact, req.perGold) ? [i] : [])) : [],
  );
  const total = choose(req.screening === false ? ids.length : Math.min(ids.length, MAX_CANDIDATES), k);
  return { locked, candidates: ids, dominators, k, total, pruned, screened };
}

/**
 * Keep the MAX_CANDIDATES most promising items for the metric. Approximate by nature:
 * an item could be screened out that only shines in a combination the scores below miss.
 * To keep synergy items (e.g. Rabadon's multiplying AP from other items), items are
 * scored in a strong reference build, not just alone:
 *  - alone:      locked items + the item;
 *  - in context: a greedy reference build (best item added one at a time), with the item
 *                swapped in for whichever reference item it best replaces.
 * Kept: top 20 in context, then top items alone up to 25, then more in-context up to 30.
 * Cost: about candidates × (2 × free slots + 1) evaluations.
 */
function* screenCandidates(locked: number[], candidates: number[], k: number): Generator<number[][], Set<number>, number[]> {
  const fits = (set: number[], id: number) => {
    const used = new Set(set.flatMap(groupsFor));
    return !set.includes(id) && !groupsFor(id).some((g) => used.has(g));
  };

  const aloneScores = yield candidates.map((id) => [...locked, id]);
  const alone = new Map(candidates.map((id, i) => [id, aloneScores[i]]));
  const ref: number[] = [];
  for (let step = 0; step < k; step++) {
    const options = candidates.filter((id) => fits([...locked, ...ref], id));
    if (!options.length) break;
    const scores = step === 0 ? options.map((id) => alone.get(id)!) : yield options.map((id) => [...locked, ...ref, id]);
    let best = -Infinity;
    let bestId: number | undefined;
    options.forEach((id, i) => {
      if (scores[i] > best) [best, bestId] = [scores[i], id];
    });
    if (bestId === undefined) break;
    ref.push(bestId);
  }
  // The reference build, then each candidate swapped in for each reference item it fits in for.
  const swaps = (id: number) =>
    ref.flatMap((_, j) => {
      const rest = ref.filter((_, x) => x !== j);
      return fits([...locked, ...rest], id) ? [[...locked, ...rest, id]] : [];
    });
  const builds = [[...locked, ...ref], ...candidates.flatMap((id) => (ref.includes(id) ? [] : swaps(id)))];
  const scores = yield builds;
  const full = scores[0];
  let next = 1;
  const inContext = new Map<number, number>();
  for (const id of candidates) {
    if (ref.includes(id)) {
      inContext.set(id, full);
      continue;
    }
    let best = -Infinity;
    for (let n = swaps(id).length; n > 0; n--) best = Math.max(best, scores[next++]);
    inContext.set(id, best);
  }

  const byContext = [...candidates].sort((a, b) => inContext.get(b)! - inContext.get(a)!);
  const byAlone = [...candidates].sort((a, b) => alone.get(b)! - alone.get(a)!);
  const keep = new Set<number>(byContext.slice(0, 20));
  for (const id of byAlone) if (keep.size < 25) keep.add(id);
  for (const id of byContext) if (keep.size < MAX_CANDIDATES) keep.add(id);
  return keep;
}

export function countSearchSpace(req: Omit<OptimizeRequest, 'topK'>): { total: number; pruned: number; screened: number } {
  const expanded = expandPseudo(req);
  if (expanded)
    return expanded.requests.map((r) => countSearchSpace(r)).reduce((a, b) => ({ total: a.total + b.total, pruned: a.pruned + b.pruned, screened: a.screened + b.screened }), { total: 0, pruned: 0, screened: 0 });
  const plan = planSearch(req, false);
  return { total: plan.total, pruned: plan.pruned, screened: plan.screened };
}

/** Split an exhaustive search across workers: shard i scores every count-th combination. */
export interface Shard {
  index: number;
  count: number;
}

/**
 * Locked pseudo-items ("any boots", "any support item") replaced by each real item of their group
 * the pool offers, one request per combination; the group's other items leave the pool. A group
 * already held by a locked real item needs nothing, and so do boots for a champion who can't buy
 * them. `null` when no pseudo-item is locked.
 */
export function expandPseudo<R extends Omit<OptimizeRequest, 'topK'>>(req: R): { requests: R[]; error?: string } | null {
  const pseudos = req.locked.map(pseudoItem).filter((p) => !!p);
  if (!pseudos.length) return null;
  const isMelee = isMeleeAt(req.input.champion, req.input.level);
  let requests: R[] = [{ ...req, locked: req.locked.filter((id) => !pseudoItem(id)) }];
  for (const p of pseudos) {
    const inGroup = (id: number) => groupsFor(id).includes(p.group);
    const next: R[] = [];
    for (const r of requests) {
      if (r.locked.some(inGroup) || (p.group === 'boots' && !canBuyBoots(req.input.champion))) {
        next.push(r);
        continue;
      }
      const taken = new Set(r.locked.flatMap(groupsFor));
      const options = [...new Set(r.pool)].filter(
        (id) => inGroup(id) && itemInfo.has(id) && buyableBy(id, isMelee, req.input.champion) && !groupsFor(id).some((g) => taken.has(g)),
      );
      if (!options.length) return { requests: [], error: `${p.label}: none in the pool.` };
      const pool = r.pool.filter((id) => !inGroup(id));
      for (const id of options) next.push({ ...r, locked: [...r.locked, id], pool });
    }
    requests = next;
  }
  return { requests };
}

/** Merge results of searches over disjoint parts of the build space: best first, top k. */
export function mergeResults(parts: OptimizeResponse[], k: number): OptimizeResponse {
  return {
    results: parts
      .flatMap((p) => p.results)
      .sort((a, b) => b.value - a.value)
      .slice(0, k),
    evaluated: parts.reduce((s, p) => s + p.evaluated, 0),
    method: parts.some((p) => p.method === 'beam') ? 'beam' : (parts[0]?.method ?? 'exhaustive'),
    error: parts.find((p) => p.error)?.error,
  };
}

export function optimize(
  req: OptimizeRequest,
  onProgress?: (done: number, total: number) => void,
  shard: Shard = { index: 0, count: 1 },
  /** The plan, when already made (by optimizeParallel, once for every shard). */
  plan?: SearchPlan,
): OptimizeResponse {
  if (!plan) {
    const expanded = expandPseudo(req);
    if (expanded) {
      if (expanded.error) return { results: [], evaluated: 0, method: 'exhaustive', error: expanded.error };
      const n = expanded.requests.length;
      return mergeResults(
        expanded.requests.map((r, i) => optimize(r, (d, t) => onProgress?.(i * t + d, n * t), shard)),
        req.topK,
      );
    }
  }
  return optimizeOne(req, onProgress, shard, plan ?? planSearch(req));
}

function optimizeOne(req: OptimizeRequest, onProgress: ((done: number, total: number) => void) | undefined, shard: Shard, plan: SearchPlan): OptimizeResponse {
  if (plan.error) return { results: [], evaluated: 0, method: 'exhaustive', error: plan.error };
  const { locked, candidates, dominators, k, total } = plan;

  const want = { ...metricDef(req.metric).want, mode: req.mode };
  const evalItems = makeEvaluator(req.input);
  let evaluated = 0;
  const score = (ids: number[]) => {
    evaluated++;
    return metricValue(evalItems(ids, want), req.metric, req.perGold);
  };

  const top = new TopK(req.topK);
  let method: OptimizeResponse['method'] = 'exhaustive';

  if (total <= EXHAUSTIVE_LIMIT) {
    const chosen: number[] = [];
    const isChosen = new Array(candidates.length).fill(false);
    const usedGroups = new Set<string>();
    // Progress: the share of the combination tree covered so far. Pruned branches count as
    // covered at once (the builds evaluated alone would stop short of 100%). Every shard walks
    // the same tree, so each reports the same fraction.
    const n = candidates.length;
    const treeSize = choose(n, k);
    const progressStep = Math.max(1, treeSize / 100);
    let covered = 0;
    let nextReport = progressStep;
    const cover = (amount: number) => {
      covered += amount;
      if (onProgress && covered >= nextReport) {
        onProgress(covered, treeSize);
        nextReport = covered + progressStep;
      }
    };
    let counter = 0;
    const rec = (start: number) => {
      if (chosen.length === k) {
        if (counter++ % shard.count === shard.index) {
          const ids = [...locked, ...chosen];
          top.push(score(ids), ids);
        }
        cover(1);
        return;
      }
      const remaining = k - chosen.length;
      for (let i = start; i <= n - remaining; i++) {
        // Builds completing this branch: the other remaining − 1 items come after i.
        const branch = choose(n - 1 - i, remaining - 1);
        // Skipped a dominator of this item? Then any completion is matched by the
        // build that uses the dominator instead, which the search also visits.
        if (dominators[i].some((d) => !isChosen[d])) {
          cover(branch);
          continue;
        }
        const id = candidates[i];
        const gs = groupsFor(id);
        if (gs.some((g) => usedGroups.has(g))) {
          cover(branch);
          continue;
        }
        for (const g of gs) usedGroups.add(g);
        chosen.push(id);
        isChosen[i] = true;
        rec(i + 1);
        isChosen[i] = false;
        chosen.pop();
        for (const g of gs) usedGroups.delete(g);
      }
    };
    rec(0);
    onProgress?.(treeSize, treeSize);
  } else {
    // Beam search: grow builds one item at a time, keeping the best partial builds.
    // Not sharded: only shard 0 runs it.
    method = 'beam';
    if (shard.index !== 0) return { results: [], evaluated: 0, method, pruned: plan.pruned };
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

  const results: BuildResult[] = req.noContext
    ? top.items.map(({ value, ids }) => ({ items: ids, cost: ids.reduce((s, id) => s + itemCost(id), 0), value, metrics: {} }))
    : top.items.map(({ value, ids }) => ({ items: ids, value, ...contextOf(req, ids, evalItems) }));
  return { results, evaluated, method, pruned: plan.pruned };
}
