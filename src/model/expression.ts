/**
 * "Analytical" evaluation (internally: expression mode): the fast approximation.
 *
 * Combo: the combo is simulated in order, but cast conditions are ignored (Devour without
 * stacks still counts). Simulating a short fixed sequence is cheap, and it keeps every
 * interaction between actions (Spellblade, Electrocute, passive stacks, item cooldowns).
 *
 * DPS: the priority rotation simulated over a short steady-state window (60 s, against 240+
 * for Simulated), so every interaction is kept. Abilities with cooldowns too long to recur in
 * the window (ultimates) are cast once in a second run: what they add counts once per cooldown
 * (see `expressionDps`). This replaced
 * a closed-form per-action model that missed interactions between actions (buffs over several
 * attacks, kit passives with internal cooldowns) and was off by over 15% for a third of the
 * champions; the short run is within 5% of the full simulation for nearly all, and faster.
 */
import { isRestore, isSideRow, rowKey, Simulator, type BreakdownRow, type SimConfig, type SimResult } from '../engine/sim';
import { isItemAction, type AbilitySlot, type ActionId, type ItemActionId } from '../engine/types';

/** Mid-combat start time: well past every in-combat ramp. */
const MID_COMBAT = 30;

type Rows = BreakdownRow[];

/** A DPS-term simulator: mid-combat, with the DPS target-health setting (respawn / frozen). */
function dpsSim(cfg: SimConfig, extra: Partial<SimConfig> = {}) {
  const sim = new Simulator({ ...cfg, startTime: MID_COMBAT, noPeriodic: true, ...extra });
  sim.target.healthMode = cfg.setting('dpsTargetHealth') === 'frozen' ? 'frozen' : 'respawn';
  return sim;
}

function isolated(cfg: SimConfig, actions: ActionId[]): { result: SimResult; sim: Simulator } {
  const sim = dpsSim(cfg, { ignoreCastConditions: true });
  return { result: sim.runCombo(actions, { dotTail: true, attacksLand: false }), sim };
}

/** Does this action have a recast (pressing it twice is one full use)? */
const hasRecast = (cfg: SimConfig, a: AbilitySlot | ItemActionId) => !isItemAction(a) && !!cfg.kit.abilities[a].recast;
/** One full use: the cast and every recast. */
const fullUse = (cfg: SimConfig, a: AbilitySlot | ItemActionId): ActionId[] =>
  hasRecast(cfg, a) ? Array(1 + (cfg.kit.abilities[a as AbilitySlot].recast!.count ?? 1)).fill(a) : [a];

/**
 * Isolated use of one ability (both casts if it has a recast) or item active: damage and
 * effective cooldown (after haste and refunds).
 */
function abilityTerm(cfg: SimConfig, action: AbilitySlot | ItemActionId) {
  const { result, sim } = isolated(cfg, fullUse(cfg, action));
  const cooldown = sim.effectiveCooldown(action);
  return { rows: result.breakdown, cooldown: Math.max(cooldown, chargeInterval(cfg, action)) };
}

/** Length of the charge-rate probe and the part of it that is measured (after spending stored charges). */
const CHARGE_PROBE = 240;
const CHARGE_MEASURE = 120;

/**
 * Abilities with charges or ammo (Teemo's mushrooms, Gangplank's barrels) are limited by their
 * cast condition, which the isolated run ignores: its cooldown is only the short one between
 * charges. Cast alone on cooldown with conditions honored, the long-run interval between casts
 * is the recharge. 0 when the ability can't be cast alone (it needs other actions first, like
 * Devour's stacks): then the isolated cooldown stands.
 */
function chargeInterval(cfg: SimConfig, action: AbilitySlot | ItemActionId): number {
  if (isItemAction(action) || !cfg.kit.abilities[action].canCast) return 0;
  const sim = new Simulator({ ...cfg, startTime: 0, noPeriodic: true, setting: (id) => (id === 'itemActives' ? 'off' : cfg.setting(id)) });
  const r = sim.runSteadyState([action], { warmup: 0, minWindow: CHARGE_PROBE, maxHorizon: CHARGE_PROBE });
  const from = CHARGE_PROBE - CHARGE_MEASURE;
  const casts = r.timeline.filter((x) => x.action === action && x.t >= from).length / fullUse(cfg, action).length;
  return casts >= 1 ? CHARGE_MEASURE / casts : 0;
}

/** Can this action be used at all with this build (learned ability / item in the build)? */
const usable = (cfg: SimConfig, a: AbilitySlot | ItemActionId) =>
  isItemAction(a) ? cfg.effects.some((e) => e.id === a && e.active) : cfg.ranks[a] > 0;


/** Merge per-source rows, each scaled by a factor (e.g. occurrences per second). */
function merge(parts: { rows: Rows; scale: number }[]): Rows {
  const map = new Map<string, BreakdownRow>();
  for (const { rows, scale } of parts)
    for (const r of rows) {
      const key = rowKey(r);
      let m = map.get(key);
      if (!m) map.set(key, (m = { ...r, total: 0, raw: 0, count: 0 }));
      m.total += r.total * scale;
      m.raw += r.raw * scale;
      m.count += r.count * scale;
    }
  return [...map.values()];
}

/** Window of the short steady-state run, and the cooldown above which an ability is added closed-form. */
const SHORT_WINDOW = 60;
const WARMUP = 5;
const LONG_COOLDOWN = 30;
/** Blocks at the end of the long-cooldown run that tell a persisting effect, and the share of base damage it adds. */
const TAIL = 10;
const PERSIST_SHARE = 0.05;
/** The long-cooldown term's window fades out over its last seconds (see `expressionDps`). */
const FADE = 10;
/** A cooldown that doesn't end within the run. */
const NEVER = 1e9;

/**
 * Long-run DPS, fast: the priority rotation simulated over a short steady-state window (60 s
 * instead of 240+), so every interaction between actions is kept. Abilities whose cooldown is
 * too long to recur inside the window (ultimates) are left out of that run; a second run casts
 * them once at the start of the window, and the damage it adds over the first counts once per
 * cooldown.
 */
export function expressionDps(cfg: SimConfig, priority: ActionId[]): SimResult {
  // Item actives used on cooldown: first in the rotation, as the simulation puts them, so the
  // long ones (Redemption, Locket) can be handled like ultimates.
  const auto = cfg.setting('itemActives') === 'auto';
  const actives = auto ? cfg.effects.filter((e) => e.active && isItemAction(e.id) && !priority.includes(e.id as ItemActionId)).map((e) => e.id as ItemActionId) : [];
  const full: ActionId[] = [...actives.reverse(), ...priority];
  const setting = cfg.setting;
  if (auto) cfg = { ...cfg, setting: (id) => (id === 'itemActives' ? 'off' : setting(id)) };
  const longOnes: { slot: AbilitySlot | ItemActionId; cooldown: number }[] = [];
  const rotation = full.filter((a) => {
    if (a === 'AA' || !usable(cfg, a)) return true;
    const cooldown = abilityTerm(cfg, a).cooldown;
    if (!(cooldown > LONG_COOLDOWN)) return true;
    longOnes.push({ slot: a, cooldown });
    return false;
  });
  // Each long-cooldown action: cast once, alone, right at the start of the window. What it adds
  // over the base run (its own damage, buffs on the attacks and spells after it), weighted 1 from
  // the cast until its cooldown (at most the window) and fading out over the last 10 s (the cast
  // shifts the rotation; a hard edge would count whichever hits the shift pushes across it),
  // counts once per cooldown. An effect still going at the end (Ragnarok kept up by attacks,
  // Dragon Form by Fury) runs on at its rate over the last 20 s, to the cooldown.
  const plans = longOnes.map((l) => {
    const span = Math.min(SHORT_WINDOW, l.cooldown);
    const end = WARMUP + span;
    const windows = [
      { from: WARMUP - 1e-6, to: end, fade: FADE },
      { from: end - 2 * TAIL, to: end - TAIL },
      { from: end - TAIL, to: end },
    ];
    return { ...l, span, windows };
  });
  const opts = { warmup: WARMUP, minWindow: SHORT_WINDOW, maxHorizon: SHORT_WINDOW };
  const base = new Simulator(cfg).runSteadyState(rotation, { ...opts, flatWindows: plans.length ? plans.flatMap((p) => p.windows) : undefined });
  const parts: { rows: Rows; scale: number }[] = [{ rows: base.breakdown, scale: 1 / base.duration }];
  plans.forEach((p, k) => {
    const sim = new Simulator(cfg);
    for (const o of plans) sim.setCooldownRemaining(o.slot, o === p ? WARMUP : NEVER);
    const [all, tail1, tail2] = sim.runSteadyState(full, { ...opts, flatWindows: p.windows }).flat!;
    const [baseAll, baseTail1, baseTail2] = base.flat!.slice(3 * k, 3 * k + 3);
    parts.push({ rows: all.breakdown, scale: 1 / p.cooldown }, { rows: baseAll.breakdown, scale: -1 / p.cooldown });
    // Persisting: both of the last two 10 s blocks gain a clear share of the base damage. A phase
    // shift between the two runs moves damage from one block to the other, so it can't pass both.
    const gain = Math.min(tail1.total - baseTail1.total, tail2.total - baseTail2.total);
    if (gain > PERSIST_SHARE * base.dps * TAIL) {
      const scale = (p.cooldown - p.span + FADE / 2) / (2 * TAIL) / p.cooldown;
      for (const [w, b] of [[tail1, baseTail1], [tail2, baseTail2]])
        parts.push({ rows: w.breakdown, scale }, { rows: b.breakdown, scale: -scale });
    }
  });
  const rows = merge(parts);
  const rank = (r: BreakdownRow) => (isRestore(r) ? 2 : r.nearby ? 1 : 0);
  const breakdown = rows.filter((r) => r.total > 1e-9).sort((a, b) => rank(a) - rank(b) || b.total - a.total);
  const dps = breakdown.reduce((s, r) => s + (isSideRow(r) ? 0 : r.total), 0);
  // Expressed per second: duration 1 so totals read as DPS.
  return { total: dps, duration: 1, dps, breakdown, timeline: [], notes: [] };
}

/** The combo in order, ignoring cast conditions (see the header). */
export function expressionCombo(cfg: SimConfig, combo: ActionId[], opts: { dotTail: boolean }): SimResult {
  return new Simulator({ ...cfg, ignoreCastConditions: true }).runCombo(combo, opts);
}
