import type { AbilitySlot } from '../engine/types';
import { countSearchSpace, EXHAUSTIVE_LIMIT, type BuildResult, type OptimizeRequest, type OptimizeResponse, type Shard } from './optimizer';
import { kits } from '../content/champions';
import { autoRanks } from './ranks';
import type { WorkerTask } from './worker';

type Progress = (fraction: number) => void;

interface Job {
  task: WorkerTask;
  onProgress: (done: number, total: number) => void;
  resolve: (r: OptimizeResponse) => void;
}

/** A small pool of optimizer workers with a shared task queue. */
class WorkerPool {
  private workers: { w: Worker; busy: Job | null }[] = [];
  private queue: Job[] = [];
  private nextId = 1;
  readonly size = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));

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
          job.resolve(msg.res);
          this.pump();
        }
      };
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

  run(req: OptimizeRequest, shard: Shard, onProgress: (done: number, total: number) => void) {
    this.ensure();
    return new Promise<OptimizeResponse>((resolve) => {
      this.queue.push({ task: { id: this.nextId++, req, shard }, onProgress, resolve });
      this.pump();
    });
  }

  /** Abort everything in flight. */
  cancel() {
    for (const s of this.workers) s.w.terminate();
    for (const s of this.workers) s.busy?.resolve({ results: [], evaluated: 0, method: 'exhaustive', error: 'Cancelled' });
    for (const j of this.queue) j.resolve({ results: [], evaluated: 0, method: 'exhaustive', error: 'Cancelled' });
    this.workers = [];
    this.queue = [];
  }
}

export const pool = new WorkerPool();

const mergeTop = (lists: BuildResult[][], k: number) =>
  lists
    .flat()
    .sort((a, b) => b.value - a.value)
    .slice(0, k);

/** Run one optimization, sharding exhaustive searches across all workers. */
export async function optimizeParallel(req: OptimizeRequest, onProgress?: Progress): Promise<OptimizeResponse> {
  const exhaustive = countSearchSpace(req).total <= EXHAUSTIVE_LIMIT;
  const shards = exhaustive ? pool.size : 1;
  const done = new Array(shards).fill(0);
  const totals = new Array(shards).fill(1);
  const report = () => onProgress?.(done.reduce((a, b) => a + b, 0) / totals.reduce((a, b) => a + b, 0));
  const parts = await Promise.all(
    Array.from({ length: shards }, (_, index) =>
      pool
        .run(req, { index, count: shards }, (d, t) => {
          done[index] = d;
          totals[index] = t;
          report();
        })
        .then((res) => {
          // A finished shard counts as complete even if its last report was earlier.
          done[index] = totals[index];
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
