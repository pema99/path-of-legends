/**
 * Core engine types. The engine is content-agnostic: no champion, item or rune
 * names appear here. Content plugs in through `Effect` and `ChampionKit`.
 */

// ------------------------------------------------------------------- stats

export const STAT_KEYS = [
  'health',
  'mana',
  'healthRegen', // % base health regen (items) — display only for now
  'manaRegen',
  'ad',
  'ap',
  'armor',
  'mr',
  'attackSpeed', // BONUS attack speed in percent (includes level growth)
  'critChance', // percent
  'critDamage', // bonus crit damage percent on top of the 200% base
  'abilityHaste',
  'basicAbilityHaste', // Q/W/E only (Legend: Haste, Spear of Shojin)
  'ultimateHaste', // R only (Malignance, Experimental Hexplate)
  'lethality',
  'armorPenPct',
  'magicPenFlat',
  'magicPenPct',
  'moveSpeed', // flat base + flat bonus
  'moveSpeedPct',
  'lifeSteal',
  'omnivamp',
  'tenacity',
  'healShieldPower',
  'shieldReceived', // % more shielding received (Spirit Visage)
  'itemHaste',
  'goldPer10',
  'attackSpeedCap', // attacks per second allowed above the cap (Jinx passive, Kalista...)
  'adaptiveForce', // pseudo-stat: resolved into AD or AP before stage 3
] as const;

export type StatKey = (typeof STAT_KEYS)[number];
export type StatBlock = Record<StatKey, number>;

export const emptyStats = (): StatBlock =>
  Object.fromEntries(STAT_KEYS.map((k) => [k, 0])) as StatBlock;

export interface StatSheet {
  level: number;
  /** Stats from champion level alone. */
  base: StatBlock;
  /** Everything included. bonus = total - base. */
  total: StatBlock;
  baseAttackSpeed: number;
  attackSpeedRatio: number;
  /** Sum of flat additions per source kind, e.g. flatByKind.item.health (Warmog's). */
  flatByKind: Partial<Record<SourceKind, Partial<StatBlock>>>;
  /** What adaptive force resolved into. */
  adaptiveAs: 'ad' | 'ap';
}

export const bonus = (s: StatSheet, k: StatKey) => s.total[k] - s.base[k];

/** Base critical strike damage: 200% (it was 175% from V10.23 until V26.01). */
export const BASE_CRIT_DAMAGE = 2;
/** Total critical strike damage as a multiplier (2.3 = 230% with Infinity Edge's bonus). */
export const totalCritDamage = (s: StatSheet) => BASE_CRIT_DAMAGE + s.total.critDamage / 100;

/** The attack speed cap in attacks per second (3.003 since V25.S1.1; it was 2.5 before). */
export const ATTACK_SPEED_CAP = 3.003;
/** Attacks per second, capped at ATTACK_SPEED_CAP (plus any attackSpeedCap a kit grants). */
export const attacksPerSecond = (s: StatSheet) =>
  Math.min(ATTACK_SPEED_CAP + s.total.attackSpeedCap, s.baseAttackSpeed + s.attackSpeedRatio * (s.total.attackSpeed / 100));

// --------------------------------------------------------------- modifiers

export type SourceKind = 'base' | 'item' | 'rune' | 'shard' | 'kit' | 'buff';

export type ModValue = number | ((sheet: StatSheet) => number);

/**
 * add      total += v
 * mul      total *= v               (increase counts as bonus)
 * mulAll   total *= v, base *= v    (Overgrowth: "base and bonus health increased")
 * mulBonus total = base + bonus * v (Jak'Sho: "bonus armor increased by 30%")
 */
export interface Modifier {
  stat: StatKey;
  op: 'add' | 'mul' | 'mulAll' | 'mulBonus';
  value: ModValue;
  /** See DESIGN.md §4.2. Default: 1 for add, 2 for multipliers. */
  stage?: number;
  kind?: SourceKind;
  source?: string;
}

// ----------------------------------------------------------------- options

export type OptionValue = number | boolean | string;

export interface OptionDef {
  id: string;
  label: string;
  type: 'number' | 'boolean' | 'select';
  default: OptionValue;
  min?: number;
  max?: number;
  step?: number;
  choices?: { value: string; label: string }[];
  help?: string;
  /** Which metrics this option can affect (for grouping in the UI). */
  affects?: ('damage' | 'ehp')[];
}

// ------------------------------------------------------------------ damage

export type DamageType = 'physical' | 'magic' | 'true';

export type DamageTag =
  | 'basic' // the basic attack itself
  | 'onHit' // on-hit effects
  | 'ability' // champion ability damage (triggers Liandry's, Bloodletter's, Comet...)
  | 'dot'
  | 'proc'
  | 'aoe'
  | 'item'
  | 'rune';

export interface DamageInstance {
  /** Breakdown label, e.g. "Q", "Q · An Acquired Taste", "Sunfire Aegis". */
  source: string;
  /** Effect that produced it (for icons): 'kit:TahmKench', 'item:3068'... */
  effectId: string;
  type: DamageType;
  raw: number;
  tags: DamageTag[];
  /** Champion ability slot if this came from an ability (Q/W/E/R/P). */
  slot?: string;
}

export interface DealtDamage extends DamageInstance {
  amp: number;
  mitigation: number;
  final: number;
  time: number;
  /** Ability/active cast this damage belongs to (its delayed hits, ticks and pets too); 0 for none. */
  castId: number;
}

/** A heal or shield produced in a fight (`sim.heal`, `sim.shield`). */
export interface RestoreOpts {
  /** Breakdown label, e.g. "Grasp of the Undying". */
  source: string;
  effectId: string;
  slot?: string;
  /** On an ally instead of yourself. */
  ally?: boolean;
  /** Scaled by heal and shield power (default true; life steal and omnivamp aren't). */
  power?: boolean;
  /**
   * Already part of eHP as a defense contribution (e.g. Eclipse's shield): left out of eHP with
   * sustain, so it isn't counted twice.
   */
  inEhp?: boolean;
}

// ------------------------------------------------------------------ target

export interface TargetProfile {
  champion: string;
  level: number;
  maxHealth: number;
  armor: number;
  mr: number;
  bonusArmor: number;
  bonusMr: number;
  /** Starting health as a fraction of max (affects Coup de Grace, Cut Down...). */
  startHealthPct: number;
  /** Can't die: health never drops below 1 (Practice Tool target dummy). */
  undying?: boolean;
}

// -------------------------------------------------------------- simulation

/** Minimal view of the simulator handed to content code. */
export interface SimApi {
  readonly t: number;
  readonly sheet: StatSheet;
  readonly level: number;
  readonly target: TargetState;
  readonly isMelee: boolean;
  /** Deal damage now. Returns final post-mitigation damage. */
  deal(inst: DamageInstance): number;
  /** Run fn after `delay` seconds (dropped if past the simulation horizon). */
  schedule(delay: number, fn: () => void, label?: string): void;
  /** Temporary stat buff, re-resolving the stat sheet. duration=Infinity for permanent. */
  setBuff(id: string, mods: Modifier[], duration: number): void;
  clearBuff(id: string): void;
  hasBuff(id: string): boolean;
  /** Effect option value (per-effect configuration). */
  opt<T extends OptionValue>(effectId: string, optionId: string): T;
  /** Global assumption/setting value. */
  setting<T extends OptionValue>(id: string): T;
  /** Per-effect mutable state for this simulation run (created on first use). See `simState`. */
  state<T extends object>(key: SimStateKey<T>): T;
  /** Note something for the result log (e.g. "R skipped: no stacks"). */
  note(msg: string): void;
  /** Time since combat with the target began (for in-combat ramps). */
  readonly combatTime: number;
  rank(slot: AbilitySlot): number;
  /** Apply crowd control to the target; notifies onCC hooks (Aftershock, Bandlepipes). */
  applyCC(kind: CCKind, duration: number): void;
  /** Our champion dashed, blinked or leapt; notifies onDash hooks (Sudden Impact). */
  dash(): void;
  /**
   * Id of the ability or item-active cast currently running, including callbacks it scheduled
   * (projectiles, delayed explosions, ticks, pets); 0 outside any cast (attacks, periodic items).
   * "Once per cast instance" effects (Electrocute, Conqueror) key on it.
   */
  readonly castId: number;
  /** Switch melee/ranged mid-fight (Jayce, Nidalee, Elise, Gnar...); effects read `isMelee` at use time. */
  setMelee(melee: boolean): void;
  /** No basic attacks for this long (abilities can still be cast): Garen's spin, Thresh's Shackled. */
  blockAttacks(seconds: number): void;
  /** Current basic attack windup in seconds (attack speed and the champion's windup modifier). */
  attackWindup(): number;
  /** Is the ability's recast available right now (within its window)? */
  recastReady(slot: AbilitySlot): boolean;
  /** Heal yourself or an ally (tracked for the healing metrics; your health isn't simulated). */
  heal(amount: number, opts: RestoreOpts): void;
  /** Shield yourself or an ally (tracked for the shielding metrics). */
  shield(amount: number, opts: RestoreOpts): void;
  cooldownRemaining(slot: AbilitySlot): number;
  /** Reduce an ability's remaining cooldown by a fraction of its total cooldown. */
  refundCooldown(slot: AbilitySlot, fractionOfTotal: number): void;
  /**
   * Put an ability on cooldown now, overriding the one started by its cast: `base` seconds
   * before haste (its slot's haste applies). For recasts (cooldown starts after the second
   * cast), forms and stat-dependent cooldowns decided at cast time.
   */
  setCooldown(slot: AbilitySlot, base: number): void;
  /** Set the remaining cooldown directly, in seconds after haste (0 = ready now). */
  setCooldownRemaining(slot: AbilitySlot, seconds: number): void;
  /**
   * Post-effect cooldowns (wiki "cdstart = post-effect"): start the most recent cast's full
   * cooldown (after haste) now, when the effect ends. The cast time is kept, so analytical cast
   * rates count the effect's duration. Typically paired with holding the ability at cast
   * (`setCooldownRemaining(slot, window)`) so it can't be recast during the effect.
   */
  restartCooldown(slot: AbilitySlot | ItemActionId): void;
  /** Reset the basic-attack timer: the next attack can start immediately. */
  resetAttack(): void;
  /**
   * Expected crit multiplier on the current stat sheet (1 + chance × crit damage), for
   * abilities that can crit. `critDamage` overrides the total crit damage (2 = 200%; see totalCritDamage).
   */
  critMultiplier(critDamage?: number): number;
  /**
   * Damage that applies on-hit effects (Gangplank Q, Ezreal Q, Jayce Hyper Charge...):
   * runs onAttack hooks (on-hit items, runes, the champion's own on-hit passive), then
   * deals `inst` and the collected on-hits. `isAttack` (default true) says whether it also
   * counts as a basic attack for attack counters (Kraken Slayer...); it never touches the
   * attack timer.
   */
  strike(inst: DamageInstance, opts?: { isAttack?: boolean; onHitScale?: number }): number;
}

/**
 * Handle to a piece of per-simulation state (cooldowns, stacks, ...). Declare it once at
 * module level with `simState` and read it with `sim.state(key)`; each simulation run
 * gets a fresh value from `init` the first time it is read.
 */
export interface SimStateKey<T extends object> {
  /** Index into the simulator's state table (assigned by `simState`). */
  readonly slot: number;
  readonly init: (sim: SimApi) => T;
}

let stateSlots = 0;

/**
 * Declare per-simulation state for an effect:
 *
 *   const graspState = simState((sim) => ({ readyAt: sim.opt(GRASP, 'charged') ? 0 : 4 }));
 *   ...
 *   const st = sim.state(graspState);
 */
export const simState = <T extends object>(init: (sim: SimApi) => T): SimStateKey<T> => ({ slot: stateSlots++, init });

/** Number of state keys declared so far (sizes the simulator's state table). */
export const simStateCount = () => stateSlots;

export type CCKind = 'slow' | 'silence' | 'stun' | 'knockup' | 'suppress' | 'root' | 'fear' | 'charm' | 'taunt' | 'sleep';
/** Immobilizing crowd control (Aftershock, Glacial Augment, Imperial Mandate...): everything but slows and silences. */
export const isImmobilize = (k: CCKind) => k !== 'slow' && k !== 'silence';

export interface TargetState {
  readonly profile: TargetProfile;
  hp: number;
  readonly maxHp: number;
  /** Untargetable until this time (e.g. Devoured). */
  untargetableUntil: number;
  readonly targetable: boolean;
  /** Named stack counters with expiry. */
  getStacks(key: string): number;
  addStacks(key: string, n: number, max: number, duration: number): number;
  setStacks(key: string, n: number, duration: number): void;
  clearStacks(key: string): void;
  /** Arbitrary debuff flags with expiry. */
  setDebuff(key: string, duration: number): void;
  hasDebuff(key: string): boolean;
}

export interface AttackHit {
  /** Add an on-hit damage instance that lands with this attack. */
  addOnHit(inst: DamageInstance): void;
  /** On-hit instances added so far by this attack's hooks (e.g. for Guinsoo's Phantom Hit). */
  readonly onHits: readonly DamageInstance[];
  readonly isFirstAttack: boolean;
  /**
   * The attack's own damage, adjustable by hooks (empowered attacks, Jinx rockets...):
   * raw = AD × multiplier (× expected crit when canCrit) + flat. Undefined for `sim.strike`
   * (an ability applying on-hits), whose damage the ability sets itself.
   */
  readonly basic?: {
    multiplier: number;
    flat: number;
    type: DamageType;
    canCrit: boolean;
    source: string;
    /** Also tagged as spell damage (Darius W, Nasus Q...): triggers ability-damage effects too. */
    spell?: boolean;
  };
}

export interface SimHooks {
  /** Called once at fight start. */
  init?(sim: SimApi): void;
  /** A basic attack is landing: add on-hit effects. */
  onAttack?(sim: SimApi, hit: AttackHit): void;
  /** A champion ability was cast (after its own effects were applied). */
  onCast?(sim: SimApi, slot: string): void;
  /** We dashed, blinked or leapt (reported by champion kits via `sim.dash()`). */
  onDash?(sim: SimApi): void;
  /** Crowd control was applied to the target by us. */
  onCC?(sim: SimApi, kind: CCKind, duration: number): void;
  /** Amplification of a heal or shield we give, as a fraction (Axiom Arcanist on ultimates). */
  restoreAmp?(sim: SimApi, type: 'heal' | 'shield', opts: RestoreOpts): number;
  /** We healed or shielded (after heal and shield power): Shield Bash arms on our own shields. */
  onRestore?(sim: SimApi, type: 'heal' | 'shield', amount: number, ally: boolean): void;
  /** Called after every damage instance is applied. */
  onDamage?(sim: SimApi, dealt: DealtDamage): void;
  /** Damage amplification for an instance, as a fraction (0.06 = +6%). */
  amp?(sim: SimApi, inst: DamageInstance): number;
  /** Resist reduction applied by this effect to the target. */
  resistReduction?(
    sim: SimApi,
    type: 'physical' | 'magic',
  ): { flat?: number; pct?: number } | undefined;
  /** Periodic callback while in combat (Sunfire ticks, Unending Despair). */
  periodic?: { interval: number; first?: number; fn(sim: SimApi): void };
}

// ----------------------------------------------------------------- defense

export interface DefenseContext {
  sheet: StatSheet;
  opt<T extends OptionValue>(optionId: string): T;
  setting<T extends OptionValue>(id: string): T;
  rank(slot: string): number;
  isMelee: boolean;
}

export interface DefenseContribution {
  /** Generic shield that absorbs any damage (or a heal counted once): scaled by heal and shield power. */
  shield?: number;
  /** An ally's shield or heal on you: only healing and shielding received scales it, not your power. */
  allyShield?: number;
  /** Bonus or temporary health (Mega Gnar, Dominus): like a shield, but heal and shield power don't scale it. */
  health?: number;
  /** Shields restricted to one damage type. */
  magicShield?: number;
  physicalShield?: number;
  /**
   * Multiplicative damage reduction fractions (0.1 = 10% less damage). `basic` applies to the
   * basic-attack share of incoming physical damage, `crit` to its critical-strike share.
   */
  reduction?: Partial<Record<DamageType | 'all' | 'basic' | 'crit', number>>;
  /** Temporary bonus resists (e.g. Aftershock). */
  armor?: number;
  mr?: number;
  /** Grey-health style multiplier on the health pool: pool *= (1 + x). */
  healthPoolMultiplier?: number;
  /** Labelled lines for the UI breakdown. Lazy: only built for display, never in the optimizer. */
  describe?: () => string[];
}

// ------------------------------------------------------------------ effects

export interface EffectContext {
  level: number;
  isMelee: boolean;
  gameMinute: number;
  selfHealthPct: number;
  /** Ids of items in the current build (Jack of All Trades etc.). */
  itemIds: number[];
  /** Ability rank (0 = not learned): for rank-based passive stats (Annie R penetration). */
  rank(slot: AbilitySlot): number;
  itemStatKeys: Set<string>;
  opt<T extends OptionValue>(optionId: string): T;
  setting<T extends OptionValue>(id: string): T;
}

// ----------------------------------------------------------------- analytical (closed form)

/**
 * What happens over a stretch of fight, as counts: closed-form effects scale with them. The DPS
 * model uses one second of steady state (counts are rates); combos use the combo's own counts,
 * from a fresh start (cooldowns and charges ready).
 */
export interface AnalyticWindow {
  /** Seconds covered (1 for the steady state). */
  duration: number;
  /** Fight start (combo) rather than steady state (DPS). */
  fresh: boolean;
  /** Basic attacks, counting attacks abilities perform (on-hit applications); `autos`: plain attacks only. */
  attacks: number;
  autos: number;
  /** Champion ability casts, in total and by slot. */
  casts: number;
  castsBySlot: Partial<Record<AbilitySlot, number>>;
  /** Ability damage instances (on-ability-hit effects). */
  abilityHits: number;
  /** Crowd control applied (slows and immobilizes), and immobilizes alone. */
  cc: number;
  immobilizes: number;
  /** Dashes and blinks. */
  dashes: number;
  /** Actions in the rotation or combo. */
  used: ReadonlySet<ActionId>;
  /** A combo's timeline: when each press and plain attack starts (s). */
  castTimes?: Partial<Record<AbilitySlot, number[]>>;
  autoTimes?: number[];
  /** A combo's attacks, plain and within abilities (strikes), by start time, and their on-hit effectiveness. */
  attackTimes?: number[];
  attackWeights?: number[];
  /** When each of `attackTimes` hits (a basic attack after its windup and any travel). */
  attackHits?: number[];
  /** A combo's presses in order (attacks as 'AA'), with their start times. */
  presses?: { a: ActionId; t: number }[];
  /** Item active uses. */
  itemActions: Partial<Record<ItemActionId, number>>;
}

/** Pre-mitigation damage by type. */
export type DamageAmounts = Partial<Record<DamageType, number>>;

/** Damage of one row: its own label and flags. */
export interface AnalyticPart extends DamageAmounts {
  source?: string;
  aoe?: boolean;
  onHit?: boolean;
  basic?: boolean;
}
export type AnalyticDamage = DamageAmounts | AnalyticPart[];

/** A heal or shield in closed form (before heal and shield power, like RestoreOpts). */
export interface AnalyticRestore {
  type: 'heal' | 'shield';
  amount: number;
  /** Row label (defaults to the ability's or effect's name). */
  source?: string;
  ally?: boolean;
  /** Already counted in eHP. */
  inEhp?: boolean;
  /** Scaled by heal and shield power (default true). */
  power?: boolean;
}

export interface AnalyticContext {
  sheet: StatSheet;
  target: TargetProfile;
  level: number;
  isMelee: boolean;
  rank(slot: AbilitySlot): number;
  opt<T extends OptionValue>(optionId: string): T;
  setting<T extends OptionValue>(id: string): T;
  /** Post-mitigation multiplier of a damage type (resists, shred, penetration, amps); 1 while those are being computed. */
  mult(type: DamageType): number;
  /** The target's average health over the window, and at its end, as fractions of max. */
  targetHp: number;
  targetHpEnd: number;
  /** In a combo, the target's health `t` seconds in (falling linearly); in a rotation, the average. */
  targetHpAt(t: number): number;
  /** Share of the window the target spends below a fraction of its max health. */
  targetBelow(fraction: number): number;
  /** Post-mitigation damage of the other rows over the window, and of their on-hit effects (not the attacks themselves), for `late` effects; 0 otherwise. */
  dealt: number;
  dealtOnHit: number;
  /** Of it: champion ability damage (Q/W/E/R rows), and pre-mitigation damage by type. */
  dealtAbility: number;
  dealtRaw: Record<DamageType, number>;
  /** Heals and shields on allies so far (amounts after power, and how many), for `late` effects. */
  allyRestores: { heal: number; shield: number; count: number };
  /** Shields on yourself so far (amount after power, and how many), for `late` effects. */
  selfShields: { amount: number; count: number };
}

/** An effect's closed-form contribution: expected values, not a simulation. */
export interface EffectAnalytic {
  /** Average stat changes over the fight (buff uptime × buff), applied before everything else. */
  stats?(ctx: AnalyticContext, w: AnalyticWindow): Modifier[];
  /** Pre-mitigation damage this effect adds over the window (on-hits, procs, burns, immolates). */
  damage?(ctx: AnalyticContext, w: AnalyticWindow): AnalyticDamage;
  /** Evaluated after the other effects, reading `ctx.dealt`. */
  late?: boolean;
  /** Its damage is on-hit (life steal applies) / area damage (hits nearby enemies too). */
  onHit?: boolean;
  aoe?: boolean;
  /** Heals and shields over the window. */
  restore?(ctx: AnalyticContext, w: AnalyticWindow): AnalyticRestore[];
  /** A kit's plain basic attack: pre-mitigation damage of one (a number: physical; default AD × expected crit). */
  autoAttack?(ctx: AnalyticContext, w: AnalyticWindow): number | AnalyticPart;
  /** Adjusts the window's counts (a kit's extra attacks, hits...). */
  adjust?(ctx: AnalyticContext, w: AnalyticWindow): void;
  /** Bonus attack speed while Spellblade is armed (Lich Bane): a combo's timeline runs faster then. */
  armedAttackSpeed?: number;
  /** A form-swapping kit's share of attacks made in melee form (items and runes then use its majority). */
  meleeShare?(ctx: AnalyticContext, w: AnalyticWindow): number;
  /** Amplifies heals and shields (like the `restoreAmp` hook). */
  restoreAmp?(ctx: AnalyticContext, type: 'heal' | 'shield', ally: boolean, w: AnalyticWindow, slot?: string): number;
  /** How much faster an ability's cooldown (`cd` s after haste) progresses on average (1 = normal). */
  cooldownRate?(ctx: AnalyticContext, slot: AbilitySlot, immobilizes: boolean, cd: number): number;
  /** Its damage is basic attack damage (amplified like basic attacks). */
  basic?: boolean;
  /** Damage amplification as fractions, by type or for all damage. */
  /** Damage amplification; `ability` applies to the champion's ability damage only, `basic` to basic attack damage, `R`/`Raoe` to the ultimate's (single-target / area). */
  amp?(ctx: AnalyticContext, w: AnalyticWindow): Partial<Record<DamageType | 'all' | 'ability' | 'basic' | 'R' | 'Raoe', number>>;
  /** Average resist reduction on the target. */
  shred?(ctx: AnalyticContext, type: 'physical' | 'magic', w: AnalyticWindow): { flat?: number; pct?: number } | undefined;
}

/** A champion ability in closed form. */
export interface AbilityAnalytic {
  /** Pre-mitigation damage of one full use (recasts included), on average; parts for separate rows. */
  damage(rank: number, ctx: AnalyticContext, w: AnalyticWindow): AnalyticDamage;
  /** Damage instances per use (on-ability-hit effects). Default 1. */
  hits?: number | ((rank: number, ctx: AnalyticContext) => number);
  /** Basic attacks (on-hit applications) the ability performs per use, besides its own damage. */
  attacks?: number | ((rank: number, ctx: AnalyticContext) => number);
  /** Their on-hit effectiveness (default 1: Urgot's Purge 50%), or one per attack in order. */
  onHitScale?: number | ((rank: number, ctx: AnalyticContext) => number | number[]);
  /** Seconds between them, and from the cast to the first (a combo's attack timeline; default 0). */
  attackSpacing?: number | ((rank: number, ctx: AnalyticContext) => number);
  attackDelay?: number | ((rank: number, ctx: AnalyticContext) => number);
  /** Seconds from the cast that basic attacks are blocked while casting stays free (Purge). */
  blocksAttacks?: number | ((rank: number, ctx: AnalyticContext) => number);
  /** Time locked out per use, when not the ability's `lockout` (channels, recasts). */
  lockout?(rank: number, ctx: AnalyticContext): number;
  /** Area damage: hits nearby enemies too. */
  aoe?: boolean;
  /** Slows and immobilizes applied per use, and how many of them immobilize. */
  cc?: number;
  immobilize?: number;
  /** Dashes or blinks per use. */
  dash?: number;
  /** Heals and shields of one use. */
  restore?(rank: number, ctx: AnalyticContext, w: AnalyticWindow): AnalyticRestore[];
  /** Average cooldown before haste, when not `cooldown` (refunds, charges). */
  cooldown?(rank: number, ctx: AnalyticContext): number;
  /**
   * In a combo, the base cooldown after its `use`-th use (0-based) cast at `t`, when it changes along
   * the way (Rampage stacks, All Out); `castTimes`: the casts so far. Replaces `period` there.
   */
  comboCooldown?(rank: number, ctx: AnalyticContext, use: number, t: number, castTimes: Partial<Record<AbilitySlot, number[]>>): number;
  /**
   * In a combo, each press of a use: the wait after the previous press (`gap`), its lockout and
   * how long attacks stay blocked from it (instead of `lockout` split over the presses).
   */
  comboPresses?(rank: number, ctx: AnalyticContext): { gap?: number; lockout: number; block?: number }[];
  /**
   * In a combo, cooldowns this one cuts `delay` after its cast, by `fraction` of their total
   * (never below that moment): a dagger picked up.
   */
  refundsCooldown?(rank: number, ctx: AnalyticContext): { slot: AbilitySlot; fraction: number; delay: number }[];
  /** In a combo, abilities whose cooldowns this one ends (once its cast time is over). */
  resetsCooldowns?: AbilitySlot[];
  /** Time between uses, overriding the cooldown after haste (`cd`): resource limits. `w`: a first estimate of the window, when there is one. */
  period?(rank: number, ctx: AnalyticContext, cd: number, w: AnalyticWindow | undefined): number;
  /** Seconds added to the time between uses, not affected by haste (cooldown starting late). */
  cycleExtra?(rank: number, ctx: AnalyticContext): number;
  /** Charges (a combo can use them back to back; DPS: the cooldown is the recharge time). */
  charges?: number;
  /** Combo presses per full use (default: 2 with a recast, else 1). */
  presses?: number;
  /**
   * Attack timer resets per use: cast right after an attack's windup, each brings the next attack
   * forward (DPS). Set (even 0: no gain in a rotation), a combo's next attack follows the cast at once.
   */
  resets?: number;
}

export interface Effect {
  id: string;
  name: string;
  kind: SourceKind;
  icon?: string;
  options?: OptionDef[];
  /** Simplifications / caveats, shown in the UI. */
  notes?: string[];
  /** Global assumption ids this effect's behavior depends on. */
  assumptions?: string[];
  modifiers?(ctx: EffectContext): Modifier[];
  hooks?: SimHooks;
  defense?(ctx: DefenseContext): DefenseContribution | undefined;
  /** An activated effect (item actives). Usable as an action: `item:<id>`. */
  active?: ActiveDef;
  /** Closed-form description for the Analytical model (see AnalyticWindow). */
  analytic?: EffectAnalytic;
}

/**
 * An item active. In combos it is an explicit action; in the DPS rotation it is used on
 * cooldown or ignored (global setting). Actives use *item haste*, and don't count as
 * casting an ability (no Spellblade, no ability-damage triggers).
 */
export interface ActiveDef {
  name: string;
  /** Base cooldown in seconds (before item haste). */
  cooldown: number;
  /** Time the champion is locked out after using it. Default 0. */
  lockout?: number;
  /** Needs a targetable enemy (damaging actives). */
  targetsEnemy: boolean;
  /** Slows and immobilizes it applies (closed-form Analytical). */
  cc?: number;
  cast(sim: SimApi): void;
}

// ------------------------------------------------------------ champion kits

export type AbilitySlot = 'Q' | 'W' | 'E' | 'R';
/** An item active, by effect id (e.g. `item:3146`). */
export type ItemActionId = `item:${number}`;
export type ActionId = AbilitySlot | 'AA' | ItemActionId;
export const isItemAction = (a: string): a is ItemActionId => a.startsWith('item:');

/**
 * A second cast of the same ability within a window (Lee Sin Q2, Akali E2...). Pressing the
 * slot again while the window is open performs the recast instead of the first cast.
 */
export interface RecastDef {
  /** Seconds after the first cast during which the recast is available (a function: from the cast). */
  window: number | ((sim: SimApi, rank: number) => number);
  /** Recasts available within the window (Evelynn Q: 3). Default 1. */
  count?: number;
  /** Minimum time between two recasts (Evelynn's barrage cooldown). Default 0. */
  gap?(sim: SimApi, rank: number): number;
  /** Extra condition (e.g. "Q1 hit"). Default: always. */
  canRecast?(sim: SimApi, rank: number): boolean;
  lockout?(rank: number, sheet?: StatSheet, sim?: SimApi): number;
  cast(sim: SimApi, rank: number): void;
  /** The ability's cooldown starts on the recast (or when the window expires), not the first cast. */
  cooldownOnRecast?: boolean;
}

export interface AbilityDef {
  slot: AbilitySlot;
  name: string;
  icon: string;
  maxRank: number;
  /** Does it deal damage / need a targetable enemy? */
  targetsEnemy: boolean;
  /**
   * Base cooldown (before ability haste). In simulation `sheet` and `sim` are given
   * (stat-scaled cooldowns, form-dependent cooldowns).
   */
  cooldown(rank: number, sheet?: StatSheet, sim?: SimApi): number;
  /** Time the champion is locked out after casting. In simulation `sheet` and `sim` are given. */
  lockout(rank: number, sheet?: StatSheet, sim?: SimApi): number;
  /** Cooldown unaffected by ability haste (Yasuo Q, static per-target cooldowns). */
  noHaste?: boolean;
  /** Castable without a rank in this slot right now (Nidalee's cougar spells only need R). */
  usableUnranked?(sim: SimApi): boolean;
  /** False for casts that don't count as casting an ability (Jayce/Nidalee/Elise form swaps): no Spellblade, no onCast hooks. */
  isCast?: boolean;
  recast?: RecastDef;
  /** Closed-form description for the Analytical model. */
  analytic?: AbilityAnalytic;
  /** Per-form names and icons, for champions whose abilities change with form (display only). */
  forms?: { name: string; icon: string }[];
  canCast?(sim: SimApi, rank: number): boolean;
  /** Apply the ability. Return a cooldown override (after haste) if needed. */
  cast(sim: SimApi, rank: number): void;
  /** Tooltip lines for the given rank and sheet. */
  describe?(rank: number, sheet: StatSheet, target: TargetProfile): string[];
}

/**
 * How ability points work, when not the standard (R at 6/11/16, ranks cost a point each).
 * Max ranks come from each AbilityDef.maxRank.
 */
export interface RankRules {
  /** Levels at which each R rank unlocks. Default [6, 11, 16]. Karma, Jayce...: [1, 6, 11, 16]. */
  ultLevels?: number[];
  /** R ranks are granted automatically and don't spend skill points (Jayce, Elise, Nidalee). */
  freeUlt?: boolean;
  /** Only the first N R ranks are free (Karma: 1, at level 1). */
  freeUltRanks?: number;
  /**
   * R is leveled like a basic ability (one rank per two levels, costs a point, basic-ability
   * haste): Udyr. Auto-leveling puts it after the max order unless the order includes it.
   */
  ultIsBasic?: boolean;
  /**
   * Basic ranks also unlock at levels 2 and 3 (one per level up to 3, then one per two levels):
   * Aphelios, whose stat points have no R rank competing for them (wiki: rank 6 at level 9).
   */
  fastBasicRanks?: boolean;
}

export interface ChampionKit {
  key: string;
  /** Melee or ranged by level, when it changes (Kayle turns ranged at 6). Default: the champion data. */
  isMelee?(level: number): boolean;
  /** Non-standard ability point rules. */
  ranks?: RankRules;
  /** The champion's passive and any always-on behavior. */
  effect: Effect;
  abilities: Record<AbilitySlot, AbilityDef>;
  passive: { name: string; icon: string; describe?(sheet: StatSheet, level: number): string[] };
  /** Default "max order" for auto-leveling abilities (R handled separately). */
  defaultMaxOrder: AbilitySlot[];
  defaultCombo: ActionId[];
  defaultPriority: ActionId[];
  /** Hook to modify a basic attack (e.g. passive on-hit). Usually via effect.hooks. */
}
