/**
 * "Expression" evaluation: damage metrics as closed-form sums of each action in
 * isolation, instead of simulating the rotation.
 *
 *   DPS   = Σ abilities (damage of one isolated cast / effective cooldown)
 *         + damage per auto attack × attacks per second   (if AA is in the rotation)
 *         + Σ periodic items (damage per tick / interval)
 *   Combo = Σ actions (damage of that action in isolation)
 *
 * "Isolated" means: the champion is mid-combat (in-combat ramps such as Liandry's are
 * maxed), cast conditions are ignored (Devour without stacks), and effects that one
 * action triggers on another (passive stacks, spellblade after a cast, lockouts that
 * cost auto attacks) are not modeled. Each action's own triggered effects (Liandry's
 * burn from Q, on-hit items on autos) are included.
 *
 * Per-action damage still comes from the simulator, so every item/rune behavior is
 * respected without a second hand-written formula per effect.
 */
import { Simulator, type BreakdownRow, type SimConfig, type SimResult } from '../engine/sim';
import { isItemAction, type AbilitySlot, type ActionId, type ItemActionId } from '../engine/types';

/** Mid-combat start time: well past every in-combat ramp. */
const MID_COMBAT = 30;
/** Autos are averaged over this long, so procs with internal cooldowns count at their real rate. */
const AUTO_WINDOW = 30;

interface Term {
  /** Damage per occurrence, by breakdown source. */
  rows: BreakdownRow[];
  total: number;
}

function isolated(cfg: SimConfig, actions: ActionId[]): { result: SimResult; sim: Simulator } {
  const sim = new Simulator({ ...cfg, startTime: MID_COMBAT, ignoreCastConditions: true, noPeriodic: true });
  return { result: sim.runCombo(actions, { dotTail: true }), sim };
}

/** Isolated cast of one ability or item active: damage and effective cooldown (after haste and refunds). */
function abilityTerm(cfg: SimConfig, action: AbilitySlot | ItemActionId) {
  const { result, sim } = isolated(cfg, [action]);
  return { rows: result.breakdown, total: result.total, cooldown: sim.effectiveCooldown(action) };
}

/** Can this action be used at all with this build (learned ability / item in the build)? */
const usable = (cfg: SimConfig, a: AbilitySlot | ItemActionId) =>
  isItemAction(a) ? cfg.effects.some((e) => e.id === a && e.active) : cfg.ranks[a] > 0;

/** The rotation plus, if the global setting says so, every item active (used on cooldown). */
function withAutoActives(cfg: SimConfig, priority: ActionId[]): ActionId[] {
  if (cfg.setting('itemActives') !== 'auto') return priority;
  const actives = cfg.effects.filter((e) => e.active && !priority.includes(e.id as ItemActionId)).map((e) => e.id as ItemActionId);
  return [...actives, ...priority];
}

/** Average damage of one auto attack, and attacks per second. */
function autoTerm(cfg: SimConfig) {
  const probe = new Simulator({ ...cfg, startTime: MID_COMBAT, noPeriodic: true });
  const n = Math.max(2, Math.round(AUTO_WINDOW * probe.attacksPerSecond()));
  const { result } = isolated(cfg, new Array<ActionId>(n).fill('AA'));
  // Measure the attack rate from the run itself, so attack-speed buffs the autos trigger
  // (Guinsoo's, Yun Tal's Flurry, Bandlepipes) are included.
  const starts = result.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
  const aps = starts.length >= 2 ? (starts.length - 1) / (starts[starts.length - 1] - starts[0]) : probe.attacksPerSecond();
  return { rows: result.breakdown.map((r) => ({ ...r, total: r.total / n, raw: r.raw / n, count: r.count / n })), total: result.total / n, aps };
}

/** Each periodic effect fired once (per-tick damage) with its interval. */
function periodicTerms(cfg: SimConfig): (Term & { interval: number })[] {
  const out: (Term & { interval: number })[] = [];
  for (const e of cfg.effects) {
    const p = e.hooks?.periodic;
    if (!p) continue;
    const sim = new Simulator({ ...cfg, startTime: MID_COMBAT, noPeriodic: true });
    p.fn(sim);
    const result = sim.runCombo([], { dotTail: true });
    out.push({ rows: result.breakdown, total: result.total, interval: p.interval });
  }
  return out;
}

/** Merge per-source rows, each scaled by a factor (e.g. occurrences per second). */
function merge(parts: { rows: BreakdownRow[]; scale: number }[]): BreakdownRow[] {
  const map = new Map<string, BreakdownRow>();
  for (const { rows, scale } of parts)
    for (const r of rows) {
      const m = map.get(r.source) ?? { ...r, total: 0, raw: 0, count: 0 };
      m.total += r.total * scale;
      m.raw += r.raw * scale;
      m.count += r.count * scale;
      map.set(r.source, m);
    }
  return [...map.values()].sort((a, b) => b.total - a.total);
}

export function expressionDps(cfg: SimConfig, priority: ActionId[]): SimResult {
  const parts: { rows: BreakdownRow[]; scale: number }[] = [];
  const notes: string[] = [];
  for (const a of withAutoActives(cfg, priority)) {
    if (a === 'AA') {
      const t = autoTerm(cfg);
      parts.push({ rows: t.rows, scale: t.aps });
    } else if (usable(cfg, a)) {
      const t = abilityTerm(cfg, a);
      if (t.cooldown > 0) parts.push({ rows: t.rows, scale: 1 / t.cooldown });
    }
  }
  for (const p of periodicTerms(cfg)) parts.push({ rows: p.rows, scale: 1 / p.interval });
  const breakdown = merge(parts);
  const dps = breakdown.reduce((s, r) => s + r.total, 0);
  // Expressed per second: duration 1 so totals read as DPS.
  return { total: dps, duration: 1, dps, breakdown, timeline: [], notes };
}

export function expressionCombo(cfg: SimConfig, combo: ActionId[]): SimResult {
  const counts = new Map<ActionId, number>();
  for (const a of combo) counts.set(a, (counts.get(a) ?? 0) + 1);
  const parts: { rows: BreakdownRow[]; scale: number }[] = [];
  for (const [a, n] of counts) {
    if (a === 'AA') parts.push({ rows: autoTerm(cfg).rows, scale: n });
    else if (usable(cfg, a)) parts.push({ rows: abilityTerm(cfg, a).rows, scale: n });
  }
  const breakdown = merge(parts);
  const total = breakdown.reduce((s, r) => s + r.total, 0);
  return { total, duration: NaN, dps: NaN, breakdown, timeline: [], notes: [] };
}
