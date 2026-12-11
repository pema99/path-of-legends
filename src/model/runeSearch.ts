import { runeEffect, SHARD_ROWS } from '../content/runes';
import { runeTrees, type RuneData } from '../data';
import { makeEvaluator, type EvalMode } from './evaluate';
import { ALL_METRICS_WANT, METRIC_LIST, METRICS, metricValue, type MetricId } from './metrics';
import type { CalcInput, RunePage } from './types';

/**
 * Which parts of the current rune page the search must keep. Locking a rune also locks its
 * tree (see effectiveLocks).
 */
export interface RuneLocks {
  primaryTree: boolean;
  keystone: boolean;
  /** The three non-keystone primary rows. */
  primary: boolean[];
  secondaryTree: boolean;
  /** The two secondary runes (by position in the page). */
  secondary: boolean[];
  shards: boolean[];
}

export const noRuneLocks = (): RuneLocks => ({
  primaryTree: false,
  keystone: false,
  primary: [false, false, false],
  secondaryTree: false,
  secondary: [false, false],
  shards: [false, false, false],
});

/** A locked rune implies its tree is locked too. */
export function effectiveLocks(l: RuneLocks): RuneLocks {
  return {
    ...l,
    primaryTree: l.primaryTree || l.keystone || l.primary.some(Boolean),
    secondaryTree: l.secondaryTree || l.secondary.some(Boolean),
  };
}

export const anyRuneLock = (l: RuneLocks) =>
  l.primaryTree || l.keystone || l.secondaryTree || [...l.primary, ...l.secondary, ...l.shards].some(Boolean);

/** Runes the simulation can tell apart: anything with stats, hooks or a defensive effect. */
export const runeHasEffect = (id: number) => {
  const e = runeEffect(id);
  return !!(e.modifiers || e.hooks || e.defense);
};

/**
 * Choices for one rune row. Runes without any modeled effect give identical numbers, so the
 * row keeps only one of them (the current pick if it is one).
 */
function rowOptions(row: RuneData[], prefer?: number): number[] {
  const out = row.filter((r) => runeHasEffect(r.id)).map((r) => r.id);
  const inert = row.filter((r) => !runeHasEffect(r.id)).map((r) => r.id);
  if (inert.length) out.push(prefer !== undefined && inert.includes(prefer) ? prefer : inert[0]);
  return out;
}

const product = <T>(lists: T[][]): T[][] => lists.reduce<T[][]>((acc, list) => acc.flatMap((a) => list.map((x) => [...a, x])), [[]]);

type PrimaryPart = Pick<RunePage, 'primaryTree' | 'keystone' | 'primary'>;
type SecondaryPart = Pick<RunePage, 'secondaryTree' | 'secondary'>;

function primaryParts(page: RunePage, locks: RuneLocks, treeId: number): PrimaryPart[] {
  const tree = runeTrees.find((t) => t.id === treeId);
  if (!tree) return [];
  const same = treeId === page.primaryTree;
  const keystones = locks.keystone && same ? [page.keystone] : rowOptions(tree.slots[0], same ? page.keystone : undefined);
  const rows = [0, 1, 2].map((i) =>
    locks.primary[i] && same ? [page.primary[i]] : rowOptions(tree.slots[i + 1], same ? page.primary[i] : undefined),
  );
  return product([keystones, ...rows]).map(([keystone, ...primary]) => ({ primaryTree: treeId, keystone, primary }));
}

function secondaryParts(page: RunePage, locks: RuneLocks, primaryTree: number): SecondaryPart[] {
  const trees = locks.secondaryTree ? [page.secondaryTree] : runeTrees.map((t) => t.id);
  const out: SecondaryPart[] = [];
  for (const treeId of trees) {
    if (treeId === primaryTree) continue;
    const tree = runeTrees.find((t) => t.id === treeId)!;
    const same = treeId === page.secondaryTree;
    const rowOf = (id: number) => tree.slots.findIndex((row) => row.some((r) => r.id === id));
    const fixed = same ? page.secondary.filter((_, j) => locks.secondary[j]) : [];
    const options = (row: number) => {
      const current = page.secondary.find((id) => rowOf(id) === row);
      return rowOptions(tree.slots[row], same ? current : undefined);
    };
    for (const [a, b] of [
      [1, 2],
      [1, 3],
      [2, 3],
    ]) {
      // Locked runes must be in the pair: keep only row pairs that contain their rows.
      const lockedRows = fixed.map(rowOf);
      if (!lockedRows.every((r) => r === a || r === b)) continue;
      const pick = (row: number) => {
        const locked = fixed.find((id) => rowOf(id) === row);
        return locked !== undefined ? [locked] : options(row);
      };
      for (const x of pick(a)) for (const y of pick(b)) out.push({ secondaryTree: treeId, secondary: [x, y] });
    }
  }
  return out;
}

function shardOptions(page: RunePage, locks: RuneLocks): string[][] {
  return product(SHARD_ROWS.map((row, i) => (locks.shards[i] ? [page.shards[i]] : row)));
}

/** Primary trees the search can use. */
export function runeSearchTrees(page: RunePage, locks: RuneLocks): number[] {
  const l = effectiveLocks(locks);
  return l.primaryTree ? [page.primaryTree] : runeTrees.map((t) => t.id).filter((id) => !(l.secondaryTree && id === page.secondaryTree));
}

export interface RuneSearchRequest {
  input: CalcInput;
  items: number[];
  metric: MetricId;
  perGold: boolean;
  mode?: EvalMode;
  locks: RuneLocks;
  /** Search this primary tree only (one worker per tree). */
  primaryTree: number;
  topK: number;
}

export interface RuneResult {
  page: RunePage;
  value: number;
  metrics: Record<MetricId, number>;
}

export interface RuneSearchResponse {
  results: RuneResult[];
  evaluated: number;
  error?: string;
}

/** How many shard combinations to try around the best pages. */
const SHARD_REFINE = 30;

/**
 * Best rune pages for a fixed build, within one primary tree.
 *  1. Every keystone × primary rows × secondary tree and pair, with the current stat shards
 *     (runes without a modeled effect are interchangeable, so each row keeps one of them).
 *  2. Every shard combination for the best pages.
 *  3. If the shards changed, step 1 again with the new shards, then step 2 again.
 */
export function searchRunes(req: RuneSearchRequest, onProgress?: (done: number, total: number) => void): RuneSearchResponse {
  const locks = effectiveLocks(req.locks);
  const page0 = req.input.runes;
  if (locks.secondaryTree && page0.secondaryTree === req.primaryTree) return { results: [], evaluated: 0 };
  const prim = primaryParts(page0, locks, req.primaryTree);
  const sec = secondaryParts(page0, locks, req.primaryTree);
  const shards = shardOptions(page0, locks);
  const want = { ...METRICS[req.metric].want, mode: req.mode };

  const cache = new Map<string, number>();
  let done = 0;
  const score = (page: RunePage) => {
    const key = JSON.stringify(page);
    let v = cache.get(key);
    if (v === undefined) {
      const evaluator = makeEvaluator({ ...req.input, runes: page });
      v = metricValue(evaluator(req.items, want), req.metric, req.perGold);
      cache.set(key, v);
      done++;
      if (onProgress && done % 200 === 0) onProgress(done, total);
    }
    return v;
  };
  const joint = prim.length * sec.length;
  const total = 2 * (joint + SHARD_REFINE * shards.length);

  const runJoint = (sh: string[]) => {
    const pages: { page: RunePage; value: number }[] = [];
    for (const p of prim) for (const s of sec) {
      const page = { ...p, ...s, shards: sh };
      pages.push({ page, value: score(page) });
    }
    return pages.sort((a, b) => b.value - a.value);
  };
  const refineShards = (pages: { page: RunePage }[]) => {
    for (const { page } of pages.slice(0, SHARD_REFINE)) for (const sh of shards) score({ ...page, shards: sh });
  };
  const ranked = () =>
    [...cache.entries()]
      .map(([key, value]) => ({ page: JSON.parse(key) as RunePage, value }))
      .sort((a, b) => b.value - a.value);

  let shardsNow = page0.shards;
  for (let round = 0; round < 2; round++) {
    refineShards(runJoint(shardsNow));
    const best = ranked()[0];
    if (!best || JSON.stringify(best.page.shards) === JSON.stringify(shardsNow)) break;
    shardsNow = best.page.shards;
  }
  onProgress?.(total, total);

  // Context metrics for the pages shown.
  const results = ranked()
    .slice(0, req.topK)
    .map(({ page, value }) => {
      const e = makeEvaluator({ ...req.input, runes: page })(req.items, { ...ALL_METRICS_WANT, mode: req.mode });
      return { page, value, metrics: Object.fromEntries(METRIC_LIST.map((m) => [m.id, m.get(e)])) as Record<MetricId, number> };
    });
  return { results, evaluated: done };
}

export const samePage = (a: RunePage, b: RunePage) =>
  a.primaryTree === b.primaryTree &&
  a.keystone === b.keystone &&
  a.secondaryTree === b.secondaryTree &&
  a.primary.join() === b.primary.join() &&
  [...a.secondary].sort().join() === [...b.secondary].sort().join() &&
  a.shards.join() === b.shards.join();
