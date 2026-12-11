import { kits } from '../content/champions';
import { itemCost } from '../content/items';
import type { AbilitySlot } from '../engine/types';
import { items as itemData } from '../data';
import { makeEvaluator, type EvalMode } from './evaluate';
import { metricDef, metricValue, type MetricId } from './metrics';
import { autoRanks } from './ranks';
import type { CalcInput } from './types';

export interface OrderRequest {
  input: CalcInput;
  /** The build to order (up to 6 items). */
  items: number[];
  metric: MetricId;
  mode?: EvalMode;
  /** Buy items through their components (their stats count while held). */
  components?: boolean;
  /**
   * Value each step at the level you'd have when holding it (see `levelAtGold`), with ranks
   * auto-leveled in this order and the enemy at the same level. Off: the input's level throughout.
   */
  byLevel?: boolean;
  maxOrder?: AbilitySlot[];
}

/** Gold earned per minute once income starts (farm, passive gold and some kills), and when it starts. */
const GOLD_PER_MINUTE = 450;
const INCOME_START = 1.5;
/** Typical solo-lane level by game minute (levels 1–18). */
const LEVEL_MINUTES = [0, 1.5, 3, 4, 5.5, 6.5, 8, 9.5, 11, 12.5, 14, 16, 18, 20, 22, 25, 28, 31];

/** Level after spending this much gold on the build (game time from gold, level from time). */
export function levelAtGold(gold: number) {
  const minute = INCOME_START + gold / GOLD_PER_MINUTE;
  let level = 1;
  while (level < 18 && LEVEL_MINUTES[level] <= minute) level++;
  return level;
}

export interface OrderStep {
  /** The item bought: a finished item of the build, or a component of the next one. */
  item: number;
  /** Gold paid for this purchase (a component's price, or the remaining recipe cost). */
  cost: number;
  /** Gold spent once this purchase is made. */
  gold: number;
  /** Level when this purchase is made (level-aware orders only). */
  level?: number;
  /** Metric with everything owned after this purchase. */
  value: number;
  /**
   * Metric before this purchase, at the same level (level-aware orders change level between
   * purchases): for a finished item, before the components bought for it.
   */
  before: number;
  /** A component (not one of the build's items). */
  component?: boolean;
}

export interface OrderResponse {
  /** Metric with no items. */
  base: number;
  /** Best order. */
  steps: OrderStep[];
  /**
   * Average metric while building (each owned set weighted by the gold spent until the next
   * purchase), for the best order and for the build's current order.
   */
  average: number;
  currentAverage: number;
  /** The next-best orders of the build's finished items (best first, the best order excluded). */
  alternatives: { order: number[]; average: number }[];
}

/** Alternative orders kept. */
const ALTERNATIVES = 4;

/** Inventory slots: components held while building count. */
const SLOTS = 6;

const idByName = (() => {
  const map = new Map<string, number>();
  for (const [id, it] of Object.entries(itemData)) if (!map.has(it.name)) map.set(it.name, Number(id));
  return map;
})();

/** An item's recipe tree, flattened: node 0 is the item, each node lists its children. */
interface Tree {
  ids: number[];
  children: number[][];
  parent: number[];
}
function recipeTree(root: number): Tree {
  const t: Tree = { ids: [], children: [], parent: [] };
  const add = (id: number, parent: number): number => {
    const i = t.ids.length;
    t.ids.push(id);
    t.children.push([]);
    t.parent.push(parent);
    for (const name of itemData[String(id)]?.recipe ?? []) {
      const c = idByName.get(name);
      if (c !== undefined) t.children[i].push(add(c, i));
    }
    return i;
  };
  add(root, -1);
  return t;
}

const popcount = (x: number) => {
  let c = 0;
  for (; x; x &= x - 1) c++;
  return c;
};

/**
 * The purchase order that keeps the metric highest while building: maximizes the metric
 * averaged over the gold spent, where what you own counts until the next purchase (an item
 * bought early adds its value for longer). Gold earned at a steady rate makes this the same
 * as averaging over time.
 *
 * Exact over the order of the build's items: the metric of every subset of the build, then a
 * dynamic program over subsets (64 evaluations for 6 items). With `components`, each step from
 * one set of finished items to the next also chooses the best way to buy that item's
 * components (a dynamic program over its recipe tree, with what's held capped at 6 slots; the
 * item can always be bought outright, as the shop does when the parts don't fit).
 */
export function bestBuildOrder(req: OrderRequest): OrderResponse {
  const items = [...new Set(req.items)].slice(0, SLOTS);
  const n = items.length;
  const want = { ...metricDef(req.metric).want, mode: req.mode };
  const costs = items.map(itemCost);
  const total = costs.reduce((a, b) => a + b, 0);

  // One evaluator per level (level-aware orders: ranks auto-leveled, the enemy at the same level).
  const kit = kits[req.input.champion];
  const evaluators = new Map<number, ReturnType<typeof makeEvaluator>>();
  const evaluatorAt = (level: number) => {
    let e = evaluators.get(level);
    if (!e) {
      const input = req.byLevel
        ? { ...req.input, level, ranks: autoRanks(level, req.maxOrder ?? kit.defaultMaxOrder, kit), enemy: { ...req.input.enemy, level } }
        : req.input;
      evaluators.set(level, (e = makeEvaluator(input)));
    }
    return e;
  };
  /** Level while holding a set: halfway through saving the next `cost` after `spent`. */
  const levelFor = (spent: number, cost: number) => (req.byLevel ? levelAtGold(spent + cost / 2) : req.input.level);

  const cache = new Map<string, number>();
  const valueOf = (owned: number[], level = req.input.level) => {
    const key = level + ':' + [...owned].sort((a, b) => a - b).join(',');
    let v = cache.get(key);
    if (v === undefined) cache.set(key, (v = metricValue(evaluatorAt(level)(owned, want), req.metric, false)));
    return v;
  };
  const spentOn = (mask: number) => items.reduce((s, _, i) => (mask & (1 << i) ? s + costs[i] : s), 0);
  const finished = (mask: number) => items.filter((_, i) => mask & (1 << i));

  const trees = req.components ? items.map(recipeTree) : [];
  /**
   * Buying item i with `mask` already finished: the area (metric × gold) along the way and the
   * purchases. Without components, one purchase at the item's price.
   */
  /** A purchase, with the parts of the build item held right after it (the item itself once finished). */
  type Purchase = OrderStep & { held: number[] };
  const stepMemo = new Map<number, { area: number; path: Purchase[] }>();
  const step = (mask: number, i: number) => {
    const key = mask * SLOTS + i;
    let s = stepMemo.get(key);
    if (!s) stepMemo.set(key, (s = stepUncached(mask, i)));
    return s;
  };
  const stepUncached = (mask: number, i: number): { area: number; path: Purchase[] } => {
    const owned = finished(mask);
    const before = spentOn(mask);
    if (!req.components) return { area: valueOf(owned, levelFor(before, costs[i])) * costs[i], path: [{ item: items[i], cost: costs[i], gold: 0, value: 0, before: 0, held: [items[i]] }] };
    const t = trees[i];
    const m = t.ids.length;
    const full = (1 << m) - 1;
    // Held components: bought nodes whose parent isn't bought yet.
    const isHeld = (d: number, k: number) => !!(d & (1 << k)) && (t.parent[k] < 0 || !(d & (1 << t.parent[k])));
    const held = (d: number) => t.ids.filter((_, k) => isHeld(d, k));
    const best = new Map<number, { area: number; prev: number; node: number; cost: number }>([[0, { area: 0, prev: -1, node: -1, cost: 0 }]]);
    // Bought sets in order of size, so every predecessor is final before it's extended.
    const order = [...Array(full + 1).keys()].sort((a, b) => popcount(a) - popcount(b));
    for (const d of order) {
      const cur = best.get(d);
      if (!cur || d === full) continue;
      const holding = [...owned, ...held(d)];
      const heldGold = before + held(d).reduce((s, id) => s + itemCost(id), 0);
      const relax = (next: number, node: number, cost: number) => {
        const area = cur.area + valueOf(holding, levelFor(heldGold, cost)) * cost;
        const prev = best.get(next);
        if (!prev || area > prev.area + 1e-9) best.set(next, { area, prev: d, node, cost });
      };
      for (let k = 0; k < m; k++) {
        if (d & (1 << k) || !t.children[k].every((c) => d & (1 << c))) continue;
        const next = d | (1 << k);
        if (next !== full && owned.length + held(next).length > SLOTS) continue;
        const recipe = itemCost(t.ids[k]) - t.children[k].reduce((s, c) => s + itemCost(t.ids[c]), 0);
        relax(next, k, Math.max(0, recipe));
      }
      // The whole item at once (what's left of its price).
      const spent = t.ids.reduce((s, id, k) => s + (isHeld(d, k) ? itemCost(id) : 0), 0);
      relax(full, 0, Math.max(0, costs[i] - spent));
    }
    const path: Purchase[] = [];
    for (let d = full; d !== 0; ) {
      const b = best.get(d)!;
      path.unshift({ item: t.ids[b.node], cost: b.cost, gold: 0, value: 0, before: 0, component: b.node !== 0, held: held(d) });
      d = b.prev;
    }
    return { area: best.get(full)!.area, path };
  };

  // best[mask]: largest metric × gold area to finish `mask`; prev / via for the path.
  const best = new Array<number>(1 << n).fill(-Infinity);
  const prev = new Array<number>(1 << n).fill(-1);
  const via = new Array<Purchase[]>(1 << n);
  best[0] = 0;
  for (let mask = 0; mask < 1 << n; mask++) {
    if (best[mask] === -Infinity) continue;
    for (let i = 0; i < n; i++) {
      if (mask & (1 << i)) continue;
      const next = mask | (1 << i);
      const s = step(mask, i);
      const area = best[mask] + s.area;
      // Ties: keep the first found, so the result is stable.
      if (area > best[next] + 1e-9) {
        best[next] = area;
        prev[next] = mask;
        via[next] = s.path;
      }
    }
  }

  const groups: Purchase[][] = [];
  for (let mask = (1 << n) - 1; mask; mask = prev[mask]) groups.unshift(via[mask]);
  // Replay the purchases: what's owned is the finished items plus the parts held toward the next
  // one. Buying an item uses up every owned part of its recipe tree, as the shop does (removing
  // only its direct recipe left deeper parts, such as a Long Sword under a Tunneler, owned).
  const steps: OrderStep[] = [];
  let gold = 0;
  const done: number[] = [];
  for (const group of groups) {
    let heldBefore: number[] = [];
    for (const { held, ...p } of group) {
      gold += p.cost;
      const level = req.byLevel ? levelAtGold(gold) : undefined;
      const before = valueOf(p.component ? [...done, ...heldBefore] : done, level);
      steps.push({ ...p, gold, value: valueOf([...done, ...held], level), before, ...(level ? { level } : {}) });
      heldBefore = held;
    }
    done.push(...group[group.length - 1].held);
  }

  // The current slot order, for comparison.
  let currentArea = 0;
  for (let i = 0, mask = 0; i < n; mask |= 1 << i, i++) currentArea += step(mask, i).area;
  const avg = (area: number) => (total > 0 ? area / total : valueOf([]));

  // The K best orders: the same dynamic program keeping the K largest areas per subset.
  const K = ALTERNATIVES + 1;
  const top: { area: number; order: number[] }[][] = Array.from({ length: 1 << n }, () => []);
  top[0].push({ area: 0, order: [] });
  for (let mask = 0; mask < 1 << n; mask++)
    for (const e of top[mask])
      for (let i = 0; i < n; i++) {
        if (mask & (1 << i)) continue;
        const list = top[mask | (1 << i)];
        const area = e.area + step(mask, i).area;
        if (list.length === K && area <= list[K - 1].area) continue;
        let at = list.length;
        while (at > 0 && list[at - 1].area < area) at--;
        list.splice(at, 0, { area, order: [...e.order, items[i]] });
        if (list.length > K) list.pop();
      }
  const bestOrder = steps.filter((s) => !s.component).map((s) => s.item).join(',');
  const alternatives = top[(1 << n) - 1]
    .filter((e) => e.order.join(',') !== bestOrder)
    .slice(0, ALTERNATIVES)
    .map((e) => ({ order: e.order, average: avg(e.area) }));

  return { base: valueOf([]), steps, average: avg(best[(1 << n) - 1]), currentAverage: avg(currentArea), alternatives };
}
