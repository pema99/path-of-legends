import { effectiveResistOf, expectedCritMultiplier, resistMultiplier } from './damage';
import { resolveSheet } from './stats';
import {
  attacksPerSecond,
  type AbilityDef,
  type AbilitySlot,
  type ActionId,
  type AttackHit,
  type CCKind,
  type ChampionKit,
  type DamageInstance,
  type DealtDamage,
  type Effect,
  type Modifier,
  type OptionValue,
  type SimApi,
  type SimHooks,
  type SimStateKey,
  type StatSheet,
  type TargetProfile,
  type TargetState,
} from './types';

export interface SimConfig {
  /** Level-only sheet (before any modifiers). */
  startSheet: StatSheet;
  /** Static modifiers from items/runes/kit (already resolved into `sheet`). */
  staticMods: Modifier[];
  sheet: StatSheet;
  kit: ChampionKit;
  ranks: Record<AbilitySlot, number>;
  effects: Effect[];
  target: TargetProfile;
  isMelee: boolean;
  /** Fraction of the attack timer spent winding up (attack cast time / total time). */
  windupFraction: number;
  /**
   * Start the clock mid-combat (seconds). In-combat ramps (Liandry's, Riftmaker) read
   * combat time, so a large value means "already fully ramped". Default 0.
   */
  startTime?: number;
  /** Cast abilities even if their cast condition (e.g. Devour's stacks) isn't met. */
  ignoreCastConditions?: boolean;
  /** Don't run periodic effects (immolates etc.). */
  noPeriodic?: boolean;
  opt(effectId: string, optionId: string): OptionValue;
  setting(id: string): OptionValue;
}

export interface BreakdownRow {
  source: string;
  effectId: string;
  type: DealtDamage['type'];
  slot?: string;
  total: number;
  raw: number;
  count: number;
}

export interface SimResult {
  total: number;
  duration: number;
  dps: number;
  breakdown: BreakdownRow[];
  timeline: { t: number; action: string }[];
  notes: string[];
}

// ------------------------------------------------------------ event queue

type EventKind = 'hit' | 'dot' | 'periodic';
interface SimEvent {
  t: number;
  seq: number;
  kind: EventKind;
  fn: () => void;
}

/** Events run in time order; simultaneous events in the order they were scheduled. */
const runsBefore = (a: SimEvent, b: SimEvent) => a.t < b.t || (a.t === b.t && a.seq < b.seq);

/** Binary min-heap of scheduled events, ordered by `runsBefore`. */
class EventQueue {
  private heap: SimEvent[] = [];

  get size() {
    return this.heap.length;
  }
  /** The next event to run (undefined if empty). */
  peek(): SimEvent | undefined {
    return this.heap[0];
  }
  push(ev: SimEvent) {
    const h = this.heap;
    let i = h.length;
    h.push(ev);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!runsBefore(ev, h[parent])) break;
      h[i] = h[parent];
      i = parent;
    }
    h[i] = ev;
  }
  pop(): SimEvent {
    const h = this.heap;
    const top = h[0];
    const last = h.pop()!;
    if (h.length) this.siftDown(0, last);
    return top;
  }
  /** Earliest event of a kind (linear scan; only used at the end of a combo). */
  earliestOfKind(kind: EventKind): SimEvent | undefined {
    let best: SimEvent | undefined;
    for (const ev of this.heap) if (ev.kind === kind && (!best || runsBefore(ev, best))) best = ev;
    return best;
  }
  /** Drop all events of a kind. */
  removeKind(kind: EventKind) {
    this.heap = this.heap.filter((e) => e.kind !== kind);
    for (let i = (this.heap.length >> 1) - 1; i >= 0; i--) this.siftDown(i, this.heap[i]);
  }
  clear() {
    this.heap = [];
  }
  private siftDown(i: number, ev: SimEvent) {
    const h = this.heap;
    const n = h.length;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= n) break;
      if (child + 1 < n && runsBefore(h[child + 1], h[child])) child++;
      if (!runsBefore(h[child], ev)) break;
      h[i] = h[child];
      i = child;
    }
    h[i] = ev;
  }
}

// ------------------------------------------------------------ helpers

class Target implements TargetState {
  hp: number;
  readonly maxHp: number;
  untargetableUntil = -1;
  private stacks = new Map<string, { n: number; until: number }>();
  private debuffs = new Map<string, number>();
  constructor(
    readonly profile: TargetProfile,
    private clock: { readonly t: number },
  ) {
    this.maxHp = profile.maxHealth;
    this.hp = profile.maxHealth * profile.startHealthPct;
  }
  get targetable() {
    return this.clock.t >= this.untargetableUntil;
  }
  getStacks(key: string) {
    const s = this.stacks.get(key);
    return s && s.until >= this.clock.t ? s.n : 0;
  }
  addStacks(key: string, n: number, max: number, duration: number) {
    const next = Math.min(max, this.getStacks(key) + n);
    this.setStacks(key, next, duration);
    return next;
  }
  setStacks(key: string, n: number, duration: number) {
    const until = this.clock.t + duration;
    const s = this.stacks.get(key);
    if (s) {
      s.n = n;
      s.until = until;
    } else this.stacks.set(key, { n, until });
  }
  clearStacks(key: string) {
    // Expire in place rather than delete: stacks are usually re-applied soon after.
    const s = this.stacks.get(key);
    if (s) s.until = -Infinity;
  }
  setDebuff(key: string, duration: number) {
    this.debuffs.set(key, this.clock.t + duration);
  }
  hasDebuff(key: string) {
    return (this.debuffs.get(key) ?? -1) >= this.clock.t;
  }
}

class AttackHitCollector implements AttackHit {
  readonly onHits: DamageInstance[] = [];
  constructor(readonly isFirstAttack: boolean) {}
  addOnHit(inst: DamageInstance) {
    this.onHits.push(inst);
  }
}

/**
 * Per-source damage totals weighted by a Hann (sin²) taper over the open interval
 * (from, to). Hits are added as they happen, so no per-hit log is kept.
 */
class TaperedWindow {
  total = 0;
  readonly rows = new Map<string, BreakdownRow>();
  private readonly span: number;
  // Weight of the most recent hit time (an attack and its on-hits land together).
  private lastTime = NaN;
  private lastWeight = 0;
  constructor(
    readonly from: number,
    readonly to: number,
  ) {
    this.span = to - from;
  }
  add(inst: DamageInstance, final: number, time: number) {
    if (time <= this.from || time >= this.to) return;
    if (time !== this.lastTime) {
      const s = Math.sin((Math.PI * (time - this.from)) / this.span);
      this.lastWeight = s * s;
      this.lastTime = time;
    }
    const w = this.lastWeight;
    this.total += w * final;
    addToRow(this.rows, inst, w * final, w * inst.raw, w);
  }
  /** ∫ sin² over the span = span / 2: the window's effective duration. */
  get duration() {
    return this.span / 2;
  }
}

function addToRow(rows: Map<string, BreakdownRow>, inst: DamageInstance, total: number, raw: number, count: number) {
  let row = rows.get(inst.source);
  if (!row) {
    row = { source: inst.source, effectId: inst.effectId, type: inst.type, slot: inst.slot, total: 0, raw: 0, count: 0 };
    rows.set(inst.source, row);
  }
  row.total += total;
  row.raw += raw;
  row.count += count;
}

type TimelineEntry = SimResult['timeline'][number];

/**
 * Actions performed, in order. Recorded as parallel arrays (no object per action) and
 * expanded into `SimResult.timeline` entries only when the timeline is read: the
 * optimizer never reads it.
 */
class ActionLog {
  private times: number[] = [];
  private actions: string[] = [];
  private entries: TimelineEntry[] | undefined;
  record(t: number, action: string) {
    this.times.push(t);
    this.actions.push(action);
    this.entries = undefined;
  }
  toArray(): TimelineEntry[] {
    return (this.entries ??= this.times.map((t, i) => ({ t, action: this.actions[i] })));
  }
}

interface Buff {
  mods: Modifier[];
  until: number;
}

const sameModifiers = (a: Modifier[], b: Modifier[]) =>
  a.length === b.length &&
  a.every((m, i) => {
    const o = b[i];
    return m.stat === o.stat && m.op === o.op && m.value === o.value && m.stage === o.stage && m.kind === o.kind && m.source === o.source;
  });

const SLOTS: AbilitySlot[] = ['Q', 'W', 'E', 'R'];

/** An ability's definition, rank and cooldown bookkeeping for one simulation. */
interface AbilityState {
  readonly slot: AbilitySlot;
  readonly def: AbilityDef;
  readonly rank: number;
  readyAt: number;
  lastCastAt: number;
}

/** A combo/rotation step, resolved up front so the hot loop doesn't look abilities up by name. */
type Action = AbilityState | typeof BASIC_ATTACK;
const BASIC_ATTACK = { slot: 'AA' } as const;

// ------------------------------------------------------------ simulator

export class Simulator implements SimApi {
  t = 0;
  readonly target: Target;
  readonly isMelee: boolean;
  private queue = new EventQueue();
  private seq = 0;
  private horizon = Infinity;
  /** Periodic effects stop after this time (end of combat). */
  private combatEnd = Infinity;
  private dropDots = false;
  /** Steady-state mode: tapered totals over the measurement window. */
  private window: TaperedWindow | null = null;
  /** Effect state, indexed by `SimStateKey.slot`. */
  private states: (object | undefined)[] = [];
  private optCache = new Map<string, Map<string, OptionValue>>();
  private buffs = new Map<string, Buff>();
  private sheetCache: StatSheet;
  private sheetDirty = false;
  private nextBuffExpiry = Infinity;
  private abilities: Record<AbilitySlot, AbilityState>;
  private nextAttackAt = 0;
  private lockoutUntil = 0;
  private attacks = 0;
  private rows = new Map<string, BreakdownRow>();
  private totalDamage = 0;
  private actionLog = new ActionLog();
  readonly notes: string[] = [];
  // Hooks indexed by type, so hot paths don't scan every effect.
  private ampHooks: NonNullable<SimHooks['amp']>[];
  private resistHooks: NonNullable<SimHooks['resistReduction']>[];
  private damageHooks: NonNullable<SimHooks['onDamage']>[];
  private attackHooks: NonNullable<SimHooks['onAttack']>[];
  private castHooks: NonNullable<SimHooks['onCast']>[];
  private ccHooks: NonNullable<SimHooks['onCC']>[];
  private readonly landAttackFn = () => this.landAttack();

  constructor(private cfg: SimConfig) {
    this.t = cfg.startTime ?? 0;
    this.nextAttackAt = this.t;
    this.lockoutUntil = this.t;
    this.isMelee = cfg.isMelee;
    this.sheetCache = cfg.sheet;
    this.target = new Target(cfg.target, this);
    const ability = (slot: AbilitySlot): AbilityState => ({
      slot,
      def: cfg.kit.abilities[slot],
      rank: cfg.ranks[slot],
      readyAt: 0,
      lastCastAt: 0,
    });
    this.abilities = { Q: ability('Q'), W: ability('W'), E: ability('E'), R: ability('R') };
    const hooks = cfg.effects.map((e) => e.hooks).filter((h): h is SimHooks => !!h);
    this.ampHooks = hooks.flatMap((h) => (h.amp ? [h.amp] : []));
    this.resistHooks = hooks.flatMap((h) => (h.resistReduction ? [h.resistReduction] : []));
    this.damageHooks = hooks.flatMap((h) => (h.onDamage ? [h.onDamage] : []));
    this.attackHooks = hooks.flatMap((h) => (h.onAttack ? [h.onAttack] : []));
    this.castHooks = hooks.flatMap((h) => (h.onCast ? [h.onCast] : []));
    this.ccHooks = hooks.flatMap((h) => (h.onCC ? [h.onCC] : []));
    for (const e of cfg.effects) e.hooks?.init?.(this);
    for (const e of cfg.noPeriodic ? [] : cfg.effects) {
      const p = e.hooks?.periodic;
      if (!p) continue;
      const tick = () => {
        if (this.t > this.combatEnd + 1e-9) return;
        p.fn(this);
        this.push(p.interval, 'periodic', tick);
      };
      this.push(p.first ?? p.interval, 'periodic', tick);
    }
  }

  // ------------------------------------------------------------ SimApi

  get level() {
    return this.cfg.sheet.level;
  }
  get combatTime() {
    return this.t;
  }

  get sheet(): StatSheet {
    if (this.t > this.nextBuffExpiry) this.expireBuffs();
    if (this.sheetDirty) {
      const mods = [...this.cfg.staticMods];
      for (const b of this.buffs.values()) mods.push(...b.mods);
      this.sheetCache = this.buffs.size ? resolveSheet(this.cfg.startSheet, mods) : this.cfg.sheet;
      this.sheetDirty = false;
    }
    return this.sheetCache;
  }

  private expireBuffs() {
    let next = Infinity;
    for (const [id, b] of this.buffs) {
      if (b.until < this.t) {
        this.buffs.delete(id);
        this.sheetDirty = true;
      } else next = Math.min(next, b.until);
    }
    this.nextBuffExpiry = next;
  }

  setBuff(id: string, mods: Modifier[], duration: number) {
    const until = this.t + duration;
    const prev = this.buffs.get(id);
    // Refreshing a buff with the same modifiers only extends it: the sheet is unchanged.
    if (prev && sameModifiers(prev.mods, mods)) prev.until = until;
    else {
      this.buffs.set(id, { mods, until });
      this.sheetDirty = true;
    }
    this.nextBuffExpiry = Math.min(this.nextBuffExpiry, until);
  }
  clearBuff(id: string) {
    if (this.buffs.delete(id)) this.sheetDirty = true;
  }
  hasBuff(id: string) {
    const b = this.buffs.get(id);
    return !!b && b.until >= this.t;
  }

  opt<T extends OptionValue>(effectId: string, optionId: string): T {
    let byOption = this.optCache.get(effectId);
    if (!byOption) this.optCache.set(effectId, (byOption = new Map()));
    let v = byOption.get(optionId);
    if (v === undefined) byOption.set(optionId, (v = this.cfg.opt(effectId, optionId)));
    return v as T;
  }
  setting<T extends OptionValue>(id: string): T {
    return this.cfg.setting(id) as T;
  }
  state<T extends object>(key: SimStateKey<T>): T {
    let s = this.states[key.slot] as T | undefined;
    if (s === undefined) this.states[key.slot] = s = key.init(this);
    return s;
  }
  note(msg: string) {
    if (!this.notes.includes(msg)) this.notes.push(msg);
  }

  applyCC(kind: CCKind, duration: number) {
    this.target.setDebuff(kind, duration);
    for (const h of this.ccHooks) h(this, kind, duration);
  }

  rank(slot: AbilitySlot) {
    return this.cfg.ranks[slot];
  }
  /**
   * Cooldown of the most recent cast of an ability, after haste and any refunds
   * applied so far (e.g. Abyssal Dive hitting a champion).
   */
  effectiveCooldown(slot: AbilitySlot) {
    const ab = this.abilities[slot];
    return ab.readyAt - ab.lastCastAt;
  }

  /** Damage-per-attack timing: attacks per second right now. */
  attacksPerSecond() {
    return this.aps();
  }

  cooldownRemaining(slot: AbilitySlot) {
    return Math.max(0, this.abilities[slot].readyAt - this.t);
  }
  /** Reduce the remaining cooldown of an ability by a fraction of its *total* cooldown. */
  refundCooldown(slot: AbilitySlot, fractionOfTotal: number) {
    const ab = this.abilities[slot];
    const total = this.abilityCooldown(ab);
    ab.readyAt = Math.max(this.t, ab.readyAt - total * fractionOfTotal);
  }

  schedule(delay: number, fn: () => void, kind: EventKind | string = 'hit') {
    this.push(delay, kind === 'dot' || kind === 'periodic' ? kind : 'hit', fn);
  }

  deal(inst: DamageInstance): number {
    if (inst.raw <= 0) return 0;
    let amp = 1;
    for (const h of this.ampHooks) {
      const a = h(this, inst);
      if (a) amp *= 1 + a;
    }
    const mitigation = inst.type === 'true' ? 1 : this.mitigation(inst.type);
    const final = inst.raw * amp * mitigation;
    this.target.hp -= final;
    this.totalDamage += final;

    if (this.window) this.window.add(inst, final, this.t);
    // Combo mode: running per-source totals.
    else addToRow(this.rows, inst, final, inst.raw, 1);

    if (this.damageHooks.length) {
      const dealt: DealtDamage = {
        source: inst.source,
        effectId: inst.effectId,
        type: inst.type,
        raw: inst.raw,
        tags: inst.tags,
        slot: inst.slot,
        amp,
        mitigation,
        final,
        time: this.t,
      };
      for (const h of this.damageHooks) h(this, dealt);
    }
    return final;
  }

  // ------------------------------------------------------------ internals

  /** Resist multiplier for a damage type right now (target resists, reductions, our penetration). */
  private mitigation(type: 'physical' | 'magic') {
    const physical = type === 'physical';
    let flatRed = 0;
    let pctRed = 0;
    for (const h of this.resistHooks) {
      const r = h(this, type);
      if (r) {
        flatRed += r.flat ?? 0;
        pctRed += r.pct ?? 0;
      }
    }
    const s = this.sheet.total;
    const profile = this.target.profile;
    return resistMultiplier(
      physical
        ? effectiveResistOf(profile.armor, flatRed, pctRed, s.armorPenPct / 100, s.lethality)
        : effectiveResistOf(profile.mr, flatRed, pctRed, s.magicPenPct / 100, s.magicPenFlat),
    );
  }

  private push(delay: number, kind: EventKind, fn: () => void) {
    const t = this.t + delay;
    if (t > this.horizon + 1e-9) return;
    if (kind === 'periodic' && t > this.combatEnd + 1e-9) return;
    this.queue.push({ t, seq: this.seq++, kind, fn });
  }

  private advanceTo(time: number) {
    const limit = time + 1e-9;
    for (let ev = this.queue.peek(); ev && ev.t <= limit; ev = this.queue.peek()) {
      this.queue.pop();
      if (ev.kind === 'dot' && this.dropDots && ev.t > this.combatEnd + 1e-9) continue;
      if (ev.t > this.t) this.t = ev.t;
      ev.fn();
    }
    if (time > this.t) this.t = time;
  }

  private abilityCooldown(ab: AbilityState) {
    const haste = this.sheet.total.abilityHaste;
    return (ab.def.cooldown(ab.rank) * 100) / (100 + haste);
  }

  private action(a: ActionId): Action {
    return a === 'AA' ? BASIC_ATTACK : this.abilities[a];
  }

  private aps() {
    return attacksPerSecond(this.sheet);
  }

  /** Why an action can't be performed right now (or null if it can). */
  private blocked(a: Action): 'rank' | 'cast' | 'wait' | null {
    if (a.slot === 'AA') {
      if (!this.target.targetable || this.t + 1e-9 < this.nextAttackAt) return 'wait';
      return null;
    }
    if (a.rank <= 0) return 'rank';
    if (this.t + 1e-9 < a.readyAt) return 'wait';
    const def = a.def;
    if (def.targetsEnemy && !this.target.targetable) return 'wait';
    if (def.canCast && !this.cfg.ignoreCastConditions && !def.canCast(this, a.rank)) return 'cast';
    return null;
  }

  private perform(a: Action) {
    this.actionLog.record(this.t, a.slot);
    if (a.slot === 'AA') {
      const aps = this.aps();
      const windup = this.cfg.windupFraction / aps;
      this.nextAttackAt = this.t + 1 / aps;
      this.lockoutUntil = this.t + windup;
      this.push(windup, 'hit', this.landAttackFn);
      return;
    }
    a.readyAt = this.t + this.abilityCooldown(a);
    a.lastCastAt = this.t;
    this.lockoutUntil = this.t + a.def.lockout(a.rank);
    a.def.cast(this, a.rank);
    for (const h of this.castHooks) h(this, a.slot);
  }

  private landAttack() {
    if (!this.target.targetable) return;
    const s = this.sheet.total;
    const hit = new AttackHitCollector(this.attacks === 0);
    this.attacks++;
    for (const h of this.attackHooks) h(this, hit);
    this.deal({
      source: 'Basic Attack',
      effectId: 'basic',
      type: 'physical',
      raw: s.ad * expectedCritMultiplier(s.critChance, s.critDamage),
      tags: BASIC_TAGS,
    });
    for (const i of hit.onHits) this.deal(i);
  }

  private nextInterestingTime(candidates: Action[]) {
    let next = Infinity;
    for (const a of candidates) {
      if (a.slot === 'AA') next = Math.min(next, this.nextAttackAt);
      else if (a.rank > 0) next = Math.min(next, a.readyAt);
    }
    if (!this.target.targetable) next = Math.min(next, this.target.untargetableUntil);
    const ev = this.queue.peek();
    if (ev) next = Math.min(next, ev.t);
    next = Math.min(next, this.lockoutUntil > this.t ? this.lockoutUntil : Infinity);
    // Nothing scheduled ahead (e.g. an ability is ready but its cast condition isn't met): poll.
    return next > this.t + 1e-9 ? next : this.t + 0.05;
  }

  private result(duration: number): SimResult {
    const actions = this.actionLog;
    const breakdown = [...this.rows.values()].sort((a, b) => b.total - a.total);
    return {
      total: this.totalDamage,
      duration,
      dps: duration > 0 ? this.totalDamage / duration : 0,
      breakdown,
      get timeline() {
        return actions.toArray();
      },
      notes: this.notes,
    };
  }

  // ------------------------------------------------------------ modes

  /** Execute a fixed sequence of actions once. */
  runCombo(actions: ActionId[], opts: { dotTail: boolean; maxWait?: number }): SimResult {
    const maxWait = opts.maxWait ?? 30;
    for (const id of actions) {
      const a = this.action(id);
      const giveUpAt = this.t + maxWait;
      for (;;) {
        if (this.t < this.lockoutUntil) {
          this.advanceTo(this.lockoutUntil);
          continue;
        }
        const why = this.blocked(a);
        if (why === null) {
          this.perform(a);
          break;
        }
        if (why === 'rank') {
          this.note(`${id} skipped: ability has no ranks.`);
          break;
        }
        if (why === 'cast') {
          this.note(`${id} skipped: cast condition not met at that point in the combo.`);
          break;
        }
        const next = this.nextInterestingTime([a]);
        if (next > giveUpAt) {
          this.note(`${id} skipped: not ready within ${maxWait}s.`);
          break;
        }
        this.advanceTo(next);
      }
    }
    // Let delayed hits (e.g. Regurgitate, W impact) resolve, along with anything before them.
    this.advanceTo(this.lockoutUntil);
    for (let hit = this.queue.earliestOfKind('hit'); hit; hit = this.queue.earliestOfKind('hit')) this.advanceTo(hit.t);
    this.combatEnd = this.t;
    const end = this.t;
    if (opts.dotTail) {
      this.queue.removeKind('periodic');
      this.advanceTo(Infinity);
    } else {
      this.dropDots = true;
      this.queue.clear();
    }
    return this.result(Math.max(end, 1e-6));
  }

  /**
   * Long-run ("in the limit") DPS of a priority rotation.
   *
   * Simulates past a short warm-up (so one-off openers like a pre-charged Heartsteel
   * don't count), then averages damage over a window with a Hann (sin²) taper.
   * The rotation is quasi-periodic (cooldowns of different lengths drift in and out of
   * phase); a hard-edged window is off by up to one partial cycle of every cooldown,
   * while a tapered window's edge error shrinks with the square of its length.
   * The window must also outlast the slow "beat" between the attack timer and ability
   * cooldowns (auto attacks fill gaps, so their rate drifts over ~200 s). Checked against
   * 3000 s runs: within ~1% (usually < 0.2%).
   */
  runSteadyState(priority: ActionId[], opts: { warmup?: number; minWindow?: number; maxHorizon?: number } = {}): SimResult {
    const warmup = opts.warmup ?? 5;
    const rotation = priority.map((a) => this.action(a));
    const abilities = rotation.filter((a): a is AbilityState => a.slot !== 'AA' && a.rank > 0);
    const maxCd = Math.max(0, ...abilities.map((a) => this.abilityCooldown(a)));
    // Long enough to span the slow beat between the attack timer and ability cooldowns
    // (~200 s in practice) and several cycles of the longest cooldown.
    const length = Math.min(opts.maxHorizon ?? 600, Math.max(opts.minWindow ?? 240, 4 * maxCd));
    const horizon = warmup + length;
    this.horizon = horizon;
    this.combatEnd = horizon;
    const window = (this.window = new TaperedWindow(warmup, horizon));

    let guard = 0;
    while (this.t < horizon && guard++ < 200_000) {
      if (this.t + 1e-9 < this.lockoutUntil) {
        this.advanceTo(Math.min(this.lockoutUntil, horizon));
        continue;
      }
      let chosen: Action | undefined;
      for (const a of rotation)
        if (this.blocked(a) === null) {
          chosen = a;
          break;
        }
      if (chosen) {
        this.perform(chosen);
        continue;
      }
      this.advanceTo(Math.min(this.nextInterestingTime(rotation), horizon));
    }
    this.advanceTo(horizon);

    const actions = this.actionLog;
    return {
      total: window.total,
      duration: window.duration,
      dps: window.total / window.duration,
      breakdown: [...window.rows.values()].sort((a, b) => b.total - a.total),
      get timeline() {
        return actions.toArray();
      },
      notes: this.notes,
    };
  }
}

const BASIC_TAGS: DamageInstance['tags'] = ['basic'];

export const ALL_SLOTS = SLOTS;
