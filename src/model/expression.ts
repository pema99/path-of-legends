/**
 * "Analytical" evaluation (internally: expression mode).
 *
 * Combo: the combo is simulated in order, but cast conditions are ignored (Devour without
 * stacks still counts). Simulating a short fixed sequence is cheap, and it keeps every
 * interaction between actions (Spellblade, Electrocute, passive stacks, item cooldowns).
 *
 * DPS: a closed-form rate model instead of simulating the rotation for minutes:
 *
 *   DPS = Σ abilities and item actives (damage of one isolated cast / effective cooldown)
 *       + damage per auto attack × attacks per second, minus autos lost to casting
 *       + Σ abilities (extra damage of an auto right after that cast: Spellblade,
 *                      empowered attacks) × that ability's cast rate, capped by the auto rate
 *       + Σ periodic items (damage per tick / interval)
 *
 * then each item and rune effect's proc rate is capped by the most it can proc at all
 * (its internal cooldown): measured by a "saturation probe" that runs the rotation
 * back to back with ability cooldowns ignored, so effects proc as often as they ever can.
 *
 * "Isolated" means mid-combat (in-combat ramps such as Liandry's are maxed) with cast
 * conditions ignored. What it still can't see: effects that need several different actions
 * in a row (Electrocute's three hits, Conqueror stacks from mixed sources, Tahm Kench's
 * passive stacks enabling Devour), which the simulation handles.
 *
 * Per-action damage comes from the simulator, so every item/rune behavior is respected
 * without a second hand-written formula per effect.
 */
import { isRestore, isSideRow, rowKey, Simulator, windupTime, type BreakdownRow, type SimConfig, type SimResult } from '../engine/sim';
import { isItemAction, type AbilitySlot, type ActionId, type ItemActionId } from '../engine/types';

/** Mid-combat start time: well past every in-combat ramp. */
const MID_COMBAT = 30;
/** Autos are averaged over this long, so procs with internal cooldowns count at their real rate. */
const AUTO_WINDOW = 15;
/** Length of the saturation probe (seconds of back-to-back actions). */
const PROBE_WINDOW = 20;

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

/** How long the action locks the champion out of attacking. */
function lockoutOf(cfg: SimConfig, a: AbilitySlot | ItemActionId) {
  if (isItemAction(a)) return cfg.effects.find((e) => e.id === a)?.active?.lockout ?? 0;
  const ab = cfg.kit.abilities[a];
  return ab.lockout(cfg.ranks[a], cfg.sheet) + (ab.recast?.lockout?.(cfg.ranks[a], cfg.sheet) ?? 0);
}

/** The rotation plus, if the global setting says so, every item active (used on cooldown). */
function withAutoActives(cfg: SimConfig, priority: ActionId[]): ActionId[] {
  if (cfg.setting('itemActives') !== 'auto') return priority;
  const actives = cfg.effects.filter((e) => e.active && !priority.includes(e.id as ItemActionId)).map((e) => e.id as ItemActionId);
  return [...actives, ...priority];
}

/**
 * Average damage of one auto attack, and attacks per second, at steady state: 2n autos minus
 * the first n, so stacking effects (Lethal Tempo, Terminus, Conqueror) count fully ramped.
 */
function autoTerm(cfg: SimConfig) {
  const probe = new Simulator({ ...cfg, startTime: MID_COMBAT, noPeriodic: true });
  const n = Math.max(2, Math.round(AUTO_WINDOW * probe.attacksPerSecond()));
  const warm = isolated(cfg, new Array<ActionId>(n).fill('AA')).result;
  const full = isolated(cfg, new Array<ActionId>(2 * n).fill('AA')).result;
  // Measure the attack rate from the run itself, so attack-speed buffs the autos trigger
  // (Guinsoo's, Yun Tal's Flurry, Bandlepipes) are included.
  const starts = full.timeline.filter((x) => x.action === 'AA').map((x) => x.t).slice(n - 1);
  const aps = starts.length >= 2 ? (starts.length - 1) / (starts[starts.length - 1] - starts[0]) : probe.attacksPerSecond();
  const rows = minus(full.breakdown, warm.breakdown).map((r) => ({ ...r, total: r.total / n, raw: r.raw / n, count: r.count / n }));
  return { rows, aps };
}

/** Per-source difference a − b − c (an interaction's extra damage). */
function minus(a: Rows, ...others: Rows[]): Rows {
  const map = new Map<string, BreakdownRow>(a.map((r) => [rowKey(r), { ...r }]));
  for (const rows of others)
    for (const r of rows) {
      const key = rowKey(r);
      let m = map.get(key);
      if (!m) map.set(key, (m = { ...r, total: 0, raw: 0, count: 0 }));
      m.total -= r.total;
      m.raw -= r.raw;
      m.count -= r.count;
    }
  return [...map.values()];
}

/** Each periodic effect fired once (per-tick damage) with its interval. */
function periodicTerms(cfg: SimConfig): { rows: Rows; interval: number }[] {
  const out: { rows: Rows; interval: number }[] = [];
  for (const e of cfg.effects) {
    const p = e.hooks?.periodic;
    if (!p) continue;
    const sim = dpsSim(cfg);
    p.fn(sim);
    out.push({ rows: sim.runCombo([], { dotTail: true }).breakdown, interval: p.interval });
  }
  return out;
}

/**
 * Most procs per second each item/rune effect can reach: the rotation's abilities cast back
 * to back with cooldowns ignored (each followed by an auto if autos are in the rotation), so
 * only the effects' own internal cooldowns limit them.
 */
function saturation(cfg: SimConfig, abilities: AbilitySlot[], autos: boolean): Map<string, number> {
  const round: ActionId[] = abilities.flatMap((a) => (autos ? [a, 'AA' as const] : [a]));
  if (autos && !round.length) round.push('AA');
  const caps = new Map<string, number>();
  if (!round.length) return caps;
  const sim = dpsSim(cfg, { ignoreCastConditions: true, ignoreCooldowns: true });
  // Rough round length to size the probe; the measured duration is used for the rates.
  const roundTime =
    abilities.reduce((s, a) => s + Math.max(0.25, lockoutOf(cfg, a)), 0) + (autos ? Math.max(1, abilities.length) / sim.attacksPerSecond() : 0);
  const rounds = Math.min(60, Math.max(4, Math.ceil(PROBE_WINDOW / Math.max(0.1, roundTime))));
  const result = sim.runCombo(new Array(rounds).fill(round).flat(), { dotTail: false, attacksLand: false });
  const duration = result.duration - MID_COMBAT;
  if (duration <= 0) return caps;
  // Procs are counted on damage to the target (a heal row or nearby enemies would count them again).
  for (const r of result.breakdown)
    if (!isSideRow(r) && (r.effectId.startsWith('item:') || r.effectId.startsWith('rune:')))
      caps.set(r.effectId, (caps.get(r.effectId) ?? 0) + r.count / duration);
  return caps;
}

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

export function expressionDps(cfg: SimConfig, priority: ActionId[]): SimResult {
  const parts: { rows: Rows; scale: number }[] = [];
  const actions = withAutoActives(cfg, priority).filter((a) => a === 'AA' || usable(cfg, a));
  const hasAutos = actions.includes('AA');
  const casts = actions.filter((a): a is AbilitySlot | ItemActionId => a !== 'AA');

  // Abilities and actives at their cooldown rate.
  const rates = new Map<string, number>();
  const alone = new Map<string, Rows>();
  for (const a of casts) {
    const t = abilityTerm(cfg, a);
    if (!(t.cooldown > 0)) continue;
    rates.set(a, 1 / t.cooldown);
    alone.set(a, t.rows);
    parts.push({ rows: t.rows, scale: 1 / t.cooldown });
  }
  const abilities = casts.filter((a): a is AbilitySlot => !isItemAction(a) && rates.has(a));

  // Per-auto proc counts of item/rune effects in the autos-only run (for the proc caps below).
  let autoProcRate: Map<string, number> | undefined;
  if (hasAutos) {
    const auto = autoTerm(cfg);
    autoProcRate = new Map();
    for (const r of auto.rows) if (r.effectId.startsWith('item:') || r.effectId.startsWith('rune:')) autoProcRate.set(r.effectId, (autoProcRate.get(r.effectId) ?? 0) + r.count * auto.aps);
    // Time casting costs autos only past the point the next attack would have been ready:
    // a cast starting u seconds into an attack cycle of period P (after the windup w) delays
    // the next attack by max(0, u + L − P). Averaged over u uniform in [w, P].
    const period = 1 / auto.aps;
    const span = Math.max(1e-6, period - windupTime(cfg, auto.aps));
    const lost = (L: number) => (L >= span ? L - span / 2 : (L * L) / (2 * span));
    let busy = 0;
    for (const a of casts) if (rates.has(a)) busy += lost(lockoutOf(cfg, a)) * rates.get(a)!;
    const autoRate = auto.aps * Math.max(0, 1 - busy);
    parts.push({ rows: auto.rows, scale: autoRate });
    // An auto right after an ability cast (Spellblade, empowered attacks): extra damage of
    // [cast, auto] over the two alone. Each auto follows at most one cast.
    const castRate = abilities.reduce((s, a) => s + rates.get(a)!, 0);
    const share = castRate > autoRate && castRate > 0 ? autoRate / castRate : 1;
    const single = isolated(cfg, ['AA']).result.breakdown;
    for (const a of abilities) {
      const use = fullUse(cfg, a);
      const extra = minus(isolated(cfg, [...use, 'AA']).result.breakdown, alone.get(a)!, single);
      parts.push({ rows: extra, scale: rates.get(a)! * share });
    }
  }
  for (const p of periodicTerms(cfg)) parts.push({ rows: p.rows, scale: 1 / p.interval });

  // Cap each item/rune effect at the most it can proc (its internal cooldown).
  const rows = merge(parts);
  const caps = saturation(cfg, abilities, hasAutos);
  // The mixed probe attacks less often than pure autos: effects without an internal cooldown
  // (on-hit items) can reach at least their autos-only rate.
  if (autoProcRate) for (const [id, rate] of autoProcRate) if (caps.has(id)) caps.set(id, Math.max(caps.get(id)!, rate));
  // Damage before the caps: life steal and omnivamp heal from damage, so they shrink with it.
  const damageOf = () => rows.reduce((s, r) => s + (isSideRow(r) ? 0 : r.total), 0);
  const uncapped = damageOf();
  const procRate = new Map<string, number>();
  for (const r of rows) if (caps.has(r.effectId)) procRate.set(r.effectId, (procRate.get(r.effectId) ?? 0) + r.count);
  for (const r of rows) {
    const cap = caps.get(r.effectId);
    const rate = procRate.get(r.effectId) ?? 0;
    if (cap !== undefined && rate > cap) {
      const k = cap / rate;
      r.total *= k;
      r.raw *= k;
      r.count *= k;
    }
  }
  const capped = damageOf();
  if (uncapped > 0 && capped < uncapped)
    for (const r of rows)
      if (r.effectId === 'stat:lifeSteal' || r.effectId === 'stat:omnivamp') {
        r.total *= capped / uncapped;
        r.raw *= capped / uncapped;
      }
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
