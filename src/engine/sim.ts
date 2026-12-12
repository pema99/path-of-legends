import { effectiveResistOf, expectedCritMultiplier, resistMultiplier } from './damage';
import { resolveSheet, type SheetResolver } from './stats';
import {
  attacksPerSecond,
  type AbilityDef,
  type ActiveDef,
  type ItemActionId,
  type AbilitySlot,
  type ActionId,
  type AttackHit,
  type CCKind,
  type DamageType,
  isItemAction,
  type ChampionKit,
  type DamageInstance,
  type DealtDamage,
  type Effect,
  type Modifier,
  type OptionValue,
  type RecastDef,
  type RestoreOpts,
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
   * Windup modifier (wiki ChampionData, 8 champions): windup = base + (fraction / AS − base) ×
   * modifier, base being the windup at base attack speed. Missing: the windup scales fully.
   */
  windupModifier?: number;
  /** Windup at base attack speed (s), for windupModifier. */
  baseWindup?: number;
  /**
   * Ranged basic attacks: projectile flight time (attack range / missile speed, attacking at
   * max range), added after the windup while the champion is ranged.
   */
  attackTravel?: number;
  /**
   * Start the clock mid-combat (seconds). In-combat ramps (Liandry's, Riftmaker) read
   * combat time, so a large value means "already fully ramped". Default 0.
   */
  startTime?: number;
  /** Cast abilities even if their cast condition (e.g. Devour's stacks) isn't met. */
  ignoreCastConditions?: boolean;
  /** Don't run periodic effects (immolates etc.). */
  noPeriodic?: boolean;
  /**
   * Champion abilities are always off cooldown (lockouts still apply). Used by the Analytical
   * model's saturation probe to find how often item and rune effects can proc at most.
   */
  ignoreCooldowns?: boolean;
  /**
   * Buffed sheets remembered across simulations with the same start sheet and static
   * modifiers (one build: the Analytical model runs many short simulations).
   */
  sheetMemo?: SheetMemo;
  /** Resolves buffed sheets faster: made from `startSheet` and `staticMods` (see SheetResolver). */
  resolver?: SheetResolver;
  /** Enemies near the target: area damage (tagged `aoe`) hits each of them too (rows marked `nearby`). */
  nearbyEnemies?: number;
  /** Mana for `runUntilOom`: the pool, regeneration per second, and ability costs by rank. */
  mana?: { max: number; regen: number; costs: Partial<Record<AbilitySlot, number[]>> };
  opt(effectId: string, optionId: string): OptionValue;
  setting(id: string): OptionValue;
}

export interface BreakdownRow {
  source: string;
  effectId: string;
  /** Damage type, or a heal / shield (see `isRestore`). */
  type: DealtDamage['type'] | 'heal' | 'shield';
  slot?: string;
  total: number;
  raw: number;
  count: number;
  /** Heals and shields: on an ally. */
  ally?: boolean;
  /** Heals and shields already counted in eHP (left out of eHP with sustain). */
  inEhp?: boolean;
  /** Area damage to the other enemies nearby (not part of the target's damage totals). */
  nearby?: boolean;
}

/** Heal and shield rows (they share the breakdown with damage; damage totals skip them). */
export const isRestore = (r: Pick<BreakdownRow, 'type'>) => r.type === 'heal' || r.type === 'shield';

/** Rows that aren't damage to the target: heals, shields, and area damage to nearby enemies. */
export const isSideRow = (r: Pick<BreakdownRow, 'type' | 'nearby'>) => isRestore(r) || !!r.nearby;

/** A row's identity: its source, plus type and target for heals and shields (Grasp deals damage and heals). */
export const rowKey = (r: Pick<BreakdownRow, 'source' | 'type' | 'ally' | 'nearby'>) =>
  isRestore(r) ? `${r.type}${r.ally ? '>ally' : ''}\u0000${r.source}` : r.nearby ? `nearby\u0000${r.source}` : r.source;

/** Area damage dealt to the enemies near the target. */
export const nearbyTotal = (rows: BreakdownRow[]) => {
  let t = 0;
  for (const r of rows) if (r.nearby) t += r.total;
  return t;
};

/** Healing and shielding in a result, split by target. */
export function restoreTotals(rows: BreakdownRow[]) {
  const t = { selfHeal: 0, selfShield: 0, allyHeal: 0, allyShield: 0, sustain: 0 };
  for (const r of rows) {
    if (!isRestore(r)) continue;
    if (r.type === 'heal') t[r.ally ? 'allyHeal' : 'selfHeal'] += r.total;
    else t[r.ally ? 'allyShield' : 'selfShield'] += r.total;
    if (!r.ally && !r.inEhp) t.sustain += r.total;
  }
  return t;
}

export interface SimResult {
  total: number;
  duration: number;
  dps: number;
  breakdown: BreakdownRow[];
  timeline: { t: number; action: string }[];
  notes: string[];
  /** Combo runs: when each combo step was performed, null if it was skipped (aligned with the combo). */
  steps?: (number | null)[];
  /** Combo runs: an action's cooldown after its last cast (haste and refunds applied), 0 if never cast. */
  cooldownOf?(action: ActionId): number;
  /** Steady-state runs with `flatWindows`: totals over each (weight 1, fading out at the end). */
  flat?: { total: number; breakdown: BreakdownRow[] }[];
}

// ------------------------------------------------------------ event queue

type EventKind = 'hit' | 'dot' | 'periodic';
type EventFn = () => void;

/**
 * Scheduled events: a binary min-heap ordered by (time, scheduling order), so events run
 * in time order and simultaneous ones in the order they were scheduled. Stored as
 * parallel arrays, so scheduling an event allocates nothing beyond its callback. Each
 * event carries the cast it belongs to (0: none), so it needs no wrapper closure.
 */
class EventQueue {
  private times: number[] = [];
  private seqs: number[] = [];
  private kinds: EventKind[] = [];
  private casts: number[] = [];
  private fns: (EventFn | null)[] = [];
  private n = 0;
  private nextSeq = 0;

  get size() {
    return this.n;
  }
  /** Time of the next event (Infinity if there is none). */
  nextTime() {
    return this.n ? this.times[0] : Infinity;
  }
  /** Kind of the next event (queue must not be empty). */
  nextKind(): EventKind {
    return this.kinds[0];
  }
  /** Cast of the next event (queue must not be empty). */
  nextCast(): number {
    return this.casts[0];
  }

  push(t: number, kind: EventKind, cast: number, fn: EventFn) {
    const seq = this.nextSeq++;
    let i = this.n++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!this.runsBefore(t, seq, parent)) break;
      this.move(parent, i);
      i = parent;
    }
    this.place(i, t, seq, kind, cast, fn);
  }

  /** Remove the next event and return its callback (queue must not be empty). */
  pop(): EventFn {
    const fn = this.fns[0]!;
    const last = --this.n;
    if (last > 0) this.siftDown(0, this.times[last], this.seqs[last], this.kinds[last], this.casts[last], this.fns[last]!);
    this.fns[last] = null;
    return fn;
  }

  /** Time of the earliest event of a kind, if any (linear scan; only used at the end of a combo). */
  earliestOfKind(kind: EventKind): number | undefined {
    let best: number | undefined;
    for (let i = 0; i < this.n; i++) if (this.kinds[i] === kind && (best === undefined || this.times[i] < best)) best = this.times[i];
    return best;
  }

  /** Drop all events of a kind. */
  removeKind(kind: EventKind) {
    let kept = 0;
    for (let i = 0; i < this.n; i++) if (this.kinds[i] !== kind) this.move(i, kept++);
    for (let i = kept; i < this.n; i++) this.fns[i] = null;
    this.n = kept;
    for (let i = (kept >> 1) - 1; i >= 0; i--) this.siftDown(i, this.times[i], this.seqs[i], this.kinds[i], this.casts[i], this.fns[i]!);
  }

  clear() {
    for (let i = 0; i < this.n; i++) this.fns[i] = null;
    this.n = 0;
  }

  /** Does an event (t, seq) run before the one at index i? */
  private runsBefore(t: number, seq: number, i: number) {
    const ti = this.times[i];
    return t < ti || (t === ti && seq < this.seqs[i]);
  }
  private siftDown(i: number, t: number, seq: number, kind: EventKind, cast: number, fn: EventFn) {
    const n = this.n;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= n) break;
      if (child + 1 < n && this.runsBefore(this.times[child + 1], this.seqs[child + 1], child)) child++;
      if (this.runsBefore(t, seq, child)) break;
      this.move(child, i);
      i = child;
    }
    this.place(i, t, seq, kind, cast, fn);
  }
  private move(from: number, to: number) {
    this.place(to, this.times[from], this.seqs[from], this.kinds[from], this.casts[from], this.fns[from]!);
  }
  private place(i: number, t: number, seq: number, kind: EventKind, cast: number, fn: EventFn) {
    this.times[i] = t;
    this.seqs[i] = seq;
    this.kinds[i] = kind;
    this.casts[i] = cast;
    this.fns[i] = fn;
  }
}

// ------------------------------------------------------------ helpers

class Target implements TargetState {
  hp: number;
  /**
   * How damage changes health. 'deplete' (combos): health drops and may go negative, so
   * overkill counts. 'respawn' (DPS): at 0 health resets to full, so health-dependent
   * effects see a realistic spread of target health. Stacks and debuffs are kept: clearing
   * them on every kill makes the long-run rate never settle (it interacts with long
   * cooldowns such as R), and only the health distribution is what respawning is for.
   * 'frozen' (DPS): health stays at the configured starting value.
   */
  healthMode: 'deplete' | 'respawn' | 'frozen' = 'deplete';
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
  /** Apply post-mitigation damage according to the health mode. */
  takeDamage(amount: number) {
    if (this.healthMode === 'frozen') return;
    this.hp -= amount;
    // Respawn: back to full (a hit beyond max health wraps); otherwise health stops at 0 (1 if
    // undying), so missing-health effects and executes never read below an empty bar.
    if (this.healthMode === 'respawn') {
      if (this.hp <= 0) this.hp = this.maxHp + (this.hp % this.maxHp);
    } else if (this.profile.undying && this.hp < 1) this.hp = 1;
    else if (this.hp < 0) this.hp = 0;
  }
  getStacks(key: string) {
    const s = this.stacks.get(key);
    return s && s.until >= this.clock.t ? s.n : 0;
  }
  addStacks(key: string, n: number, max: number, duration: number) {
    const s = this.stacks.get(key);
    const t = this.clock.t;
    const next = Math.min(max, (s && s.until >= t ? s.n : 0) + n);
    if (s) {
      s.n = next;
      s.until = t + duration;
    } else this.stacks.set(key, { n: next, until: t + duration });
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
  constructor(
    readonly isFirstAttack: boolean,
    readonly basic?: AttackHit['basic'],
  ) {}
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
  readonly breakdown = new Breakdown();
  private readonly span: number;
  // Weight of the most recent hit time (an attack and its on-hits land together).
  private lastTime = NaN;
  private lastWeight = 0;
  /** Extra windows recorded alongside (`runSteadyState`'s `flatWindows`). */
  flat: TaperedWindow[] | null = null;
  constructor(
    readonly from: number,
    readonly to: number,
    /**
     * A flat window instead of the Hann taper: every hit weighs 1, except over the last `fade`
     * seconds, where the weight falls to 0 along cos² (no hard edge at the end).
     */
    private readonly flatFade?: number,
  ) {
    this.span = to - from;
  }
  add(inst: DamageInstance, final: number, time: number) {
    if (this.flat) for (const f of this.flat) f.add(inst, final, time);
    if (time <= this.from || time >= this.to) return;
    const w = this.weight(time);
    this.total += w * final;
    this.breakdown.add(inst, w * final, w * inst.raw, w);
  }
  /** Area damage to nearby enemies: same weighting, not part of the damage total. */
  addNearby(inst: DamageInstance, amount: number, raw: number, n: number, time: number) {
    if (this.flat) for (const f of this.flat) f.addNearby(inst, amount, raw, n, time);
    if (time <= this.from || time >= this.to) return;
    const w = this.weight(time);
    this.breakdown.addNearby(inst, w * amount, w * raw, w * n);
  }
  /** A heal or shield: same weighting, not part of the damage total. */
  addRestore(type: 'heal' | 'shield', r: RestoreOpts, amount: number, time: number) {
    if (this.flat) for (const f of this.flat) f.addRestore(type, r, amount, time);
    if (time <= this.from || time >= this.to) return;
    const w = this.weight(time);
    this.breakdown.addRestore(type, r, w * amount, w);
  }
  private weight(time: number) {
    if (this.flatFade !== undefined) {
      const left = this.to - time;
      if (left >= this.flatFade) return 1;
      const s = Math.sin((Math.PI / 2) * (left / this.flatFade));
      return s * s;
    }
    if (time !== this.lastTime) {
      const s = Math.sin((Math.PI * (time - this.from)) / this.span);
      this.lastWeight = s * s;
      this.lastTime = time;
    }
    return this.lastWeight;
  }
  /** ∫ sin² over the span = span / 2: the window's effective duration. */
  get duration() {
    return this.flatFade !== undefined ? this.span - this.flatFade / 2 : this.span / 2;
  }
}

/** Damage totals per breakdown source, in order of first hit. */
class Breakdown {
  private rows = new Map<string, BreakdownRow>();
  // Heal and shield rows, in order of first restore, and by source for each type and target
  // (the same identity as `rowKey`, without building the key on every heal).
  private restoreRows: BreakdownRow[] = [];
  private heals = new Map<string, BreakdownRow>();
  private allyHeals = new Map<string, BreakdownRow>();
  private shields = new Map<string, BreakdownRow>();
  private allyShields = new Map<string, BreakdownRow>();
  private nearbyRows = new Map<string, BreakdownRow>();
  add(inst: DamageInstance, total: number, raw: number, count: number) {
    let row = this.rows.get(inst.source);
    if (!row) {
      row = { source: inst.source, effectId: inst.effectId, type: inst.type, slot: inst.slot, total: 0, raw: 0, count: 0 };
      this.rows.set(inst.source, row);
    }
    row.total += total;
    row.raw += raw;
    row.count += count;
  }
  addNearby(inst: DamageInstance, total: number, raw: number, count: number) {
    let row = this.nearbyRows.get(inst.source);
    if (!row) {
      row = { source: inst.source, effectId: inst.effectId, type: inst.type, slot: inst.slot, total: 0, raw: 0, count: 0, nearby: true };
      this.nearbyRows.set(inst.source, row);
    }
    row.total += total;
    row.raw += raw;
    row.count += count;
  }
  addRestore(type: 'heal' | 'shield', r: RestoreOpts, amount: number, count: number) {
    const rows = type === 'heal' ? (r.ally ? this.allyHeals : this.heals) : r.ally ? this.allyShields : this.shields;
    let row = rows.get(r.source);
    if (!row) {
      row = { source: r.source, effectId: r.effectId, type, slot: r.slot, total: 0, raw: 0, count: 0, ally: r.ally, inEhp: r.inEhp };
      rows.set(r.source, row);
      this.restoreRows.push(row);
    }
    row.total += amount;
    row.raw += amount;
    row.count += count;
  }
  /** Damage rows by total, largest first, then heal and shield rows. */
  sorted(): BreakdownRow[] {
    // Damage rows first, then heals and shields (both by total): a lookup by source finds the damage row.
    const rank = (r: BreakdownRow) => (isRestore(r) ? 2 : r.nearby ? 1 : 0);
    return [...this.rows.values(), ...this.nearbyRows.values(), ...this.restoreRows].sort((a, b) => rank(a) - rank(b) || b.total - a.total);
  }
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

/**
 * A run's result, its timeline expanded from the action log when first read. A class rather
 * than an object literal with a getter, which is several times slower to create.
 */
class RunResult implements SimResult {
  steps?: (number | null)[];
  cooldownOf?: (action: ActionId) => number;
  flat?: { total: number; breakdown: BreakdownRow[] }[];
  readonly #actions: ActionLog;
  // Sorted on first read: optimizer scoring of damage metrics only reads the total.
  readonly #rows: Breakdown;
  #sorted: BreakdownRow[] | undefined;
  constructor(
    public total: number,
    public duration: number,
    public dps: number,
    rows: Breakdown,
    public notes: string[],
    actions: ActionLog,
  ) {
    this.#rows = rows;
    this.#actions = actions;
  }
  get breakdown() {
    return (this.#sorted ??= this.#rows.sorted());
  }
  get timeline() {
    return this.#actions.toArray();
  }
}

class MitigationCache {
  sheet: StatSheet | null = null;
  flatRed = 0;
  pctRed = 0;
  value = 1;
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
/** Buffed sheets remembered per build (see Simulator.buffedSheet). */
const SHEET_MEMO_SIZE = 32;
/** Buffed sheets already resolved (see SimConfig.sheetMemo). */
export type SheetMemo = { start: StatSheet; lists: Modifier[][]; sheet: StatSheet }[];

/**
 * A combo/rotation step (an ability, or the basic attack) with its readiness bookkeeping.
 * Steps are resolved once per run, so the hot loop never looks abilities up by name.
 */
class Action {
  /** When it can next be performed (ability cooldown, or the attack timer). */
  readyAt = 0;
  lastCastAt = 0;
  /** Recast window end (abilities with a recast), -1 when none is pending. */
  recastUntil = -1;
  /** Recasts still available in the window, and when the next one can go. */
  recastsLeft = 0;
  recastReadyAt = 0;
  /** Full cooldown (after haste) of the most recent cast, before refunds. */
  total = 0;
  // Read from the ability once: ability definitions come in many shapes.
  readonly recast: RecastDef | undefined;
  readonly targetsEnemy: boolean;
  readonly hasCanCast: boolean;
  constructor(
    readonly id: ActionId,
    /** Undefined for the basic attack. */
    readonly ability: AbilityDef | undefined,
    /** Ability rank; the basic attack counts as rank 1. */
    readonly rank: number,
    /** Which haste stats shorten its cooldown. */
    readonly haste: 'basic' | 'ultimate' | 'item' = 'basic',
    /** Counts as casting an ability (Spellblade, onCast hooks). False for item actives. */
    readonly isAbilityCast = true,
  ) {
    this.recast = ability?.recast;
    this.targetsEnemy = !!ability?.targetsEnemy;
    this.hasCanCast = !!ability?.canCast;
  }
}

/** Present an item active through the ability interface the action loop already uses. */
const activeAsAbility = (a: ActiveDef): AbilityDef => ({
  slot: 'Q', // unused for item actions
  name: a.name,
  icon: '',
  maxRank: 1,
  targetsEnemy: a.targetsEnemy,
  cooldown: () => a.cooldown,
  lockout: () => a.lockout ?? 0,
  cast: (sim) => a.cast(sim),
});
type AbilityAction = Action & { readonly id: AbilitySlot; readonly ability: AbilityDef };

// ------------------------------------------------------------ simulator

export class Simulator implements SimApi {
  t = 0;
  readonly target: Target;
  isMelee: boolean;
  private queue = new EventQueue();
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
  private sheetMemo: SheetMemo;
  private nextBuffExpiry = Infinity;
  private abilities: Record<AbilitySlot, AbilityAction>;
  /** Item actives in the build, by effect id. */
  private itemActions = new Map<string, Action>();
  /** The basic attack; its `readyAt` is the attack timer. */
  private attack: Action;
  private lockoutUntil = 0;
  private attacks = 0;
  private breakdown = new Breakdown();
  private totalDamage = 0;
  private actionLog = new ActionLog();
  readonly notes: string[] = [];
  // Hooks indexed by type, so hot paths don't scan every effect.
  private ampHooks: NonNullable<SimHooks['amp']>[] = [];
  private resistHooks: NonNullable<SimHooks['resistReduction']>[] = [];
  private damageHooks: NonNullable<SimHooks['onDamage']>[] = [];
  private attackHooks: NonNullable<SimHooks['onAttack']>[] = [];
  private castHooks: NonNullable<SimHooks['onCast']>[] = [];
  private ccHooks: NonNullable<SimHooks['onCC']>[] = [];
  private restoreHooks: NonNullable<SimHooks['onRestore']>[] = [];
  private restoreAmpHooks: NonNullable<SimHooks['restoreAmp']>[] = [];
  private dashHooks: NonNullable<SimHooks['onDash']>[] = [];
  // Last resist multiplier per damage type, reused while our sheet and the target's reductions are unchanged.
  private physicalMitigation = new MitigationCache();
  private magicMitigation = new MitigationCache();
  private readonly landAttackFn = () => this.landAttack();

  // Config flags read on hot paths (config objects come in several shapes).
  private readonly ignoreCooldowns: boolean;
  private readonly ignoreCastConditions: boolean;
  private readonly nearbyEnemies: number;

  constructor(private cfg: SimConfig) {
    this.ignoreCooldowns = !!cfg.ignoreCooldowns;
    this.ignoreCastConditions = !!cfg.ignoreCastConditions;
    this.nearbyEnemies = cfg.nearbyEnemies ?? 0;
    this.t = cfg.startTime ?? 0;
    this.lockoutUntil = this.t;
    this.isMelee = cfg.isMelee;
    this.sheetCache = cfg.sheet;
    this.sheetMemo = cfg.sheetMemo ?? [];
    this.target = new Target(cfg.target, this);
    const ability = (slot: AbilitySlot) =>
      new Action(
        slot,
        cfg.kit.abilities[slot],
        cfg.ranks[slot],
        slot === 'R' && !cfg.kit.ranks?.ultIsBasic ? 'ultimate' : 'basic',
        cfg.kit.abilities[slot].isCast !== false,
      ) as AbilityAction;
    this.abilities = { Q: ability('Q'), W: ability('W'), E: ability('E'), R: ability('R') };
    for (const e of cfg.effects)
      if (e.active) this.itemActions.set(e.id, new Action(e.id as ItemActionId, activeAsAbility(e.active), 1, 'item', false));
    this.attack = new Action('AA', undefined, 1);
    this.attack.readyAt = this.t;
    for (const e of cfg.effects) {
      const h = e.hooks;
      if (!h) continue;
      if (h.amp) this.ampHooks.push(h.amp);
      if (h.resistReduction) this.resistHooks.push(h.resistReduction);
      if (h.onDamage) this.damageHooks.push(h.onDamage);
      if (h.onAttack) this.attackHooks.push(h.onAttack);
      if (h.onCast) this.castHooks.push(h.onCast);
      if (h.onCC) this.ccHooks.push(h.onCC);
      if (h.onRestore) this.restoreHooks.push(h.onRestore);
      if (h.restoreAmp) this.restoreAmpHooks.push(h.restoreAmp);
      if (h.onDash) this.dashHooks.push(h.onDash);
    }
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
      this.sheetCache = this.buffs.size ? this.buffedSheet() : this.cfg.sheet;
      this.sheetDirty = false;
    }
    return this.sheetCache;
  }

  /**
   * The sheet with the current buffs. Buffs come and go in a few recurring combinations
   * (stacks, on/off), so sheets are remembered by their buffs' modifiers: the same modifiers
   * in the same order resolve to the same sheet (modifier functions only read the sheet).
   */
  private buffedSheet(): StatSheet {
    const lists: Modifier[][] = [];
    for (const b of this.buffs.values()) lists.push(b.mods);
    const start = this.cfg.startSheet;
    for (const m of this.sheetMemo)
      if (m.start === start && m.lists.length === lists.length && m.lists.every((l, i) => l === lists[i] || sameModifiers(l, lists[i]))) return m.sheet;
    const extra: Modifier[] = [];
    for (const l of lists) extra.push(...l);
    const sheet = this.cfg.resolver ? this.cfg.resolver.resolve(extra) : resolveSheet(start, [...this.cfg.staticMods, ...extra]);
    if (this.sheetMemo.length < SHEET_MEMO_SIZE) this.sheetMemo.push({ start, lists, sheet });
    return sheet;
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

  dash() {
    for (const h of this.dashHooks) h(this);
  }
  setMelee(melee: boolean) {
    this.isMelee = melee;
  }
  attackWindup() {
    return windupTime(this.cfg, this.aps());
  }
  blockAttacks(seconds: number) {
    this.attack.readyAt = Math.max(this.attack.readyAt, this.t + seconds);
  }
  recastReady(slot: AbilitySlot) {
    const a = this.abilities[slot];
    return this.t <= a.recastUntil + 1e-9;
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
  effectiveCooldown(id: ActionId) {
    const ab = this.action(id);
    if (!ab) return 0;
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
    ab.readyAt = Math.max(this.t, ab.readyAt - ab.total * fractionOfTotal);
  }
  setCooldown(slot: AbilitySlot, base: number) {
    const ab = this.abilities[slot];
    ab.lastCastAt = this.t;
    ab.total = this.hasted(ab, base);
    ab.readyAt = this.t + ab.total;
  }
  setCooldownRemaining(slot: AbilitySlot | ItemActionId, seconds: number) {
    const a = this.action(slot);
    if (a) a.readyAt = this.t + Math.max(0, seconds);
  }
  restartCooldown(slot: AbilitySlot | ItemActionId) {
    const a = this.action(slot);
    if (a) a.readyAt = this.t + a.total; // the (hasted) cooldown of its last use
  }
  resetAttack() {
    this.attack.readyAt = Math.min(this.attack.readyAt, this.t);
  }
  critMultiplier(critDamage?: number) {
    const s = this.sheet.total;
    if (critDamage === undefined) return expectedCritMultiplier(s.critChance, s.critDamage);
    return 1 + Math.min(1, s.critChance / 100) * (critDamage - 1);
  }
  strike(inst: DamageInstance, opts: { isAttack?: boolean; onHitScale?: number } = {}) {
    if (!this.target.targetable) return 0;
    const isAttack = opts.isAttack ?? true;
    const hit = new AttackHitCollector(isAttack && this.attacks === 0);
    if (isAttack) this.attacks++;
    for (const h of this.attackHooks) h(this, hit);
    let total = this.deal(inst);
    const k = opts.onHitScale ?? 1;
    for (const i of hit.onHits) total += this.deal(k === 1 ? i : { ...i, raw: i.raw * k });
    return total;
  }

  schedule(delay: number, fn: () => void, kind: EventKind | string = 'hit') {
    // Scheduled work stays part of the cast that scheduled it.
    this.push(delay, kind === 'dot' || kind === 'periodic' ? kind : 'hit', fn, this.castId);
  }
  castId = 0;
  private castSeq = 0;
  private inCast(cast: number, fn: () => void) {
    const prev = this.castId;
    this.castId = cast;
    try {
      fn();
    } finally {
      this.castId = prev;
    }
  }

  deal(inst: DamageInstance): number {
    if (inst.raw <= 0) return 0;
    let amp = 1;
    for (const h of this.ampHooks) {
      const a = h(this, inst);
      if (a) amp *= 1 + a;
    }
    // Instances come in many shapes (one per call site): read each field once.
    const type = inst.type;
    const raw = inst.raw;
    const tags = inst.tags;
    const mitigation = type === 'true' ? 1 : this.mitigation(type);
    const final = raw * amp * mitigation;
    this.target.takeDamage(final);
    this.totalDamage += final;

    const window = this.window;
    if (window) window.add(inst, final, this.t);
    // Combo mode: running per-source totals.
    else this.breakdown.add(inst, final, raw, 1);
    // Area damage lands on the enemies near the target too (same resists as the target).
    const n = this.nearbyEnemies && tags.includes('aoe') ? this.nearbyEnemies : 0;
    if (n) {
      if (window) window.addNearby(inst, n * final, n * raw, n, this.t);
      else this.breakdown.addNearby(inst, n * final, n * raw, n);
    }

    // Life steal (basic attacks and their on-hits) and omnivamp (all damage, the nearby enemies'
    // included: it isn't reduced against champions) heal you.
    const s = this.sheet.total;
    if (s.lifeSteal > 0 && (tags.includes('basic') || tags.includes('onHit')))
      this.restore('heal', (final * s.lifeSteal) / 100, LIFE_STEAL);
    if (s.omnivamp > 0) this.restore('heal', (final * (1 + n) * s.omnivamp) / 100, OMNIVAMP);

    if (this.damageHooks.length) {
      const dealt: DealtDamage = {
        source: inst.source,
        effectId: inst.effectId,
        type,
        raw,
        tags,
        slot: inst.slot,
        amp,
        mitigation,
        final,
        time: this.t,
        castId: this.castId,
      };
      for (const h of this.damageHooks) h(this, dealt);
    }
    return final;
  }

  heal(amount: number, opts: RestoreOpts) {
    this.restore('heal', amount, opts);
  }
  shield(amount: number, opts: RestoreOpts) {
    this.restore('shield', amount, opts);
  }
  /**
   * Record a heal or shield: heal and shield power scales effects (not life steal / omnivamp),
   * and healing and shielding *received* (Spirit Visage) scales what you get yourself.
   */
  private restore(type: 'heal' | 'shield', amount: number, opts: RestoreOpts) {
    if (!(amount > 0)) return;
    const s = this.sheet.total;
    let v = amount;
    if (opts.power !== false) v *= 1 + s.healShieldPower / 100;
    for (const h of this.restoreAmpHooks) v *= 1 + h(this, type, opts);
    if (!opts.ally) v *= 1 + s.shieldReceived / 100;
    if (this.window) this.window.addRestore(type, opts, v, this.t);
    else this.breakdown.addRestore(type, opts, v, 1);
    for (const h of this.restoreHooks) h(this, type, v, !!opts.ally);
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
        // % resist reductions stack multiplicatively; flat reductions add.
        pctRed = 1 - (1 - pctRed) * (1 - (r.pct ?? 0));
      }
    }
    const sheet = this.sheet;
    const cache = physical ? this.physicalMitigation : this.magicMitigation;
    if (cache.sheet === sheet && cache.flatRed === flatRed && cache.pctRed === pctRed) return cache.value;
    const s = sheet.total;
    const profile = this.target.profile;
    const value = resistMultiplier(
      physical
        ? effectiveResistOf(profile.armor, flatRed, pctRed, s.armorPenPct / 100, s.lethality)
        : effectiveResistOf(profile.mr, flatRed, pctRed, s.magicPenPct / 100, s.magicPenFlat),
    );
    cache.sheet = sheet;
    cache.flatRed = flatRed;
    cache.pctRed = pctRed;
    cache.value = value;
    return value;
  }

  /** `cast`: the cast the event belongs to (0: none), current while it runs. */
  private push(delay: number, kind: EventKind, fn: () => void, cast = 0) {
    const t = this.t + delay;
    if (t > this.horizon + 1e-9) return;
    if (kind === 'periodic' && t > this.combatEnd + 1e-9) return;
    this.queue.push(t, kind, cast, fn);
  }

  private advanceTo(time: number) {
    const limit = time + 1e-9;
    const queue = this.queue;
    while (queue.size && queue.nextTime() <= limit) {
      const t = queue.nextTime();
      const kind = queue.nextKind();
      const cast = queue.nextCast();
      const fn = queue.pop();
      if (kind === 'dot' && this.dropDots && t > this.combatEnd + 1e-9) continue;
      if (t > this.t) this.t = t;
      if (cast === 0) fn();
      else this.inCast(cast, fn);
    }
    if (time > this.t) this.t = time;
  }

  /** Cooldown after haste: ability haste plus basic/ultimate haste, or item haste for actives. */
  private abilityCooldown(a: Action) {
    return this.hasted(a, a.ability!.cooldown(a.rank, this.sheet, this));
  }
  /** A base cooldown after the haste that applies to this action. */
  private hasted(a: Action, base: number) {
    if (a.ability?.noHaste) return base;
    const s = this.sheet.total;
    const haste =
      a.haste === 'item' ? s.itemHaste : s.abilityHaste + (a.haste === 'ultimate' ? s.ultimateHaste : s.basicAbilityHaste);
    return (base * 100) / (100 + haste);
  }

  /** Undefined for an item action whose item isn't in the build. */
  private action(id: ActionId): Action | undefined {
    if (id === 'AA') return this.attack;
    if (isItemAction(id)) return this.itemActions.get(id);
    return this.abilities[id];
  }

  private aps() {
    return attacksPerSecond(this.sheet);
  }

  /** Why an action can't be performed right now (or null if it can). */
  private blocked(a: Action): 'rank' | 'cast' | 'wait' | null {
    if (a.rank <= 0 && !a.ability?.usableUnranked?.(this)) return 'rank';
    const recast = !!a.recast && this.t <= a.recastUntil + 1e-9;
    if (!recast && this.t + 1e-9 < a.readyAt && !(this.ignoreCooldowns && a.ability && a.isAbilityCast)) return 'wait';
    const ability = a.ability;
    if (!ability) return this.target.targetable ? null : 'wait';
    if (a.targetsEnemy && !this.target.targetable) return 'wait';
    if (recast && this.t + 1e-9 < a.recastReadyAt) return 'wait';
    if (recast) return !a.recast!.canRecast || this.ignoreCastConditions || a.recast!.canRecast(this, a.rank) ? null : 'cast';
    if (a.hasCanCast && !this.ignoreCastConditions && !ability.canCast!(this, a.rank)) return 'cast';
    return null;
  }

  private perform(a: Action) {
    this.actionLog.record(this.t, a.id);
    const ability = a.ability;
    if (!ability) {
      const aps = this.aps();
      const windup = windupTime(this.cfg, aps);
      a.readyAt = this.t + 1 / aps;
      const land = windup + (this.isMelee ? 0 : (this.cfg.attackTravel ?? 0));
      // A written combo step "AA" means the attack lands before the next step; in a rotation the
      // next cast can go off while the projectile flies.
      this.lockoutUntil = this.t + (this.comboMode ? land : windup);
      this.push(land, 'hit', this.landAttackFn);
      return;
    }
    const recast = a.recast;
    if (recast && this.t <= a.recastUntil + 1e-9) {
      // A recast within the window.
      if (--a.recastsLeft <= 0) a.recastUntil = -1;
      a.recastReadyAt = this.t + (recast.gap?.(this, a.rank) ?? 0);
      if (recast.cooldownOnRecast) {
        a.total = this.abilityCooldown(a);
        a.readyAt = this.t + a.total;
        // lastCastAt stays at the first cast: one full use (cast → recast → cooldown) is the
        // cycle effectiveCooldown measures, so the analytical rate counts the recast gap.
      }
      this.lockoutUntil = this.t + (recast.lockout?.(a.rank, this.sheet, this) ?? 0);
      this.inCast(++this.castSeq, () => {
        recast.cast(this, a.rank);
        if (a.isAbilityCast) for (const h of this.castHooks) h(this, a.id);
      });
      return;
    }
    a.total = this.abilityCooldown(a);
    a.readyAt = this.t + a.total;
    a.lastCastAt = this.t;
    this.lockoutUntil = this.t + ability.lockout(a.rank, this.sheet, this);
    if (recast) {
      a.recastUntil = this.t + (typeof recast.window === 'function' ? recast.window(this, a.rank) : recast.window);
      a.recastsLeft = recast.count ?? 1;
      a.recastReadyAt = this.t;
      // Cooldown starting on the recast: hold it until the window closes at the latest.
      if (recast.cooldownOnRecast) a.readyAt = a.recastUntil + a.total;
    }
    this.inCast(++this.castSeq, () => {
      ability.cast(this, a.rank);
      if (a.isAbilityCast) for (const h of this.castHooks) h(this, a.id);
    });
  }

  private landAttack() {
    if (!this.target.targetable) return;
    const s = this.sheet.total;
    const basic = { multiplier: 1, flat: 0, type: 'physical' as DamageType, canCrit: true, source: 'Basic Attack', spell: false };
    const hit = new AttackHitCollector(this.attacks === 0, basic);
    this.attacks++;
    for (const h of this.attackHooks) h(this, hit);
    this.deal({
      source: basic.source,
      effectId: 'basic',
      type: basic.type,
      raw: s.ad * basic.multiplier * (basic.canCrit ? expectedCritMultiplier(s.critChance, s.critDamage) : 1) + basic.flat,
      tags: basic.spell ? BASIC_SPELL_TAGS : BASIC_TAGS,
    });
    for (const i of hit.onHits) this.deal(i);
  }

  private nextInterestingTime(candidates: Action[]) {
    // Only *future* moments count: an action that is already off cooldown but blocked by its
    // cast condition (Devour without stacks) can only become castable after something
    // happens — an event fires (a hit lands, stacks change), the attack timer comes up, or
    // the target becomes targetable. Jump straight there instead of polling.
    const future = (x: number) => (x > this.t + 1e-9 ? x : Infinity);
    let next = Infinity;
    for (const a of candidates)
      if (a.rank > 0 || a.ability?.usableUnranked?.(this)) {
        next = Math.min(next, future(a.readyAt));
        if (a.recastUntil > this.t) next = Math.min(next, future(a.recastReadyAt));
      }
    if (!this.target.targetable) next = Math.min(next, future(this.target.untargetableUntil));
    if (this.queue.size) next = Math.min(next, Math.max(this.t, this.queue.nextTime()));
    next = Math.min(next, future(this.lockoutUntil));
    // Infinity = nothing will ever change; callers cap it (horizon / give-up time).
    return next;
  }

  private result(duration: number): SimResult {
    const result = new RunResult(this.totalDamage, duration, duration > 0 ? this.totalDamage / duration : 0, this.breakdown, this.notes, this.actionLog);
    result.cooldownOf = (action) => this.effectiveCooldown(action);
    return result;
  }

  // ------------------------------------------------------------ modes

  /** Execute a fixed sequence of actions once. */
  /** Combo mode: each attack step lands before the next step starts. */
  private comboMode = false;

  runCombo(actions: ActionId[], opts: { dotTail: boolean; maxWait?: number; attacksLand?: boolean }): SimResult {
    // attacksLand=false: rotation timing (the Analytical model's isolated runs).
    this.comboMode = opts.attacksLand ?? true;
    const maxWait = opts.maxWait ?? 30;
    const steps: (number | null)[] = [];
    for (const id of actions) {
      steps.push(null);
      const a = this.action(id);
      if (!a) {
        this.note(`${id} skipped: that item isn't in the build.`);
        continue;
      }
      const giveUpAt = this.t + maxWait;
      for (;;) {
        if (this.t < this.lockoutUntil) {
          this.advanceTo(this.lockoutUntil);
          continue;
        }
        const why = this.blocked(a);
        if (why === null) {
          steps[steps.length - 1] = this.t;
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
    for (let hit = this.queue.earliestOfKind('hit'); hit !== undefined; hit = this.queue.earliestOfKind('hit')) this.advanceTo(hit);
    this.combatEnd = this.t;
    const end = this.t;
    if (opts.dotTail) {
      this.queue.removeKind('periodic');
      this.advanceTo(Infinity);
    } else {
      this.dropDots = true;
      this.queue.clear();
    }
    // Not spread into a new object: that would read (and so build) the timeline.
    const result = this.result(Math.max(end, 1e-6));
    result.steps = steps;
    return result;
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
  runSteadyState(
    priority: ActionId[],
    opts: { warmup?: number; minWindow?: number; maxHorizon?: number; flatWindows?: { from: number; to: number; fade?: number }[] } = {},
  ): SimResult {
    const warmup = opts.warmup ?? 5;
    const rotation = priority.map((a) => this.action(a)).filter((a): a is Action => !!a);
    // Item actives: used on cooldown (highest priority) unless the global setting ignores them.
    if (this.cfg.setting('itemActives') === 'auto')
      for (const a of this.itemActions.values()) if (!rotation.includes(a)) rotation.unshift(a);
    let maxCd = 0;
    for (const a of rotation) if (a.ability && a.rank > 0) maxCd = Math.max(maxCd, this.abilityCooldown(a));
    // Long enough to span the slow beat between the attack timer and ability cooldowns
    // (~200 s in practice) and several cycles of the longest cooldown.
    const length = Math.min(opts.maxHorizon ?? 600, Math.max(opts.minWindow ?? 240, 4 * maxCd));
    const horizon = warmup + length;
    this.horizon = horizon;
    this.combatEnd = horizon;
    const window = (this.window = new TaperedWindow(warmup, horizon));
    // Also unweighted totals over sub-intervals (Analytical mode's long-cooldown term).
    const flat = opts.flatWindows ? (window.flat = opts.flatWindows.map((w) => new TaperedWindow(w.from, w.to, w.fade ?? 0))) : null;
    this.target.healthMode = this.cfg.setting('dpsTargetHealth') === 'frozen' ? 'frozen' : 'respawn';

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

    const result = new RunResult(window.total, window.duration, window.total / window.duration, window.breakdown, this.notes, this.actionLog);
    result.flat = flat?.map((f) => ({ total: f.total, breakdown: f.breakdown.sorted() }));
    return result;
  }

  /**
   * The DPS rotation from full mana until the next ability can't be paid for, or `cap` seconds:
   * the damage dealt in that time (damage still in flight when mana runs out isn't counted).
   * Mana regenerates continuously; recasts and item actives are free.
   */
  runUntilOom(priority: ActionId[], cap = 180): SimResult & { outOfMana: boolean } {
    const m = this.cfg.mana ?? { max: 0, regen: 0, costs: {} };
    const rotation = priority.map((a) => this.action(a)).filter((a): a is Action => !!a);
    if (this.cfg.setting('itemActives') === 'auto')
      for (const a of this.itemActions.values()) if (!rotation.includes(a)) rotation.unshift(a);
    const start = this.t;
    const end = start + cap;
    this.horizon = end;
    this.combatEnd = end;
    this.target.healthMode = this.cfg.setting('dpsTargetHealth') === 'frozen' ? 'frozen' : 'respawn';

    let mana = m.max;
    let regenFrom = this.t;
    let outAt = Infinity;
    let guard = 0;
    while (this.t < end && guard++ < 200_000) {
      if (this.t + 1e-9 < this.lockoutUntil) {
        this.advanceTo(Math.min(this.lockoutUntil, end));
        continue;
      }
      let chosen: Action | undefined;
      for (const a of rotation)
        if (this.blocked(a) === null) {
          chosen = a;
          break;
        }
      if (chosen) {
        const recast = chosen.recast && this.t <= chosen.recastUntil + 1e-9;
        const cost = chosen.ability && !recast ? (m.costs[chosen.id as AbilitySlot]?.[chosen.rank - 1] ?? 0) : 0;
        if (cost > 0) {
          mana = Math.min(m.max, mana + (this.t - regenFrom) * m.regen);
          regenFrom = this.t;
          if (cost > mana + 1e-9) {
            outAt = this.t;
            break;
          }
          mana -= cost;
        }
        this.perform(chosen);
        continue;
      }
      this.advanceTo(Math.min(this.nextInterestingTime(rotation), end));
    }
    if (outAt === Infinity) this.advanceTo(end);
    const duration = Math.min(outAt, end) - start;
    const result = new RunResult(this.totalDamage, duration, duration > 0 ? this.totalDamage / duration : 0, this.breakdown, this.notes, this.actionLog);
    return Object.assign(result, { outOfMana: outAt < Infinity });
  }
}

/** Basic attack windup (s) at an attack speed, with the champion's windup modifier. */
export function windupTime(c: Pick<SimConfig, 'windupFraction' | 'windupModifier' | 'baseWindup'>, aps: number) {
  const w = c.windupFraction / aps;
  return c.windupModifier == null || c.baseWindup == null ? w : c.baseWindup + (w - c.baseWindup) * c.windupModifier;
}

const LIFE_STEAL: RestoreOpts = { source: 'Life steal', effectId: 'stat:lifeSteal', power: false };
const OMNIVAMP: RestoreOpts = { source: 'Omnivamp', effectId: 'stat:omnivamp', power: false };
const BASIC_TAGS: DamageInstance['tags'] = ['basic'];
/** An empowered attack that is also spell damage. */
const BASIC_SPELL_TAGS: DamageInstance['tags'] = ['basic', 'ability'];

export const ALL_SLOTS = SLOTS;
