import type { AbilitySlot } from '../engine/types';
import {
  countSearchSpace,
  EXHAUSTIVE_LIMIT,
  expandPseudo,
  mergeResults,
  planSearchWith,
  type BuildResult,
  type OptimizeRequest,
  type OptimizeResponse,
  type SearchPlan,
  type Shard,
} from './optimizer';
import { kits } from '../content/champions';
import { autoRanks } from './ranks';
import { runeSearchTrees, samePage, type RuneLocks, type RuneResult, type RuneSearchResponse } from './runeSearch';
import type { RunePage } from './types';
import type { WorkerJob, WorkerTask } from './worker';

type Progress = (fraction: number) => void;

interface Job {
  task: WorkerTask;
  onProgress: (done: number, total: number) => void;
  resolve: (r: unknown) => void;
  /** Already re-run once after its worker failed. */
  retried?: boolean;
}

const CANCELLED = { results: [], evaluated: 0, method: 'exhaustive', error: 'Cancelled' } as const;

/** A small pool of workers with a shared task queue. */
class WorkerPool {
  private workers: { w: Worker; busy: Job | null }[] = [];
  private queue: Job[] = [];
  private nextId = 1;
  /** Workers lost to errors; past a few, stop replacing them (the script itself is broken). */
  private failures = 0;
  constructor(readonly size: number) {}

  private ensure() {
    while (this.workers.length < this.size) {
      const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      const slot = { w, busy: null as Job | null };
      w.onmessage = (ev) => {
        const msg = ev.data;
        const job = slot.busy;
        if (!job || msg.id !== job.task.id) return;
        if (msg.type === 'progress') job.onProgress(msg.done, msg.total);
        else {
          slot.busy = null;
          // A job came back: the script loads, so earlier failures were transient.
          this.failures = 0;
          job.resolve(msg.res);
          this.pump();
        }
      };
      // A worker that fails to load or crashes would otherwise leave its job waiting forever:
      // replace it and re-run the job once.
      const fail = (reason: string) => {
        console.warn(`[workerPool] worker failed: ${reason}`);
        w.terminate();
        this.workers = this.workers.filter((s) => s !== slot);
        const job = slot.busy;
        slot.busy = null;
        if (job && !job.retried && this.failures < 5) {
          job.retried = true;
          this.queue.unshift(job);
        } else job?.resolve({ ...CANCELLED, error: `Worker failed: ${reason}` });
        if (++this.failures <= 5) this.ensure();
        this.pump();
      };
      w.onerror = (e) => {
        e.preventDefault();
        fail(e.message || 'could not start');
      };
      w.onmessageerror = () => fail('unreadable message');
      this.workers.push(slot);
    }
  }

  private pump() {
    for (const slot of this.workers) {
      if (slot.busy || !this.queue.length) continue;
      const job = this.queue.shift()!;
      slot.busy = job;
      slot.w.postMessage(job.task);
    }
  }

  /** Run a job; a cancelled job resolves with `error: 'Cancelled'`. */
  runJob<R>(job: WorkerJob, onProgress: (done: number, total: number) => void = () => {}) {
    this.ensure();
    return new Promise<R & { error?: string }>((resolve) => {
      this.queue.push({ task: { ...job, id: this.nextId++ }, onProgress, resolve: resolve as (r: unknown) => void });
      this.pump();
    });
  }

  run(req: OptimizeRequest, shard: Shard, onProgress: (done: number, total: number) => void, plan?: SearchPlan) {
    return this.runJob<OptimizeResponse>({ kind: 'optimize', req, shard, plan }, onProgress);
  }

  /** Score builds for a metric, spread over the workers (scores in the builds' order). */
  async score(req: OptimizeRequest, builds: number[][]): Promise<number[]> {
    const n = Math.min(this.size, builds.length);
    // Interleaved shares: neighboring builds (similar items, similar cost) go to different workers.
    const parts = await Promise.all(
      Array.from({ length: n }, (_, i) => this.runJob<number[] | object>({ kind: 'score', req, builds: builds.filter((_, j) => j % n === i) })),
    );
    const scores: number[][] = [];
    for (const p of parts) {
      if (!Array.isArray(p)) throw new Error(p.error ?? 'Scoring failed');
      scores.push(p);
    }
    return builds.map((_, j) => scores[j % n][Math.floor(j / n)]);
  }

  /** Context metrics of builds, spread over the workers (in the builds' order). */
  async context(req: OptimizeRequest, builds: number[][]): Promise<Record<string, number>[]> {
    const n = Math.min(this.size, builds.length);
    const parts = await Promise.all(
      Array.from({ length: n }, (_, i) => this.runJob<Record<string, number>[] | object>({ kind: 'context', req, builds: builds.filter((_, j) => j % n === i) })),
    );
    const out: Record<string, number>[][] = [];
    for (const p of parts) {
      if (!Array.isArray(p)) throw new Error((p as { error?: string }).error ?? 'Context failed');
      out.push(p);
    }
    return builds.map((_, j) => out[j % n][Math.floor(j / n)]);
  }

  /**
   * Abort everything in flight: busy workers are terminated (replaced on the next job), idle ones
   * kept, so rapid re-runs don't start a burst of new workers.
   */
  cancel() {
    for (const s of this.workers) {
      if (!s.busy) continue;
      // Detached first: a worker killed while still loading mustn't count as a failure.
      s.w.onmessage = s.w.onerror = s.w.onmessageerror = null;
      s.w.terminate();
      s.busy.resolve(CANCELLED);
    }
    this.workers = this.workers.filter((s) => !s.busy);
    for (const j of this.queue) j.resolve(CANCELLED);
    this.queue = [];
  }
}

export const pool = new WorkerPool(Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1)));
/** Quick jobs for the Simulate view (build order, stat values), never queued behind a long search. */
export const quickPool = new WorkerPool(1);

const mergeTop = (lists: BuildResult[][], k: number) =>
  lists
    .flat()
    .sort((a, b) => b.value - a.value)
    .slice(0, k);

/**
 * Run one optimization: plan it once (the screening's evaluations spread over the workers),
 * then shard exhaustive searches across all workers.
 */
export async function optimizeParallel(req: OptimizeRequest, onProgress?: Progress): Promise<OptimizeResponse> {
  // Shards skip the results' context metrics; they're filled once, for the merged top builds.
  const res = await searchParallel({ ...req, noContext: true }, onProgress);
  if (req.noContext || !res.results.length || res.error === 'Cancelled') return res;
  try {
    const metrics = await pool.context(req, res.results.map((r) => r.items));
    return { ...res, results: res.results.map((r, i) => ({ ...r, metrics: metrics[i] })) };
  } catch (err) {
    return { ...res, error: err instanceof Error ? err.message : String(err) };
  }
}

async function searchParallel(req: OptimizeRequest, onProgress?: Progress): Promise<OptimizeResponse> {
  // "Any boots" / "any support item": one search per real choice, one after another.
  const expanded = expandPseudo(req);
  if (expanded) {
    if (expanded.error) return { results: [], evaluated: 0, method: 'exhaustive', error: expanded.error };
    const n = expanded.requests.length;
    const parts: OptimizeResponse[] = [];
    for (const [i, r] of expanded.requests.entries()) parts.push(await searchParallel(r, (p) => onProgress?.((i + p) / n)));
    return mergeResults(parts, req.topK);
  }
  let plan: SearchPlan;
  try {
    plan = await planSearchWith(req, (builds) => pool.score(req, builds));
  } catch (err) {
    return { results: [], evaluated: 0, method: 'exhaustive', error: err instanceof Error ? err.message : String(err) };
  }
  if (plan.error) return { results: [], evaluated: 0, method: 'exhaustive', error: plan.error };
  const exhaustive = plan.total <= EXHAUSTIVE_LIMIT;
  const shards = exhaustive ? pool.size : 1;
  // Each shard's own fraction, averaged: a shard's total is unknown until it first reports, so
  // summing raw counts would make the bar jump back when a big total arrives.
  const done = new Array(shards).fill(0);
  const report = () => onProgress?.(done.reduce((a, b) => a + b, 0) / shards);
  const parts = await Promise.all(
    Array.from({ length: shards }, (_, index) =>
      pool
        .run(
          req,
          { index, count: shards },
          (d, t) => {
            done[index] = t > 0 ? Math.min(1, d / t) : 0;
            report();
          },
          plan,
        )
        .then((res) => {
          // A finished shard counts as complete even if its last report was earlier.
          done[index] = 1;
          report();
          return res;
        }),
    ),
  );
  const error = parts.find((p) => p.error)?.error;
  return {
    results: mergeTop(
      parts.map((p) => p.results),
      req.topK,
    ),
    evaluated: parts.reduce((s, p) => s + p.evaluated, 0),
    method: parts[0]?.method ?? 'exhaustive',
    error,
  };
}

export interface LevelResult {
  level: number;
  ranks: Record<AbilitySlot, number>;
  response: OptimizeResponse;
}

/**
 * Best builds per champion level. Ability ranks follow the max order;
 * the enemy level optionally follows ours.
 */
export async function levelSweep(
  req: OptimizeRequest,
  levels: number[],
  opts: { maxOrder: AbilitySlot[]; enemyFollows: boolean },
  onProgress?: Progress,
): Promise<LevelResult[]> {
  const progress = new Map<number, number>();
  const report = () => onProgress?.([...progress.values()].reduce((a, b) => a + b, 0) / levels.length);
  return Promise.all(
    levels.map(async (level) => {
      const ranks = autoRanks(level, opts.maxOrder, kits[req.input.champion]);
      const input = {
        ...req.input,
        level,
        ranks,
        enemy: { ...req.input.enemy, level: opts.enemyFollows ? level : req.input.enemy.level },
      };
      const response = await pool.run({ ...req, input }, { index: 0, count: 1 }, (d, t) => {
        progress.set(level, d / t);
        report();
      });
      progress.set(level, 1);
      report();
      return { level, ranks, response };
    }),
  );
}

export interface CountResult {
  count: number;
  response: OptimizeResponse;
}

/**
 * Best build at each item count (independent searches: the best 3-item build need not
 * contain the best 2-item build). Counts below the number of locked items are skipped.
 */
export async function itemCountSweep(req: OptimizeRequest, onProgress?: Progress): Promise<CountResult[]> {
  const from = Math.max(1, new Set(req.locked).size);
  const counts = Array.from({ length: Math.max(0, req.slots - from + 1) }, (_, i) => from + i);
  const progress = new Map<number, number>();
  // Weight progress by search size so bigger counts dominate the bar.
  const weights = new Map(counts.map((c) => [c, Math.max(1, countSearchSpace({ ...req, slots: c }).total)]));
  const totalWeight = [...weights.values()].reduce((a, b) => a + b, 0) || 1;
  const report = () =>
    onProgress?.([...progress].reduce((s, [c, p]) => s + p * weights.get(c)!, 0) / totalWeight);
  return Promise.all(
    counts.map(async (count) => {
      const response = await pool.run({ ...req, slots: count }, { index: 0, count: 1 }, (d, t) => {
        progress.set(count, d / t);
        report();
      });
      progress.set(count, 1);
      report();
      return { count, response };
    }),
  );
}

/**
 * Best rune pages for a fixed build: one job per primary tree the locks allow, run in
 * parallel, merged.
 */
export async function runeSearchParallel(
  req: { input: OptimizeRequest['input']; items: number[]; metric: OptimizeRequest['metric']; perGold: boolean; mode?: OptimizeRequest['mode']; locks: RuneLocks; topK: number },
  onProgress?: Progress,
): Promise<RuneSearchResponse> {
  const trees = runeSearchTrees(req.input.runes, req.locks);
  if (!trees.length) return { results: [], evaluated: 0, error: 'The locked runes leave no valid page.' };
  const done = new Array(trees.length).fill(0);
  const totals = new Array(trees.length).fill(1);
  const report = () => onProgress?.(done.reduce((a, b) => a + b, 0) / totals.reduce((a, b) => a + b, 0));
  const parts = await Promise.all(
    trees.map((primaryTree, i) =>
      pool
        .runJob<RuneSearchResponse>({ kind: 'runes', req: { ...req, primaryTree } }, (d, t) => {
          done[i] = d / t;
          totals[i] = 1;
          report();
        })
        .then((res) => {
          done[i] = totals[i] = 1;
          report();
          return res;
        }),
    ),
  );
  const error = parts.find((p) => p.error)?.error;
  const results: RuneResult[] = parts
    .flatMap((p) => p.results)
    .sort((a, b) => b.value - a.value)
    .slice(0, req.topK);
  if (!results.length && !error) return { results, evaluated: 0, error: 'The locked runes leave no valid page.' };
  return { results, evaluated: parts.reduce((s, p) => s + p.evaluated, 0), error };
}

export interface ItemsAndRunesResponse extends OptimizeResponse {
  /** The rune page every build in `results` was ranked with. */
  page: RunePage;
  /** Alternating rounds run (items, then runes for the best build...). */
  rounds: number;
}

const sameItems = (a: number[], b: number[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * Items and runes together, by alternating: best builds for the current page, best page for
 * the top build, best builds for that page... until neither changes (at most 3 item searches).
 * The result lists builds ranked with the final page.
 */
export async function optimizeItemsAndRunes(req: OptimizeRequest, locks: RuneLocks, onProgress?: Progress): Promise<ItemsAndRunesResponse> {
  const MAX_ROUNDS = 3;
  // Progress: each round is one item search (most of the work) and one rune search.
  const step = (round: number, phase: number) => (p: number) => onProgress?.(Math.min(1, (round + phase * 0.8 + p * (phase ? 0.2 : 0.8)) / MAX_ROUNDS));
  let page = req.input.runes;
  let lastBest: number[] | undefined;
  let items: OptimizeResponse | undefined;
  let rounds = 0;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    rounds = round + 1;
    items = await optimizeParallel({ ...req, input: { ...req.input, runes: page } }, step(round, 0));
    const best = items.results[0];
    if (items.error || !best) break;
    // Same top build as last round: the page was already optimized for it.
    if (lastBest && sameItems(best.items, lastBest)) break;
    lastBest = best.items;
    const runes = await runeSearchParallel(
      { input: { ...req.input, runes: page }, items: best.items, metric: req.metric, perGold: req.perGold, mode: req.mode, locks, topK: 1 },
      step(round, 1),
    );
    if (runes.error) return { ...items, page, rounds, error: runes.error };
    const next = runes.results[0]?.page;
    if (!next || samePage(next, page)) break;
    page = next;
    if (round === MAX_ROUNDS - 1) items = await optimizeParallel({ ...req, input: { ...req.input, runes: page } }, () => {});
  }
  onProgress?.(1);
  return { ...items!, page, rounds };
}
