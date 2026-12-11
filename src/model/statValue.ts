import { getItem } from '../data';
import { statsToBlock } from '../engine/stats';
import type { StatKey } from '../engine/types';
import { makeEvaluator, type EvalMode } from './evaluate';
import { metricDef, metricValue, type MetricId } from './metrics';
import type { CalcInput } from './types';

/**
 * Gold value of one point of a stat, from the shop's basic items (Long Sword: 350 g for
 * 10 AD → 35 g per AD). Items that mix stats pay for the other stat first (Serrated Dirk's
 * lethality = its cost minus 20 AD at the Long Sword rate).
 */
const GOLD_SOURCES: { stat: StatKey; item: number; label: string; digits: number }[] = [
  { stat: 'ad', item: 1036, label: 'Attack Damage', digits: 1 },
  { stat: 'ap', item: 1052, label: 'Ability Power', digits: 0 },
  { stat: 'health', item: 1028, label: 'Health', digits: 0 },
  { stat: 'armor', item: 1029, label: 'Armor', digits: 0 },
  { stat: 'mr', item: 1033, label: 'Magic Resist', digits: 0 },
  { stat: 'abilityHaste', item: 2022, label: 'Ability Haste', digits: 0 },
  { stat: 'attackSpeed', item: 1042, label: 'Attack Speed %', digits: 0 },
  { stat: 'critChance', item: 1018, label: 'Crit Chance %', digits: 0 },
  { stat: 'lethality', item: 3134, label: 'Lethality', digits: 1 },
  { stat: 'magicPenFlat', item: 4630, label: 'Magic Pen', digits: 1 },
  { stat: 'mana', item: 1027, label: 'Mana', digits: 0 },
  { stat: 'moveSpeed', item: 1001, label: 'Move Speed', digits: 0 },
];

let goldPerPoint: Map<StatKey, number> | undefined;
/** Gold per point of each stat (computed once from the item data). */
export function statGoldValues(): Map<StatKey, number> {
  if (goldPerPoint) return goldPerPoint;
  const out = new Map<StatKey, number>();
  // Pure items first, so mixed items can subtract their other stats.
  const sources = [...GOLD_SOURCES].sort((a, b) => Object.keys(getItem(a.item)?.stats ?? {}).length - Object.keys(getItem(b.item)?.stats ?? {}).length);
  for (const s of sources) {
    const item = getItem(s.item);
    if (!item) continue;
    const block = statsToBlock(item.stats);
    let gold = item.cost;
    for (const [k, v] of Object.entries(block) as [StatKey, number][]) if (k !== s.stat && v) gold -= (out.get(k) ?? 0) * v;
    const amount = block[s.stat] ?? 0;
    if (amount > 0 && gold > 0) out.set(s.stat, gold / amount);
  }
  return (goldPerPoint = out);
}

export interface StatValueRequest {
  input: CalcInput;
  metric: MetricId;
  mode?: EvalMode;
  /** Gold spent on each stat (default 1000). */
  gold?: number;
}

export interface StatValueRow {
  stat: StatKey;
  label: string;
  digits: number;
  /** Points of the stat that `gold` buys. */
  amount: number;
  /** Metric gain from adding `amount` to the current build. */
  gain: number;
  /** Gain relative to the build's current value. */
  pct: number;
}

/** What `gold` (default 1000) of each stat adds to the metric for the current build. */
export function statValues(req: StatValueRequest): { base: number; gold: number; rows: StatValueRow[] } {
  const gold = req.gold ?? 1000;
  const evaluator = makeEvaluator(req.input);
  const want = { ...metricDef(req.metric).want, mode: req.mode };
  const value = (extra?: Parameters<typeof evaluator>[2]) => metricValue(evaluator(req.input.items, want, extra), req.metric, false);
  const base = value();
  const prices = statGoldValues();
  const rows: StatValueRow[] = [];
  for (const s of GOLD_SOURCES) {
    const price = prices.get(s.stat);
    if (!price) continue;
    const amount = gold / price;
    // Bought stats count as item stats (Warmog's and Heartsteel read item health).
    const gain = value([{ stat: s.stat, op: 'add', value: amount, kind: 'item' }]) - base;
    rows.push({ stat: s.stat, label: s.label, digits: s.digits, amount, gain, pct: base > 0 ? gain / base : 0 });
  }
  rows.sort((a, b) => b.gain - a.gain);
  return { base, gold, rows };
}
