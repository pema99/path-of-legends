import { effectiveResist, expectedCritMultiplier, resistMultiplier } from './damage';
import { resolveSheet } from './stats';
import {
  attacksPerSecond,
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

type EventKind = 'hit' | 'dot' | 'periodic';
interface SimEvent {
  t: number;
  seq: number;
  kind: EventKind;
  fn: () => void;
}

class Target implements TargetState {
  hp: number;
  readonly maxHp: number;
  untargetableUntil = -1;
  private stacks = new Map<string, { n: number; until: number }>();
  private debuffs = new Map<string, number>();
  constructor(
    readonly profile: TargetProfile,
    private clock: () => number,
  ) {
    this.maxHp = profile.maxHealth;
    this.hp = profile.maxHealth * profile.startHealthPct;
  }
  get targetable() {
    return this.clock() >= this.untargetableUntil;
  }
  getStacks(key: string) {
    const s = this.stacks.get(key);
    return s && s.until >= this.clock() ? s.n : 0;
  }
  addStacks(key: string, n: number, max: number, duration: number) {
    const next = Math.min(max, this.getStacks(key) + n);
    this.stacks.set(key, { n: next, until: this.clock() + duration });
    return next;
  }
  setStacks(key: string, n: number, duration: number) {
    this.stacks.set(key, { n, until: this.clock() + duration });
  }
  clearStacks(key: string) {
    this.stacks.delete(key);
  }
  setDebuff(key: string, duration: number) {
    this.debuffs.set(key, this.clock() + duration);
  }
  hasDebuff(key: string) {
    return (this.debuffs.get(key) ?? -1) >= this.clock();
  }
}

const SLOTS: AbilitySlot[] = ['Q', 'W', 'E', 'R'];

export class Simulator implements SimApi {
  t = 0;
  readonly target: Target;
  readonly isMelee: boolean;
  private queue: SimEvent[] = [];
  private seq = 0;
  private horizon = Infinity;
  /** Periodic effects stop after this time (end of combat). */
  private combatEnd = Infinity;
  private dropDots = false;
  private states = new Map<string, object>();
  private buffs = new Map<string, { mods: Modifier[]; until: number }>();
  private sheetCache: StatSheet;
  private sheetDirty = false;
  private nextBuffExpiry = Infinity;
  private readyAt: Record<AbilitySlot, number> = { Q: 0, W: 0, E: 0, R: 0 };
  private nextAttackAt = 0;
  private lockoutUntil = 0;
  private attacks = 0;
  private rows = new Map<string, BreakdownRow>();
  private totalDamage = 0;
  readonly timeline: { t: number; action: string }[] = [];
  readonly notes: string[] = [];

  constructor(private cfg: SimConfig) {
    this.isMelee = cfg.isMelee;
    this.sheetCache = cfg.sheet;
    this.target = new Target(cfg.target, () => this.t);
    for (const e of cfg.effects) e.hooks?.init?.(this);
    for (const e of cfg.effects) {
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
    this.buffs.set(id, { mods, until: this.t + duration });
    this.nextBuffExpiry = Math.min(this.nextBuffExpiry, this.t + duration);
    this.sheetDirty = true;
  }
  clearBuff(id: string) {
    if (this.buffs.delete(id)) this.sheetDirty = true;
  }
  hasBuff(id: string) {
    const b = this.buffs.get(id);
    return !!b && b.until >= this.t;
  }

  opt<T extends OptionValue>(effectId: string, optionId: string): T {
    return this.cfg.opt(effectId, optionId) as T;
  }
  setting<T extends OptionValue>(id: string): T {
    return this.cfg.setting(id) as T;
  }
  state<T extends object>(effectId: string, init: () => T): T {
    let s = this.states.get(effectId) as T | undefined;
    if (!s) this.states.set(effectId, (s = init()));
    return s;
  }
  note(msg: string) {
    if (!this.notes.includes(msg)) this.notes.push(msg);
  }

  applyCC(kind: CCKind, duration: number) {
    this.target.setDebuff(kind, duration);
    for (const e of this.cfg.effects) e.hooks?.onCC?.(this, kind, duration);
  }

  rank(slot: AbilitySlot) {
    return this.cfg.ranks[slot];
  }
  cooldownRemaining(slot: AbilitySlot) {
    return Math.max(0, this.readyAt[slot] - this.t);
  }
  /** Reduce the remaining cooldown of an ability by a fraction of its *total* cooldown. */
  refundCooldown(slot: AbilitySlot, fractionOfTotal: number) {
    const total = this.abilityCooldown(slot);
    this.readyAt[slot] = Math.max(this.t, this.readyAt[slot] - total * fractionOfTotal);
  }

  schedule(delay: number, fn: () => void, kind: EventKind | string = 'hit') {
    this.push(delay, kind === 'dot' || kind === 'periodic' ? kind : 'hit', fn);
  }

  deal(inst: DamageInstance): number {
    if (inst.raw <= 0) return 0;
    let amp = 1;
    for (const e of this.cfg.effects) {
      const a = e.hooks?.amp?.(this, inst);
      if (a) amp *= 1 + a;
    }
    let mitigation = 1;
    if (inst.type !== 'true') {
      const physical = inst.type === 'physical';
      let flatRed = 0;
      let pctRed = 0;
      for (const e of this.cfg.effects) {
        const r = e.hooks?.resistReduction?.(this, inst.type);
        if (r) {
          flatRed += r.flat ?? 0;
          pctRed += r.pct ?? 0;
        }
      }
      const s = this.sheet.total;
      const resist = physical ? this.target.profile.armor : this.target.profile.mr;
      const eff = effectiveResist(resist, {
        flatReduction: flatRed,
        pctReduction: pctRed,
        pctPen: (physical ? s.armorPenPct : s.magicPenPct) / 100,
        flatPen: physical ? s.lethality : s.magicPenFlat,
      });
      mitigation = resistMultiplier(eff);
    }
    const final = inst.raw * amp * mitigation;
    this.target.hp -= final;
    this.totalDamage += final;

    const key = inst.source;
    let row = this.rows.get(key);
    if (!row) {
      row = { source: inst.source, effectId: inst.effectId, type: inst.type, slot: inst.slot, total: 0, raw: 0, count: 0 };
      this.rows.set(key, row);
    }
    row.total += final;
    row.raw += inst.raw;
    row.count++;

    const dealt: DealtDamage = { ...inst, amp, mitigation, final, time: this.t };
    for (const e of this.cfg.effects) e.hooks?.onDamage?.(this, dealt);
    return final;
  }

  // ------------------------------------------------------------ internals

  private push(delay: number, kind: EventKind, fn: () => void) {
    const t = this.t + delay;
    if (t > this.horizon + 1e-9) return;
    if (kind === 'periodic' && t > this.combatEnd + 1e-9) return;
    const ev = { t, seq: this.seq++, kind, fn };
    // keep sorted by (t, seq); queues are short so linear insertion is fine
    let i = this.queue.length;
    while (i > 0 && (this.queue[i - 1].t > t || (this.queue[i - 1].t === t && this.queue[i - 1].seq > ev.seq))) i--;
    this.queue.splice(i, 0, ev);
  }

  private advanceTo(time: number) {
    while (this.queue.length && this.queue[0].t <= time + 1e-9) {
      const ev = this.queue.shift()!;
      if (ev.kind === 'dot' && this.dropDots && ev.t > this.combatEnd + 1e-9) continue;
      this.t = Math.max(this.t, ev.t);
      ev.fn();
    }
    this.t = Math.max(this.t, time);
  }

  private abilityCooldown(slot: AbilitySlot) {
    const ab = this.cfg.kit.abilities[slot];
    const haste = this.sheet.total.abilityHaste;
    return (ab.cooldown(this.cfg.ranks[slot]) * 100) / (100 + haste);
  }

  private aps() {
    return attacksPerSecond(this.sheet);
  }

  /** Why an action can't be performed right now (or null if it can). */
  private blocked(a: ActionId): 'rank' | 'cast' | 'wait' | null {
    if (a === 'AA') {
      if (!this.target.targetable || this.t + 1e-9 < this.nextAttackAt) return 'wait';
      return null;
    }
    const ab = this.cfg.kit.abilities[a];
    const rank = this.cfg.ranks[a];
    if (rank <= 0) return 'rank';
    if (this.t + 1e-9 < this.readyAt[a]) return 'wait';
    if (ab.targetsEnemy && !this.target.targetable) return 'wait';
    if (ab.canCast && !ab.canCast(this, rank)) return 'cast';
    return null;
  }

  private perform(a: ActionId) {
    this.timeline.push({ t: this.t, action: a });
    if (a === 'AA') {
      const aps = this.aps();
      const windup = this.cfg.windupFraction / aps;
      this.nextAttackAt = this.t + 1 / aps;
      this.lockoutUntil = this.t + windup;
      this.push(windup, 'hit', () => this.landAttack());
      return;
    }
    const ab = this.cfg.kit.abilities[a];
    const rank = this.cfg.ranks[a];
    this.readyAt[a] = this.t + this.abilityCooldown(a);
    this.lockoutUntil = this.t + ab.lockout(rank);
    ab.cast(this, rank);
    for (const e of this.cfg.effects) e.hooks?.onCast?.(this, a);
  }

  private landAttack() {
    if (!this.target.targetable) return;
    const s = this.sheet.total;
    const first = this.attacks === 0;
    this.attacks++;
    const onHits: DamageInstance[] = [];
    const hit: AttackHit = { addOnHit: (i) => onHits.push(i), isFirstAttack: first };
    for (const e of this.cfg.effects) e.hooks?.onAttack?.(this, hit);
    this.deal({
      source: 'Basic Attack',
      effectId: 'basic',
      type: 'physical',
      raw: s.ad * expectedCritMultiplier(s.critChance, s.critDamage),
      tags: ['basic'],
    });
    for (const i of onHits) this.deal(i);
  }

  private nextInterestingTime(candidates: ActionId[]) {
    let next = Infinity;
    for (const a of candidates) {
      if (a === 'AA') next = Math.min(next, this.nextAttackAt);
      else if (this.cfg.ranks[a] > 0) next = Math.min(next, this.readyAt[a]);
    }
    if (!this.target.targetable) next = Math.min(next, this.target.untargetableUntil);
    if (this.queue.length) next = Math.min(next, this.queue[0].t);
    next = Math.min(next, this.lockoutUntil > this.t ? this.lockoutUntil : Infinity);
    return next > this.t + 1e-9 ? next : this.t + 0.05;
  }

  private result(duration: number): SimResult {
    const breakdown = [...this.rows.values()].sort((a, b) => b.total - a.total);
    return {
      total: this.totalDamage,
      duration,
      dps: duration > 0 ? this.totalDamage / duration : 0,
      breakdown,
      timeline: this.timeline,
      notes: this.notes,
    };
  }

  // ------------------------------------------------------------ modes

  /** Execute a fixed sequence of actions once. */
  runCombo(actions: ActionId[], opts: { dotTail: boolean; maxWait?: number }): SimResult {
    const maxWait = opts.maxWait ?? 30;
    for (const a of actions) {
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
          this.note(`${a} skipped: ability has no ranks.`);
          break;
        }
        if (why === 'cast') {
          this.note(`${a} skipped: cast condition not met at that point in the combo.`);
          break;
        }
        const next = this.nextInterestingTime([a]);
        if (next > giveUpAt) {
          this.note(`${a} skipped: not ready within ${maxWait}s.`);
          break;
        }
        this.advanceTo(next);
      }
    }
    // Let delayed hits (e.g. Regurgitate, W impact) resolve, along with anything before them.
    this.advanceTo(this.lockoutUntil);
    while (this.queue.some((e) => e.kind === 'hit')) {
      const nextHit = this.queue.find((e) => e.kind === 'hit')!;
      this.advanceTo(nextHit.t);
    }
    this.combatEnd = this.t;
    const end = this.t;
    if (opts.dotTail) {
      this.queue = this.queue.filter((e) => e.kind !== 'periodic');
      this.advanceTo(Infinity);
    } else {
      this.dropDots = true;
      this.queue = [];
    }
    return this.result(Math.max(end, 1e-6));
  }

  /** Fight for `duration` seconds using a priority list. */
  runSustained(priority: ActionId[], duration: number): SimResult {
    this.horizon = duration;
    this.combatEnd = duration;
    // drop anything scheduled past the horizon at init
    this.queue = this.queue.filter((e) => e.t <= duration);
    let guard = 0;
    while (this.t < duration && guard++ < 10000) {
      if (this.t + 1e-9 < this.lockoutUntil) {
        this.advanceTo(Math.min(this.lockoutUntil, duration));
        continue;
      }
      const chosen = priority.find((a) => this.blocked(a) === null);
      if (chosen) {
        this.perform(chosen);
        continue;
      }
      this.advanceTo(Math.min(this.nextInterestingTime(priority), duration));
    }
    this.advanceTo(duration);
    return this.result(duration);
  }
}

export const ALL_SLOTS = SLOTS;
