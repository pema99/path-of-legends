/**
 * The Analytical model: closed-form expected values instead of a simulation.
 *
 * Every ability and effect describes itself as a formula (`AbilityDef.analytic`,
 * `Effect.analytic`): damage per use, the damage an effect adds given how many attacks, casts
 * and seconds a stretch of fight has (`AnalyticWindow`), average stats from buff uptimes,
 * amplifiers and resist shred. Evaluating a build is arithmetic: no event queue, no hooks run.
 *
 * DPS: one second of steady state. Each ability in the rotation is cast once per (hasted)
 * cooldown; attacks fill the time not spent casting; effects add their expected damage per
 * second. Combo: the combo's actions counted, from a fresh start.
 *
 * It's an approximation by design (fast, not exact): order-dependent interactions are averaged.
 * The Simulated model is the reference.
 */
import { effectiveResistOf, expectedCritMultiplier, resistMultiplier } from './damage';
import type { BreakdownRow, SimConfig, SimResult } from './sim';
import {
  attacksPerSecond,
  isItemAction,
  type AbilitySlot,
  type ActionId,
  type ItemActionId,
  type AnalyticContext,
  type AnalyticDamage,
  type AnalyticRestore,
  type AnalyticWindow,
  type DamageAmounts,
  type DamageType,
  type Effect,
  type Modifier,
  type StatSheet,
} from './types';

const TYPES: DamageType[] = ['physical', 'magic', 'true'];
const SLOTS: AbilitySlot[] = ['Q', 'W', 'E', 'R'];

/**
 * Proc count of an effect with an internal cooldown: at most one per `icd` seconds, triggered by
 * `n` events spread evenly over the window. In steady state each proc waits the cooldown plus
 * half the gap between events; from a fresh start a `charged` effect procs on the first event,
 * otherwise on the first one after `icd`, then about every icd / gap + 1/2 events.
 */
export function procs(n: number, w: AnalyticWindow, icd: number, charged = true) {
  if (!(n > 0)) return 0;
  if (!(icd > 0)) return n;
  if (!Number.isFinite(n)) return w.fresh ? Math.floor(w.duration / icd) + (charged ? 1 : 0) : w.duration / icd;
  const gap = w.duration / n;
  if (!w.fresh) return Math.min(n, w.duration / (icd + 0.5 * gap));
  if (!(gap > 0)) return charged ? 1 : 0;
  // Smoothed: events are only roughly even, so a proc takes icd / gap + 1/2 events on average.
  const step = Math.max(1, icd / gap + 0.5);
  const first = charged ? 0 : Math.max(0, icd / gap - 0.5);
  return first >= n ? 0 : Math.min(n, 1 + (n - 1 - first) / step);
}

/** Procs on ability casts with an internal cooldown: along a combo's casts, else spread (procs). */
export function castProcs(w: AnalyticWindow, icd: number, charged = true) {
  if (!w.castTimes || !w.fresh) return procs(w.casts, w, icd, charged);
  const ts = Object.values(w.castTimes).flatMap((t) => t ?? []).sort((x, y) => x - y);
  let ready = charged ? -Infinity : icd;
  let n = 0;
  for (const t of ts)
    if (t >= ready) {
      n++;
      ready = t + icd;
    }
  return n;
}

/**
 * Average stacks of an effect that gains one per second in combat (Liandry's, Riftmaker): full
 * in steady state; from a fresh start, the average over the window from `start` stacks.
 */
export function rampStacks(w: AnalyticWindow, start: number, max: number) {
  if (!w.fresh) return max;
  const T = w.duration;
  if (!(T > 0)) return Math.min(start, max);
  const reach = Math.max(0, max - start); // seconds until full
  if (T <= reach) return start + T / 2;
  return (reach * (start + max) / 2 + (T - reach) * max) / T;
}

/**
 * Seconds an effect lasting `lasts` is up when `events` refresh it over the window: in steady
 * state, refreshes at random times (1 − e^(−rate × lasts) of the time); from a fresh start, from
 * the first event until `lasts` after the last, events spread over the window.
 */
export function covered(events: number, w: AnalyticWindow, lasts: number) {
  if (!(events > 0)) return 0;
  if (!w.fresh) return w.duration * (1 - Math.exp((-events / w.duration) * lasts));
  // Events spread over the window overlap: from the first to the last, plus the duration.
  return Math.min(events * lasts, (w.duration * Math.max(0, events - 1)) / Math.max(1, events) + lasts);
}

/**
 * Average stacks of a debuff or buff gaining one per event (up to `max`, each refreshing it for
 * `lasts` s), as seen by the events: from a fresh start, event i sees min(max, start + i); in
 * steady state, with events at random times, stacks reset when a gap exceeds `lasts`.
 */
export function stacksOf(events: number, w: AnalyticWindow, lasts: number, max: number, start = 0) {
  if (!(events > 0)) return w.fresh ? Math.min(max, start) : 0;
  if (w.fresh) {
    const n = events;
    const k = Math.max(0, Math.min(n, max - start));
    return (k * start + (k * (k - 1)) / 2 + (n - k) * max) / n;
  }
  const q = Math.exp((-events / w.duration) * lasts); // chance a gap outlasts the stacks
  const chain = 1 / Math.max(q, 1e-9);
  return (1 - q) * Math.min(max, (chain + 1) / 2);
}

/** Expected damage multiplier of a basic attack from critical strikes. */
export const critFactor = (sheet: StatSheet) => expectedCritMultiplier(sheet.total.critChance, sheet.total.critDamage);

/** Can the Analytical model evaluate this setup (every ability used and every active effect has a formula)? */
export function analyticReady(cfg: Pick<SimConfig, 'kit' | 'ranks' | 'effects'>, actions: ActionId[]): boolean {
  for (const a of actions) {
    if (a === 'AA' || isItemAction(a)) continue;
    if (cfg.ranks[a] > 0 && !cfg.kit.abilities[a].analytic) return false;
  }
  // Effects that act in the simulation (hooks, actives) need a formula; stat-only effects don't.
  for (const e of cfg.effects) if ((e.hooks || e.active) && !e.analytic) return false;
  return true;
}

interface Rows {
  /** `passive`: a kit passive's row (labelled for an ability or not). */
  add(source: string, effectId: string, slot: string | undefined, amounts: DamageAmounts, count: number, flags?: { onHit?: boolean; aoe?: boolean; basic?: boolean; passive?: boolean }): void;
  restore(r: AnalyticRestore, fallbackSource: string, effectId: string, slot: string | undefined, count: number): void;
  /** Damage of one use (or a window) times `n`, split into its parts' rows. */
  parts(d: AnalyticDamage, source: string, effectId: string, slot: string | undefined, n: number, flags: { onHit?: boolean; aoe?: boolean; basic?: boolean }): void;
}

/** An attack's windup at `aps` (as the simulation's: champions' windup modifiers included). */
function windupOf(cfg: SimConfig, aps: number) {
  const w = (cfg.windupFraction ?? 0.25) / aps;
  return cfg.windupModifier == null || cfg.baseWindup == null ? w : cfg.baseWindup + (w - cfg.baseWindup) * cfg.windupModifier;
}

/** The counts of a DPS second (rates) or a combo, at a given sheet. */
function windowOf(cfg: SimConfig, sheet: StatSheet, mode: { dps: ActionId[] } | { combo: ActionId[] }, prev?: AnalyticWindow): AnalyticWindow {
  const ctx = context(cfg, sheet, cfg.kit.effect.id, 'dps' in mode);
  const actions = 'dps' in mode ? mode.dps : mode.combo;
  const castsBySlot: Partial<Record<AbilitySlot, number>> = {};
  const itemActions: Partial<Record<ItemActionId, number>> = {};
  let attacks = 0;
  let duration: number;
  const aps = attacksPerSecond(sheet);
  const autoHits: number[] = [];
  const lockout = (slot: AbilitySlot) => {
    const ab = cfg.kit.abilities[slot];
    const rank = cfg.ranks[slot];
    const own = ab.analytic?.lockout?.(rank, ctx);
    return own ?? ab.lockout(rank, sheet) + (ab.recast?.lockout?.(rank, sheet) ?? 0);
  };
  const actives = new Map(cfg.effects.filter((e) => e.active).map((e) => [e.id as ItemActionId, e.active!]));
  let castTimes: Partial<Record<AbilitySlot, number[]>> | undefined;
  let autoTimes: number[] | undefined;
  let presses: { a: ActionId; t: number }[] = [];
  // The attack timer runs during a cast: cast right after an attack, a lockout only costs attack
  // time beyond the rest of that attack's cooldown (on average, 0.4 of an attack interval).
  const lost = (lockout: number) => Math.max(0, lockout - 0.4 / aps);
  const blockOf = (a: AbilitySlot) => {
    const b = cfg.kit.abilities[a].analytic?.blocksAttacks;
    return b === undefined ? 0 : typeof b === 'number' ? b : b(cfg.ranks[a], ctx);
  };
  if ('dps' in mode) {
    let busy = 0;
    let resets = 0;
    for (const a of new Set(actions)) {
      if (a === 'AA' || isItemAction(a) || !(cfg.ranks[a] > 0)) continue;
      const an = cfg.kit.abilities[a].analytic;
      const hasted = cooldown(cfg, ctx, a) + (an?.cycleExtra?.(cfg.ranks[a], ctx) ?? 0);
      let cd = an?.period ? an.period(cfg.ranks[a], ctx, hasted, prev) : hasted;
      if (!(cd > 0) || !Number.isFinite(cd)) continue;
      // Woven between attacks, a cast that comes back within an attack interval waits out the
      // windup of the attack started meanwhile; a longer one only now and then.
      if (actions.includes('AA')) {
        const windup = (cfg.windupFraction ?? 0.25) / aps;
        const k = aps * cd;
        cd += k < 1.5 ? Math.min(1, k) * windup : (aps * windup * windup) / 2;
      }
      castsBySlot[a] = 1 / cd;
      // Each press is its own cast between attacks (a use's lockout is split over its presses).
      const per = an?.presses ?? (cfg.kit.abilities[a].recast ? 2 : 1);
      // A reset right after an attack's windup and this cast: the next attack comes that much sooner.
      resets += ((an?.resets ?? 0) * Math.max(0, 1 - (cfg.windupFraction ?? 0.25) - (lockout(a) / per) * aps)) / cd;
      busy += (per * lost(lockout(a) / per) + lost(blockOf(a))) / cd;
    }
    // Item actives: on cooldown (item haste) unless the setting ignores them, or when in the rotation.
    for (const [id, act] of actives) {
      if (cfg.setting('itemActives') !== 'auto' && !actions.includes(id)) continue;
      const cd = (act.cooldown * 100) / (100 + sheet.total.itemHaste);
      if (!(cd > 0)) continue;
      itemActions[id] = 1 / cd;
      busy += lost(act.lockout ?? 0) / cd;
    }
    attacks = actions.includes('AA') ? aps * Math.max(0, 1 - busy) + resets : 0;
    duration = 1;
  } else {
    duration = 0;
    // Pressing an ability again waits for its cooldown (a recast press doesn't).
    const readyAt: Partial<Record<AbilitySlot, number[]>> = {};
    // Each slot's last cooldown (for refunds as a share of it).
    const lastCd: Partial<Record<AbilitySlot, number>> = {};
    castTimes = {};
    autoTimes = [];
    const pressed: Partial<Record<AbilitySlot, number>> = {};
    // An attack starts when the attack timer allows; the next action follows its hit.
    let attackReady = 0;
    // Spellblade armed by a cast (off its 1.5 s cooldown) until an attack or strike spends it;
    // armed attack speed (Lich Bane) speeds that attack and attack-speed-scaled cooldowns.
    const armedAs = cfg.effects.reduce((m, e) => Math.max(m, e.analytic?.armedAttackSpeed ?? 0), 0);
    const armedSheet = armedAs > 0 ? { ...sheet, total: { ...sheet.total, attackSpeed: sheet.total.attackSpeed + armedAs } } : sheet;
    const armedCtx = armedAs > 0 ? context(cfg, armedSheet, cfg.kit.effect.id, false) : ctx;
    const armedAps = attacksPerSecond(armedSheet);
    let armed = false;
    let bladeReady = 0;
    const travel = cfg.isMelee ? 0 : (cfg.attackTravel ?? 0);
    for (const a of actions) {
      if (a !== 'AA' && !isItemAction(a) && cfg.ranks[a] > 0) {
        const ab = cfg.kit.abilities[a];
        const per = ab.analytic?.presses ?? (ab.recast ? 2 : 1);
        const n = (pressed[a] = (pressed[a] ?? 0) + 1);
        if ((n - 1) % per === 0) {
          // Each charge recharges on its own (the earliest one is used).
          const charges = (readyAt[a] ??= new Array(Math.max(1, ab.analytic?.charges ?? 1)).fill(0));
          let i = 0;
          for (let j = 1; j < charges.length; j++) if (charges[j] < charges[i]) i = j;
          duration = Math.max(duration, charges[i]);
          // The cooldown (and any late start); refunds and resets in its period shorten the wait.
          const an = ab.analytic;
          const cctx = armed ? armedCtx : ctx;
          const cd = an?.comboCooldown ? cooldown(cfg, cctx, a, an.comboCooldown(cfg.ranks[a], cctx, Math.floor((n - 1) / per), duration, castTimes)) : cooldown(cfg, cctx, a);
          const hasted = cd + (an?.cycleExtra?.(cfg.ranks[a], ctx) ?? 0);
          lastCd[a] = an?.period && !an.comboCooldown ? Math.min(hasted, an.period(cfg.ranks[a], ctx, hasted, prev)) : hasted;
          charges[i] = duration + lastCd[a]!;
        }
      }
      if (a === 'AA') {
        attacks++;
        const start = Math.max(duration, attackReady);
        autoTimes.push(start);
        presses.push({ a, t: start });
        const rate = armed && armedAs > 0 ? armedAps : aps;
        const wu = windupOf(cfg, rate);
        attackReady = start + 1 / rate;
        // (A combo's next step waits for a ranged attack to land.)
        duration = start + wu + travel;
        autoHits.push(duration);
        if (armed) {
          armed = false;
          bladeReady = start + wu + travel + 1.5;
        }
      } else if (isItemAction(a)) {
        const act = actives.get(a);
        if (!act) continue;
        itemActions[a] = (itemActions[a] ?? 0) + 1;
        duration += act.lockout ?? 0;
      } else if (cfg.ranks[a] > 0) {
        // A recast press completes a use: each press is a share of it.
        const ab = cfg.kit.abilities[a];
        const per = ab.analytic?.presses ?? (ab.recast ? 2 : 1);
        castsBySlot[a] = (castsBySlot[a] ?? 0) + 1 / per;
        const press = ab.analytic?.comboPresses?.(cfg.ranks[a], ctx)[(pressed[a]! - 1) % per];
        const prior = castTimes[a]?.at(-1);
        if (press?.gap && prior !== undefined && (pressed[a]! - 1) % per > 0) duration = Math.max(duration, prior + press.gap);
        (castTimes[a] ??= []).push(duration);
        presses.push({ a, t: duration });
        if (armedAs > 0) {
          if (duration >= bladeReady) armed = true;
          // A use's strikes spend it (from the press that fires them).
          const k = ab.analytic?.attacks;
          const strikes = typeof k === 'function' ? k(cfg.ranks[a], ctx) : (k ?? 0);
          const last = (pressed[a]! - 1) % per === per - 1 || per === 1;
          if (armed && strikes >= 1 && last) {
            armed = false;
            const delay = ab.analytic?.attackDelay;
            bladeReady = duration + (typeof delay === 'function' ? delay(cfg.ranks[a], ctx) : (delay ?? 0)) + 1.5;
          }
        }
        duration += press ? press.lockout : lockout(a) / per;
        for (const f of ab.analytic?.refundsCooldown?.(cfg.ranks[a], ctx) ?? []) {
          const c = readyAt[f.slot];
          const at = (castTimes[a]?.at(-1) ?? duration) + f.delay;
          if (c) for (let j = 0; j < c.length; j++) if (c[j] > at) c[j] = Math.max(at, c[j] - f.fraction * (lastCd[f.slot] ?? 0));
        }
        for (const x of ab.analytic?.resetsCooldowns ?? []) {
          const c = readyAt[x];
          if (c) for (let j = 0; j < c.length; j++) c[j] = Math.min(c[j], duration);
        }
        // (resets: 0 still resets the timer in a combo; it only adds nothing in a rotation.)
        if (ab.analytic?.resets !== undefined) attackReady = Math.min(attackReady, duration);
        attackReady = Math.max(attackReady, (castTimes[a]?.at(-1) ?? duration) + (press ? (press.block ?? 0) : blockOf(a)));
      }
    }
  }
  const autos = attacks;
  const strikes: [number, number, number][] | undefined = autoTimes?.map((t, i) => [t, 1, autoHits[i] ?? t]);
  let casts = 0;
  let abilityHits = 0;
  let cc = 0;
  let immobilizes = 0;
  let dashes = 0;
  for (const slot of SLOTS) {
    const n = castsBySlot[slot] ?? 0;
    const an = cfg.kit.abilities[slot].analytic;
    casts += n;
    const rank = cfg.ranks[slot];
    const num = (v: number | ((rank: number, ctx: AnalyticContext) => number) | undefined, d: number) => (v === undefined ? d : typeof v === 'number' ? v : v(rank, ctx));
    abilityHits += n * num(an?.hits, 1);
    cc += n * (an?.cc ?? 0);
    immobilizes += n * (an?.immobilize ?? 0);
    dashes += n * (an?.dash ?? 0);
    // Attacks within abilities (strikes): on-hit effects at their effectiveness; on a combo's
    // attack timeline from the cast, spaced.
    const count = num(an?.attacks, 0);
    const k = Math.floor(count + 1e-9);
    const sc = an?.onHitScale === undefined ? 1 : typeof an.onHitScale === 'number' ? an.onHitScale : an.onHitScale(rank, ctx);
    const scaleOf = (i: number) => (typeof sc === 'number' ? sc : (sc[Math.min(i, sc.length - 1)] ?? 1));
    let weighted = count;
    if (typeof sc === 'number') weighted = count * sc;
    else if (k > 0) {
      weighted = 0;
      for (let i = 0; i < k; i++) weighted += scaleOf(i);
    }
    attacks += n * weighted;
    const gap = num(an?.attackSpacing, 0);
    const delay = num(an?.attackDelay, 0);
    // Once per use, from its last press (the recast that fires them).
    const per = an?.presses ?? (cfg.kit.abilities[slot].recast ? 2 : 1);
    const ts = castTimes?.[slot] ?? [];
    const anchors = ts.filter((_, j) => j % per === per - 1 || j === ts.length - 1);
    if (strikes && k > 0) for (const t of anchors) for (let i = 0; i < k; i++) strikes.push([t + delay + i * gap, scaleOf(i), t + delay + i * gap]);
  }
  strikes?.sort((a, b) => a[0] - b[0]);
  const attackTimes = strikes?.map((x) => x[0]);
  const attackWeights = strikes?.map((x) => x[1]);
  const attackHits = strikes?.map((x) => x[2]);
  for (const [id, n] of Object.entries(itemActions) as [ItemActionId, number][]) cc += n * (actives.get(id)?.cc ?? 0);
  const w: AnalyticWindow = { used: new Set(actions), castTimes, autoTimes, attackTimes, attackWeights, attackHits, presses: castTimes ? presses : undefined, duration, fresh: !('dps' in mode), attacks, autos, casts, castsBySlot, abilityHits, cc, immobilizes, dashes, itemActions };
  for (const e of cfg.effects) e.analytic?.adjust?.(context(cfg, sheet, e.id, 'dps' in mode), w);
  return w;
}

/** Closed-form evaluation of the DPS rotation (per second) or a combo (once). */
/**
 * Closed-form evaluation of the DPS rotation (per second) or a combo (once). A combo is
 * evaluated twice: the second time with the target's health falling by the first pass's damage
 * (executes, missing-health scaling).
 */
export function analyticEvaluate(cfg: SimConfig, mode: { dps: ActionId[] } | { combo: ActionId[] }): AnalyticResult {
  hpReads = 0;
  const first = evaluateOnce(cfg, mode);
  // A second pass only when something reads the target's health; it reuses the window and
  // averaged sheet unless they read it too.
  if ('dps' in mode || !(first.total > 0) || hpReads === 0) return first;
  const prep = prepReads === 0 ? lastPrep : undefined;
  const start = cfg.target.startHealthPct;
  const max = cfg.target.maxHealth;
  const floor = cfg.target.undying ? 1 / max : 0;
  const end = Math.max(floor, start - first.total / max);
  // When each row's damage lands: an ability's at its casts, attacks at theirs, the rest spread
  // over the combo.
  const w = first.window;
  const hits: [number, number][] = [];
  const casts = Object.values(w.castTimes ?? {}).flatMap((ts) => ts ?? []);
  let spread = 0;
  for (const r of first.breakdown) {
    if (r.type === 'heal' || r.type === 'shield' || r.nearby) continue;
    // Rows of effects without an ability: with attacks (on-hits) or with casts (procs on ability hits).
    const how = first.timing?.get(r);
    const times =
      r.source === 'Basic Attack'
        ? w.autoTimes
        : how === 'attack'
          ? w.attackTimes
          : r.slot && r.slot !== 'P'
            ? w.castTimes?.[r.slot as AbilitySlot]
            : how === 'cast'
              ? casts
              : undefined;
    if (times?.length) for (const t of times) hits.push([t + 0.25, r.total / times.length]);
    else spread += r.total;
  }
  hits.sort((a, b) => a[0] - b[0]);
  const at = (t: number) => {
    let dealt = w.duration > 0 ? (spread * Math.min(1, Math.max(0, t / w.duration))) : 0;
    for (const [ht, d] of hits) if (ht <= t) dealt += d;
    return Math.max(floor, start - dealt / max);
  };
  return evaluateOnce(cfg, mode, { start, end, duration: w.duration, at }, prep);
}

/** The window and averaged sheet of the last pass, and the health reads made building them. */
let lastPrep: { w: AnalyticWindow; sheet: StatSheet } | undefined;
let prepReads = 0;

/** The target's health over a combo, from `start` to `end` (fractions of max). */
interface HealthPath {
  start: number;
  end: number;
  duration: number;
  /** Health at a time into the combo. */
  at(t: number): number;
}

function evaluateOnce(
  cfg: SimConfig,
  mode: { dps: ActionId[] } | { combo: ActionId[] },
  hp?: HealthPath,
  prep?: { w: AnalyticWindow; sheet: StatSheet },
): AnalyticResult {
  let w: AnalyticWindow;
  let sheet: StatSheet;
  if (prep) ({ w, sheet } = prep);
  else {
    meleeNow = undefined;
    meleeShareNow = undefined;
    // Average stats over the fight (buff uptimes), from the counts at the starting sheet; then the
    // counts again at the averaged sheet.
    const w0 = windowOf(cfg, cfg.sheet, mode);
    // Form swappers: items and runes see the form most attacks are made in.
    const melee = cfg.kit.effect.analytic?.meleeShare;
    if (melee) {
      meleeShareNow = Math.min(1, Math.max(0, melee(context(cfg, cfg.sheet, cfg.kit.effect.id, 'dps' in mode, undefined, hp), w0)));
      meleeNow = meleeShareNow >= 0.5;
    }
    const mods: Modifier[] = [];
    for (const e of cfg.effects) if (e.analytic?.stats) mods.push(...e.analytic.stats(context(cfg, cfg.sheet, e.id, 'dps' in mode, undefined, hp), w0));
    sheet = mods.length ? cfg.resolver!.resolve(mods) : cfg.sheet;
    // Again at the averaged sheet, or for periods that read the first estimate.
    w = mods.length || SLOTS.some((a) => cfg.kit.abilities[a].analytic?.period) ? windowOf(cfg, sheet, mode, w0) : w0;
    lastPrep = { w, sheet };
    prepReads = hpReads;
  }
  const { castsBySlot, duration } = w;
  // Each effect reads its own options; the kit's abilities read the kit's. Once resists and amps
  // are known, contexts carry the post-mitigation multipliers.
  let resolved: Record<DamageType, number> | undefined;
  // One context per effect (made again once resists and amps are known).
  const contexts = new Map<string, AnalyticContext>();
  const ctxOf = (e: Effect) => {
    let c = contexts.get(e.id);
    if (!c) contexts.set(e.id, (c = context(cfg, sheet, e.id, 'dps' in mode, resolved, hp)));
    return c;
  };
  const s = sheet.total;

  // Resists after shred and our penetration, and amplifiers: the same rules as the simulation.
  let flat = { physical: 0, magic: 0 };
  let pct = { physical: 0, magic: 0 };
  const amp: Record<DamageType, number> = { physical: 1, magic: 1, true: 1 };
  let abilityAmp = 1;
  let basicAmp = 1;
  let ultAmp = 1;
  let ultAoeAmp = 1;
  for (const e of cfg.effects) {
    const a = e.analytic;
    if (!a) continue;
    for (const type of ['physical', 'magic'] as const) {
      const r = a.shred?.(ctxOf(e), type, w);
      if (!r) continue;
      flat = { ...flat, [type]: flat[type] + (r.flat ?? 0) };
      pct = { ...pct, [type]: 1 - (1 - pct[type]) * (1 - (r.pct ?? 0)) };
    }
    const m = a.amp?.(ctxOf(e), w);
    if (m) {
      for (const type of TYPES) amp[type] *= 1 + (m.all ?? 0) + (m[type] ?? 0);
      if (m.ability) abilityAmp *= 1 + m.ability;
      if (m.basic) basicAmp *= 1 + m.basic;
      if (m.R) ultAmp *= 1 + m.R;
      if (m.Raoe) ultAoeAmp *= 1 + m.Raoe;
    }
  }
  contexts.clear();
  const mult: Record<DamageType, number> = (resolved = {
    physical: amp.physical * resistMultiplier(effectiveResistOf(cfg.target.armor, flat.physical, pct.physical, s.armorPenPct / 100, s.lethality)),
    magic: amp.magic * resistMultiplier(effectiveResistOf(cfg.target.mr, flat.magic, pct.magic, s.magicPenPct / 100, s.magicPenFlat)),
    true: amp.true,
  });

  // Damage rows, post-mitigation; area damage also hits the nearby enemies (rows marked nearby).
  const nearby = cfg.nearbyEnemies ?? 0;
  const map = new Map<string, BreakdownRow>();
  const timing = new Map<BreakdownRow, 'attack' | 'cast'>();
  const restores: BreakdownRow[] = [];
  const restoreAmps = cfg.effects.filter((e) => e.analytic?.restoreAmp);
  let damage = 0;
  let onHitDamage = 0;
  let onHitExtra = 0;
  let abilityDamage = 0;
  const rawByType: Record<DamageType, number> = { physical: 0, magic: 0, true: 0 };
  let nearbyDamage = 0;
  const rows: Rows = {
    add(source, effectId, slot, amounts, count, flags = {}) {
      const k0 = (slot && slot !== 'P' ? abilityAmp : 1) * (flags.basic ? basicAmp : 1) * (slot === 'R' ? (flags.aoe ? ultAoeAmp : ultAmp) : 1);
      for (const type of TYPES) {
        const raw = (amounts[type] ?? 0) * k0;
        if (!(raw > 0)) continue;
        const add = (key: string, k: number, isNearby: boolean) => {
          let row = map.get(key);
          if (!row) {
            map.set(key, (row = { source, effectId, type, slot, total: 0, raw: 0, count: 0, ...(isNearby ? { nearby: true } : {}) }));
            // Items and runes: with attacks if on-hit, else with casts; a kit passive's on-hits with attacks.
            if (!slot) timing.set(row, flags.onHit || flags.basic ? 'attack' : 'cast');
            else if ((slot === 'P' || flags.passive) && (flags.onHit || flags.basic)) timing.set(row, 'attack');
          }
          row.raw += raw * k;
          row.total += raw * k * mult[type];
          row.count += count * k;
        };
        add(`${source}\u0000${type}`, 1, false);
        damage += raw * mult[type];
        rawByType[type] += raw;
        if (slot && slot !== 'P') abilityDamage += raw * mult[type];
        // Life steal: attacks and on-hit effects (as the simulation). Effects repeating on-hits
        // (Phantom Hit, Dusk and Dawn) see on-hit effects only, not attack damage.
        if (flags.onHit || flags.basic) onHitDamage += raw * mult[type];
        if (flags.onHit && !flags.basic && source !== 'Basic Attack') onHitExtra += raw * mult[type];
        if (flags.aoe && nearby > 0) {
          add(`nearby\u0000${source}\u0000${type}`, nearby, true);
          nearbyDamage += nearby * raw * mult[type];
        }
      }
    },
    parts(d, source, effectId, slot, n, flags) {
      if (!Array.isArray(d)) return rows.add(source, effectId, slot, scale(d, n), n, flags);
      for (const p of d)
        // A kit passive's row labelled for an ability ("Q · …") belongs to that ability.
        rows.add(p.source ?? source, effectId, slot === 'P' ? (/^([QWER]) · /.exec(p.source ?? '')?.[1] ?? slot) : slot, scale(p, n), n, {
          onHit: p.onHit ?? flags.onHit,
          aoe: p.aoe ?? flags.aoe,
          basic: p.basic ?? flags.basic,
          passive: slot === 'P',
        });
    },
    restore(r, fallbackSource, effectId, slot, count) {
      if (!(r.amount > 0)) return;
      let v = r.amount;
      if (r.power !== false) v *= 1 + s.healShieldPower / 100;
      for (const e of restoreAmps) v *= 1 + e.analytic!.restoreAmp!(ctxOf(e), r.type, !!r.ally, w, slot);
      if (!r.ally) v *= 1 + s.shieldReceived / 100;
      restores.push({ source: r.source ?? fallbackSource, effectId, type: r.type, slot, total: v, raw: v, count, ally: r.ally, inEhp: r.inEhp });
    },
  };
  const kctx = ctxOf(cfg.kit.effect);
  if (w.autos > 0) {
    const per = cfg.kit.effect.analytic?.autoAttack?.(kctx, w) ?? s.ad * critFactor(sheet);
    const label = typeof per === 'number' ? 'Basic Attack' : (per.source ?? 'Basic Attack');
    rows.add(label, cfg.kit.effect.id, undefined, scale(typeof per === 'number' ? { physical: per } : per, w.autos), w.autos, { onHit: true, basic: true });
  }
  for (const slot of SLOTS) {
    const n = castsBySlot[slot];
    if (!n) continue;
    const ab = cfg.kit.abilities[slot];
    const an = ab.analytic!;
    const name = `${slot} · ${ab.name}`;
    rows.parts(an.damage(cfg.ranks[slot], kctx, w), name, cfg.kit.effect.id, slot, n, { aoe: an.aoe });
    for (const r of an.restore?.(cfg.ranks[slot], kctx, w) ?? []) rows.restore({ ...r, amount: r.amount * n }, name, cfg.kit.effect.id, slot, n);
  }
  // Effects reacting to the damage dealt (Stormsurge) come last and see it.
  for (const late of [false, true]) {
    const dealt = damage;
    const dealtOnHit = onHitExtra;
    const allyRestores = { heal: 0, shield: 0, count: 0 };
    const selfShields = { amount: 0, count: 0 };
    for (const r of restores)
      if (r.ally) {
        allyRestores[r.type as 'heal' | 'shield'] += r.total;
        allyRestores.count += r.count;
      } else if (r.type === 'shield') {
        selfShields.amount += r.total;
        selfShields.count += r.count;
      }
    for (const e of cfg.effects) {
      const a = e.analytic;
      if (!a || !!a.late !== late) continue;
      const name = e.kind === 'kit' ? 'Passive' : e.name;
      const slot = e.kind === 'kit' ? 'P' : undefined;
      // (Copies keep the health getters lazy: reading them marks a health-dependent formula.)
      const c = late ? Object.assign(Object.create(ctxOf(e)) as AnalyticContext, { dealt, dealtOnHit, allyRestores, selfShields, dealtAbility: abilityDamage, dealtRaw: { ...rawByType } }) : ctxOf(e);
      // Items and runes of a form swapper: melee and ranged values by the share of attacks in each.
      const m = meleeShareNow;
      const forms: [AnalyticContext, number][] =
        e.kind !== 'kit' && m !== undefined && m > 0 && m < 1
          ? [
              [Object.assign(Object.create(c) as AnalyticContext, { isMelee: true }), m],
              [Object.assign(Object.create(c) as AnalyticContext, { isMelee: false }), 1 - m],
            ]
          : [[c, 1]];
      for (const [fc, k] of forms) {
        const d = a.damage?.(fc, w);
        if (d) rows.parts(d, name, e.id, slot, k, { onHit: a.onHit, aoe: a.aoe, basic: a.basic });
        for (const r of a.restore?.(fc, w) ?? []) rows.restore(k === 1 ? r : { ...r, amount: r.amount * k }, name, e.id, slot, k);
      }
    }
  }
  // Life steal heals from attacks and on-hits, omnivamp from all damage (nearby enemies too).
  if (s.lifeSteal > 0) rows.restore({ type: 'heal', amount: (onHitDamage * s.lifeSteal) / 100, source: 'Life steal', power: false }, 'Life steal', 'stat:lifeSteal', undefined, 1);
  if (s.omnivamp > 0) rows.restore({ type: 'heal', amount: ((damage + nearbyDamage) * s.omnivamp) / 100, source: 'Omnivamp', power: false }, 'Omnivamp', 'stat:omnivamp', undefined, 1);

  const rank = (r: BreakdownRow) => (r.type === 'heal' || r.type === 'shield' ? 2 : r.nearby ? 1 : 0);
  const breakdown = [...map.values(), ...restores].filter((r) => r.total > 1e-9).sort((x, y) => rank(x) - rank(y) || y.total - x.total);
  const dps = 'dps' in mode;
  const result: AnalyticResult = {
    total: damage,
    duration: dps ? 1 : duration,
    dps: dps ? damage : duration > 0 ? damage / duration : 0,
    breakdown,
    timeline: [],
    notes: [],
    window: w,
    timing,
  };
  // Cooldowns after haste and cooldown effects (items: after item haste).
  result.cooldownOf = (a) => {
    if (a === 'AA') return 0;
    if (isItemAction(a)) {
      const act = cfg.effects.find((e) => e.id === a)?.active;
      return act ? (act.cooldown * 100) / (100 + s.itemHaste) : 0;
    }
    return cfg.ranks[a] > 0 ? cooldown(cfg, ctxOf(cfg.kit.effect), a) : 0;
  };
  return result;
}

/** An analytic result, with the counts it was computed from. */
export type AnalyticResult = SimResult & {
  window: AnalyticWindow;
  /** Rows without an ability's times that land with attacks (on-hits) or with casts (procs). */
  timing?: Map<BreakdownRow, 'attack' | 'cast'>;
};

/**
 * Out of mana in closed form: the DPS rotation spends mana at its cast rates while it
 * regenerates; it runs out after pool ÷ (spending − regeneration), at most `cap` seconds.
 */
export function analyticOom(
  cfg: SimConfig,
  priority: ActionId[],
  mana: { max: number; regen: number; costs: Partial<Record<AbilitySlot, number[]>> },
  cap = 180,
): SimResult & { outOfMana: boolean } {
  const r = analyticEvaluate(cfg, { dps: priority }) as AnalyticResult;
  let spend = 0;
  for (const slot of SLOTS) spend += (r.window.castsBySlot[slot] ?? 0) * (mana.costs[slot]?.[cfg.ranks[slot] - 1] ?? 0);
  const net = spend - mana.regen;
  const time = net > 0 ? Math.min(cap, mana.max / net) : cap;
  return {
    total: r.total * time,
    duration: time,
    dps: r.total,
    breakdown: r.breakdown.map((row) => ({ ...row, total: row.total * time, raw: row.raw * time, count: row.count * time })),
    timeline: [],
    notes: [],
    outOfMana: net > 0 && mana.max / net < cap,
  };
}

const scale = (d: DamageAmounts, k: number): DamageAmounts => ({
  physical: (d.physical ?? 0) * k,
  magic: (d.magic ?? 0) * k,
  true: (d.true ?? 0) * k,
});

/** Reads of the target's health by formulas (a combo's second pass is needed only if any). */
let hpReads = 0;
/** A form swapper's majority form for this evaluation (melee or not), if it reports one. */
let meleeNow: boolean | undefined;
let meleeShareNow: number | undefined;

function context(cfg: SimConfig, sheet: StatSheet, effectId: string, dps: boolean, mult?: Record<DamageType, number>, hp?: HealthPath): AnalyticContext {
  const respawn = dps && cfg.setting('dpsTargetHealth') !== 'frozen';
  const start = hp?.start ?? cfg.target.startHealthPct;
  const end = hp?.end ?? start;
  const base = {
    sheet,
    target: cfg.target,
    level: sheet.level,
    isMelee: meleeNow ?? cfg.isMelee,
    rank: (slot: AbilitySlot) => cfg.ranks[slot],
    opt: <T,>(optionId: string) => cfg.opt(effectId, optionId) as T,
    setting: <T,>(id: string) => cfg.setting(id) as T,
    mult: (type: DamageType) => mult?.[type] ?? 1,
    dealt: 0,
    dealtOnHit: 0,
    dealtAbility: 0,
    dealtRaw: { physical: 0, magic: 0, true: 0 },
    allyRestores: { heal: 0, shield: 0, count: 0 },
    selfShields: { amount: 0, count: 0 },
  };
  // DPS: the target respawns (health cycles from full to 0) unless frozen: plain values.
  if (dps)
    return {
      ...base,
      targetHp: respawn ? 0.5 : start,
      targetHpEnd: respawn ? 0.5 : start,
      targetHpAt: () => (respawn ? 0.5 : start),
      targetBelow: (f: number) => (respawn ? f : start <= f ? 1 : 0),
    };
  // Combos start at the set health and fall along the path; reads are counted (see hpReads).
  return {
    ...base,
    get targetHp() {
      hpReads++;
      return (start + end) / 2;
    },
    get targetHpEnd() {
      hpReads++;
      return end;
    },
    targetHpAt: (t: number) => (hpReads++, hp ? hp.at(t) : start),
    // Health falls linearly from start to end: the share of the way spent below f.
    targetBelow: (f: number) => (hpReads++, start <= f ? 1 : end >= f ? 0 : (f - end) / (start - end)),
  };
}

/** An ability's average cooldown after haste. */
function cooldown(cfg: SimConfig, ctx: AnalyticContext, slot: AbilitySlot, baseOverride?: number) {
  const ab = cfg.kit.abilities[slot];
  const rank = cfg.ranks[slot];
  const base = baseOverride ?? ab.analytic?.cooldown?.(rank, ctx) ?? ab.cooldown(rank, ctx.sheet);
  const s = ctx.sheet.total;
  const ult = slot === 'R' && !cfg.kit.ranks?.ultIsBasic;
  const cd = ab.noHaste ? base : (base * 100) / (100 + s.abilityHaste + (ult ? s.ultimateHaste : s.basicAbilityHaste));
  let rate = 1;
  for (const e of cfg.effects)
    if (e.analytic?.cooldownRate) {
      // (A combo's context keeps its health getters lazy: a prototype copy, not a spread.)
      const c = Object.getOwnPropertyDescriptor(ctx, 'targetHp')?.get ? (Object.create(ctx) as AnalyticContext) : { ...ctx };
      c.opt = (id) => cfg.opt(e.id, id) as never;
      rate *= e.analytic.cooldownRate(c, slot, !!ab.analytic?.immobilize, cd);
    }
  return cd / rate;
}

export type { Effect };

/**
 * In a combo, the share of a slot's casts that no attack follows (before its next cast): the
 * simulation still counts an empowered attack that never comes, once. None in a rotation.
 */
export function unfollowed(w: AnalyticWindow, slot: AbilitySlot) {
  const ts = w.castTimes?.[slot];
  if (!ts?.length) return 0;
  const autos = w.autoTimes ?? [];
  return ts.filter((t, i) => !autos.some((a) => a >= t && a < (ts[i + 1] ?? Infinity))).length / ts.length;
}

/**
 * Share of a window's damage under a buff lasting `lasts` from each of `from` (cast times): in a
 * combo, the share of its hits (attacks, and casts 0.25 s in) landing inside; in a rotation, the
 * buff's uptime at `n` uses.
 */
export function hitShare(w: AnalyticWindow, from: readonly number[] | undefined, lasts: number, n = from?.length ?? 0) {
  if (!w.castTimes) return uptime(n, w, lasts);
  if (!from?.length) return 0;
  const hits = [...(w.attackTimes ?? w.autoTimes ?? []), ...Object.values(w.castTimes).flatMap((ts) => (ts ?? []).map((t) => t + 0.25))];
  if (!hits.length) return 0;
  return hits.filter((t) => from.some((b) => t >= b && t <= b + lasts)).length / hits.length;
}

/**
 * Share of a combo's attacks made in the form toggled by `swaps` (cast times), starting in it or
 * not; undefined in a rotation.
 */
export function formShare(w: AnalyticWindow, startsIn: boolean, swaps: readonly number[] | undefined) {
  const ts = w.attackTimes ?? w.autoTimes;
  if (!w.castTimes || !ts) return undefined;
  if (!ts.length) return startsIn ? 1 : 0;
  return ts.filter((t) => startsIn !== ((swaps ?? []).filter((r) => r <= t).length % 2 === 1)).length / ts.length;
}

/** When a combo's basic attacks hit (after windup and travel), in order. */
export function autoHits(w: AnalyticWindow) {
  const autos = new Set(w.autoTimes ?? []);
  const hits = (w.attackTimes ?? []).flatMap((t, i) => {
    const h = w.attackHits?.[i] ?? t;
    // (A strike hits at its start; an attack after its windup.)
    return autos.has(t) && (h > t || !w.attackHits) ? [h] : [];
  });
  return hits.length || !w.autoTimes ? hits : [...w.autoTimes];
}

/** Adds strikes ([start, on-hit effectiveness, hit]) to a combo's attack timeline. */
export function addStrikes(w: AnalyticWindow, strikes: [number, number, number][]) {
  if (!w.attackTimes || !strikes.length) return;
  const all: [number, number, number][] = w.attackTimes.map((t, i) => [t, w.attackWeights?.[i] ?? 1, w.attackHits?.[i] ?? t]);
  all.push(...strikes);
  all.sort((x, y) => x[0] - y[0]);
  w.attackTimes = all.map((x) => x[0]);
  w.attackWeights = all.map((x) => x[1]);
  w.attackHits = all.map((x) => x[2]);
}

/** Share of the window an effect lasting `lasts` after each of `events` is up (0–1). */
export function uptime(events: number, w: AnalyticWindow, lasts: number) {
  return w.duration > 0 ? Math.min(1, covered(events, w, lasts) / w.duration) : 0;
}

/**
 * Attacks empowered by "your next attack after <event>": events between two attacks arm only one.
 * In steady state, with events at random times, an attack is empowered when at least one event
 * came since the previous attack: attacks × (1 − e^(−events/attacks)). A combo: one per event.
 */
export function nextAttacks(events: number, w: AnalyticWindow, attacks = w.autos) {
  if (!(events > 0) || !(attacks > 0)) return 0;
  if (w.fresh) return Math.min(attacks, events);
  return attacks * (1 - Math.exp(-events / attacks));
}

/**
 * Share of `times` falling within `[t + delay, t + delay + lasts]` of some `by` time (a combo's
 * timeline: e.g. which fangs land on a poisoned target).
 */
export function timesCovered(times: readonly number[] | undefined, by: readonly number[], lasts: number, delay = 0) {
  if (!times?.length) return 0;
  let n = 0;
  for (const t of times) if (by.some((b) => t >= b + delay - 1e-9 && t <= b + delay + lasts + 1e-9)) n++;
  return n / times.length;
}

/**
 * Procs of an attack-triggered effect with an internal cooldown: in a combo, from the timeline's
 * attack times (each proc waits `icd` from the last); in a rotation, `procs` over the attacks.
 */
export function attackProcs(w: AnalyticWindow, icd: number, charged = true, n = w.attacks) {
  const times = w.attackTimes ?? w.autoTimes;
  if (!w.fresh || !times) return procs(n, w, icd, charged);
  // Each proc at the effectiveness of the attack that triggers it.
  let ready = charged ? -Infinity : icd;
  let count = 0;
  times.forEach((t, i) => {
    if (t >= ready - 1e-9) {
      count += w.attackWeights?.[i] ?? 1;
      ready = t + icd;
    }
  });
  return Math.min(n, count);
}
