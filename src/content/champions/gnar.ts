/**
 * Gnar — values from CommunityDragon gnar.bin.json (reference/kits/Gnar.json, 16.24), mechanics
 * from the League Wiki (Template:Data_Gnar/*).
 *
 * Two forms share the Q/W/E slots and their cooldowns: Mini Gnar (Boomerang Throw, Hyper,
 * Hop; ranged) and Mega Gnar (Boulder Toss, Wallop, Crunch, GNAR!; melee). Rage builds in Mini
 * form; at 100 the next ability is cast in Mega form and transforms him (Hop transforms on
 * landing, with a Crunch), or he transforms by himself after 4 s. Mega lasts 15 s, then Gnar is
 * "tired" (no Rage) for 15 s. Wallop and GNAR! only exist in Mega form: casting them (only
 * possible at full Rage from Mini) transforms.
 */
import { growthFactor } from '../../engine/stats';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type Modifier, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { formIcon, hit, kitIcon } from './shared';

const ID = 'kit:Gnar';
type Form = 'mini' | 'mega';

// Rage Gene
const MEGA_DURATION = 15;
const TIRED_DURATION = 15;
const RAGE_WINDOW = 4; // at 100 Rage, Mega abilities are available for 4 s, then he transforms anyway
const RAGE_TICK = 0.5;
const RAGE_Q = 0.25; // Boomerang Throw vs champions: 25% of the passive amount
const RAGE_AA = 0.5; // on-hit attacks vs champions: 50%
const MEGA = 'gnar.mega';
// Mega stats: base + growth per level (game data 100→831 HP, 6→48.5 AD, 3.5→54.5 armor,
// 3.5→63 MR; Mega attack speed growth 0.5% vs Mini's 6%).
const MEGA_HP: [number, number] = [100, 43];
const MEGA_AD: [number, number] = [6, 2.5];
const MEGA_ARMOR: [number, number] = [3.5, 3];
const MEGA_MR: [number, number] = [3.5, 3.5];
const MEGA_AS_GROWTH = -5.5;

// Q
const Q_CD = [16, 14.5, 13, 11.5, 10];
const MQ_BASE = [5, 45, 85, 125, 165];
const MQ_AD = 1.35;
const MQ_RETURN = 0.5;
const MQ_REFUND = 0.4;
const MQ_CAST = 0.25;
const MQ_HIT = 0.25; // outbound flight (2500 speed)
const MQ_RETURN_HIT = 0.9;
const MQ_CATCH = 1.25;
const BQ_BASE = [45, 90, 135, 180, 225];
const BQ_AD = 1.5;
const BQ_REFUND = 0.7;
const BQ_CAST = 0.5;
const BQ_HIT = 0.35;
const BQ_PICKUP = 1; // walking to the boulder after it lands
// W
const HYPER = 'gnar.hyper';
const HYPER_DURATION = 3.5;
const HYPER_BASE = [0, 10, 20, 30, 40];
const HYPER_PCT = [0.06, 0.08, 0.1, 0.12, 0.14];
const WALLOP_BASE = [45, 75, 105, 135, 165];
const WALLOP_CD = 7;
const WALLOP_CAST = 0.6;
const WALLOP_STUN = 1.25;
// E
const E_CD = [22, 19.5, 17, 14.5, 12];
const HOP_BASE = [50, 85, 120, 155, 190];
const HOP_AS = [40, 45, 50, 55, 60];
const HOP_AS_DURATION = 6;
const HOP_BUFF = 'gnar.hop';
const CRUNCH_BASE = [80, 115, 150, 185, 220];
const E_HP = 0.06;
const E_TRAVEL = 0.6;
// R
const R_BASE = [200, 300, 400];
const R_CD = [90, 60, 30];
const R_CAST = 0.25;
const R_WALL = 1.5;
const R_CC = [1.25, 1.5, 1.75];

const megaStat = ([b, g]: [number, number], level: number) => b + g * growthFactor(Math.min(level, 18));
export const megaHealth = (level: number) => megaStat(MEGA_HP, level);
const rageAmount = (level: number) => (level >= 11 ? 11 : level >= 7 ? 7 : 4);

const megaMods = (level: number): Modifier[] => [
  { stat: 'health', op: 'add', value: megaHealth(level), kind: 'kit', source: 'Mega Gnar' },
  { stat: 'ad', op: 'add', value: megaStat(MEGA_AD, level), kind: 'kit', source: 'Mega Gnar' },
  { stat: 'armor', op: 'add', value: megaStat(MEGA_ARMOR, level), kind: 'kit', source: 'Mega Gnar' },
  { stat: 'mr', op: 'add', value: megaStat(MEGA_MR, level), kind: 'kit', source: 'Mega Gnar' },
  { stat: 'attackSpeed', op: 'add', value: MEGA_AS_GROWTH * growthFactor(Math.min(level, 18)), kind: 'kit', source: 'Mega Gnar' },
];

const boomerang = (rank: number, s: StatSheet) => rankValue(MQ_BASE, rank) + MQ_AD * s.total.ad;
const boulder = (rank: number, s: StatSheet) => rankValue(BQ_BASE, rank) + BQ_AD * s.total.ad;
const hyperDamage = (rank: number, s: StatSheet, maxHp: number) =>
  rankValue(HYPER_BASE, rank) + rankValue(HYPER_PCT, rank) * maxHp + s.total.ap;
const wallop = (rank: number, s: StatSheet) => rankValue(WALLOP_BASE, rank) + s.total.ad;
const hop = (rank: number, s: StatSheet) => rankValue(HOP_BASE, rank) + E_HP * s.total.health;
const crunch = (rank: number, s: StatSheet) => rankValue(CRUNCH_BASE, rank) + E_HP * s.total.health;
/** GNAR!: 200–400 (+100% AP) (+50% bonus AD); `megaAd` is the Mega form's AD, base AD in game. */
const gnarR = (rank: number, s: StatSheet, megaAd = 0) =>
  rankValue(R_BASE, rank) + s.total.ap + 0.5 * Math.max(0, bonus(s, 'ad') - megaAd);

const gnarState = simState((sim) => {
  const start = sim.opt<string>(ID, 'startForm');
  return {
    form: 'mini' as Form,
    rage: start === 'mini' ? 0 : 100,
    /** Mega form (or the full-Rage window) ends at this time; ids cancel stale timers. */
    megaId: 0,
    windowId: 0,
    tiredUntil: -1,
    hopping: false,
    startMega: start === 'mega',
  };
});
type GnarState = ReturnType<typeof gnarState.init>;

const rageFull = (st: GnarState) => st.form === 'mini' && st.rage >= 100;

function toMini(sim: SimApi, st: GnarState) {
  st.form = 'mini';
  st.rage = 0;
  st.tiredUntil = sim.t + TIRED_DURATION;
  sim.clearBuff(MEGA);
  sim.setMelee(false);
}

function toMega(sim: SimApi, st: GnarState) {
  if (st.form === 'mega') return;
  st.form = 'mega';
  st.rage = 0;
  st.hopping = false;
  sim.target.clearStacks(HYPER);
  sim.setBuff(MEGA, megaMods(sim.level), MEGA_DURATION);
  sim.setMelee(true);
  const id = ++st.megaId;
  // 'dot' so the pending revert doesn't extend a combo's duration.
  sim.schedule(MEGA_DURATION, () => {
    if (st.megaId === id && st.form === 'mega') toMini(sim, st);
  }, 'dot');
}

function gainRage(sim: SimApi, st: GnarState, amount: number) {
  if (st.form !== 'mini' || st.rage >= 100 || sim.t < st.tiredUntil) return;
  st.rage = Math.min(100, st.rage + amount);
  if (st.rage >= 100) openRageWindow(sim, st);
}

/** At full Rage Gnar transforms by himself after 4 s unless an ability does it first. */
function openRageWindow(sim: SimApi, st: GnarState) {
  const id = ++st.windowId;
  sim.schedule(RAGE_WINDOW, () => {
    if (st.windowId === id && rageFull(st) && !st.hopping) toMega(sim, st);
  }, 'dot');
}

/** If Gnar is at full Rage, this ability is cast in Mega form: transform first. */
function castsMega(sim: SimApi, st: GnarState) {
  if (rageFull(st)) toMega(sim, st);
  return st.form === 'mega';
}

/** A Hyper stack from a Mini Gnar hit; the third deals bonus magic damage. */
function hyperStack(sim: SimApi): number {
  const rank = sim.rank('W');
  if (rank <= 0 || sim.state(gnarState).form !== 'mini') return 0;
  if (sim.target.addStacks(HYPER, 1, 3, HYPER_DURATION) < 3) return 0;
  sim.target.clearStacks(HYPER);
  return hyperDamage(rank, sim.sheet, sim.target.maxHp);
}
const hyperHit = (raw: number) => hit(ID, 'W', 'W · Hyper', 'magic', raw, ['proc']);
function abilityHyper(sim: SimApi) {
  const raw = hyperStack(sim);
  if (raw > 0) sim.deal(hyperHit(raw));
}

/**
 * Gnar's forms in closed form. A rotation cycles: Mini Gnar builds 100 Rage (ticking, attacks and
 * Boomerang Throw), transforms (Wallop or GNAR! right away), 15 s of Mega, then 15 s tired. A
 * combo stays in its starting form (it lasts under 15 s).
 */
function megaShare(ctx: AnalyticContext, w?: AnalyticWindow) {
  if (w?.fresh) return ctx.opt<string>('startForm') === 'mini' ? 0 : 1;
  const amount = rageAmount(ctx.level);
  // Before the window is known (cast rates), from the attack speed.
  const attacks = w ? w.autos / w.duration : attacksPerSecond(ctx.sheet);
  const q = w ? (w.castsBySlot.Q ?? 0) / w.duration : 0.1;
  const rate = amount / 2 + RAGE_AA * amount * attacks + RAGE_Q * amount * q;
  const build = 100 / Math.max(1e-9, rate);
  return MEGA_DURATION / (MEGA_DURATION + TIRED_DURATION + build);
}
const megaCycle = (ctx: AnalyticContext) => MEGA_DURATION / Math.max(1e-9, megaShare(ctx));
/** Hyper: every 3rd Mini Gnar hit (attacks, Boomerang Throw, Hop). */
const hyperProcs = (ctx: AnalyticContext, w: AnalyticWindow) => {
  const mini = 1 - megaShare(ctx, w);
  const hits = mini * (w.autos + 2 * (w.castsBySlot.Q ?? 0) + (w.castsBySlot.E ?? 0));
  return w.fresh ? Math.floor(hits / 3) : hits / 3;
};

const effect: Effect = {
  id: ID,
  name: 'Gnar',
  kind: 'kit',
  analytic: {
    // Mega Gnar is melee. A combo starting at full Rage: the attacks after the first ability (it transforms).
    meleeShare: (ctx, w) => {
      if (!w.fresh || !w.castTimes || ctx.opt<string>('startForm') !== 'rage') return megaShare(ctx, w);
      const first = Math.min(...Object.values(w.castTimes).flatMap((ts) => ts ?? []));
      const hits = w.autoTimes ?? [];
      return hits.length ? hits.filter((t) => t >= first).length / hits.length : 1;
    },
    damage: (ctx, w) => (ctx.rank('W') > 0 ? [{ source: 'W · Hyper', magic: hyperProcs(ctx, w) * hyperDamage(ctx.rank('W'), ctx.sheet, ctx.target.maxHealth) }] : {}),
    // Mega Gnar's stats for its share of the time.
    stats: (ctx, w) => {
      const k = megaShare(ctx, w);
      return k > 0 ? megaMods(ctx.level).map((m) => ({ ...m, value: (m.value as number) * k })) : [];
    },
  },
  options: [
    {
      id: 'startForm',
      label: 'Rage at the start of the fight',
      type: 'select',
      default: 'rage',
      choices: [
        { value: 'rage', label: 'Mini Gnar, full Rage (next ability transforms)' },
        { value: 'mini', label: 'Mini Gnar, no Rage' },
        { value: 'mega', label: 'Already Mega Gnar' },
      ],
      affects: ['damage'],
      help: 'Rage then builds in combat (passive ticks, attacks, Boomerang Throw); Mega lasts 15 s, then 15 s without Rage.',
    },
    {
      id: 'rWall',
      label: 'GNAR! knocks the target into a wall (+50% damage, stun)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'qReturn',
      label: 'Boomerang Throw also hits on the way back (50%)',
      type: 'boolean',
      default: false,
      affects: ['damage'],
    },
    {
      id: 'qRefund',
      label: 'Catch the boomerang / pick up the boulder (cooldown refund)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Refunds 40% (boomerang) or 70% (boulder) of the cooldown.',
    },
    {
      id: 'megaEhp',
      label: 'eHP in Mega Gnar form (bonus health, armor and MR)',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Rage ticks as if Gnar deals or takes damage the whole fight; it doesn\'t decay.',
    'Mega Gnar\'s stats count as bonus stats for items (in game they are base stats).',
  ],
  hooks: {
    init(sim) {
      const st = sim.state(gnarState);
      if (st.startMega) toMega(sim, st);
      else if (rageFull(st)) openRageWindow(sim, st);
      else sim.setMelee(false);
    },
    onAttack(sim, h) {
      const st = sim.state(gnarState);
      if (st.form !== 'mini') return;
      gainRage(sim, st, RAGE_AA * rageAmount(sim.level));
      const raw = hyperStack(sim);
      if (raw > 0) h.addOnHit(hyperHit(raw));
    },
    periodic: {
      interval: RAGE_TICK,
      fn(sim) {
        // 4/7/11 Rage over 2 s while dealing or taking damage.
        gainRage(sim, sim.state(gnarState), (rageAmount(sim.level) * RAGE_TICK) / 2);
      },
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('megaEhp')) return undefined;
    const lvl = ctx.sheet.level;
    const hp = megaHealth(lvl);
    const armor = megaStat(MEGA_ARMOR, lvl);
    const mr = megaStat(MEGA_MR, lvl);
    return {
      health: hp,
      armor,
      mr,
      describe: () => [`Mega Gnar: +${fmt(hp)} health, +${fmt(armor, 1)} armor, +${fmt(mr, 1)} magic resist`],
    };
  },
};

const icon = (slot: 'Q' | 'W' | 'E' | 'R') => kitIcon('Gnar', slot);
const formOf = (sim?: SimApi) => {
  if (!sim) return 'mini';
  const st = sim.state(gnarState);
  return st.form === 'mega' || rageFull(st) ? 'mega' : 'mini';
};

export const gnar: ChampionKit = {
  key: 'Gnar',
  effect,
  passive: {
    name: 'Rage Gene',
    icon: kitIcon('Gnar', 'P'),
    describe(_sheet, level) {
      return [
        `Gains ${rageAmount(level)} Rage per 2 s in combat (+50% of that per attack, +25% per Boomerang Throw); at 100 the next ability transforms.`,
        `Mega Gnar (15 s): +${fmt(megaHealth(level))} health, +${fmt(megaStat(MEGA_AD, level), 1)} AD, +${fmt(megaStat(MEGA_ARMOR, level), 1)} armor, +${fmt(megaStat(MEGA_MR, level), 1)} MR, melee.`,
        `After Mega form ends: ${TIRED_DURATION} s without Rage gain. Mini Gnar is ranged; Mega Gnar is melee.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  // Full Rage: Hop in (transforms, Crunch), GNAR! into a wall, Wallop, Boulder Toss.
  defaultCombo: ['AA', 'E', 'R', 'AA', 'W', 'AA', 'Q', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'E', 'AA'],
  abilities: {
    // Boomerang Throw: "throws a boomerang dealing 5–165 (+135% AD) physical damage; on the way
    // back it deals 50% to subsequent targets. Catching it refunds 40% of the cooldown."
    // Boulder Toss: "throws a boulder dealing 45–225 (+150% AD) physical damage to nearby
    // enemies; picking it up refunds 70% of the cooldown."
    Q: {
      slot: 'Q',
      name: 'Boomerang Throw / Boulder Toss',
      icon: icon('Q'),
      forms: [
        { name: 'Boomerang Throw', icon: icon('Q') },
        { name: 'Boulder Toss', icon: formIcon('Gnar', 'GnarBig_Q') },
      ],
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: (_r, _s, sim) => (formOf(sim) === 'mega' ? BQ_CAST : MQ_CAST),
      analytic: {
        damage: (rank, ctx, w) => {
          const k = megaShare(ctx, w);
          return [
            { source: 'Q · Boomerang Throw', physical: (1 - k) * boomerang(rank, ctx.sheet) * (1 + (ctx.opt<boolean>('qReturn') ? MQ_RETURN : 0)) },
            { source: 'Q · Boulder Toss', physical: k * boulder(rank, ctx.sheet) },
          ];
        },
        aoe: true,
        cc: 1,
        // Catching the boomerang refunds 40% of the cooldown (picking up the boulder, 70%).
        period: (_rank, ctx, cd) => (ctx.opt<boolean>('qRefund') ? cd * (1 - 0.5 * (MQ_REFUND + BQ_REFUND)) : cd),
      },
      cast(sim, rank) {
        const st = sim.state(gnarState);
        const refund = sim.opt<boolean>(ID, 'qRefund');
        if (castsMega(sim, st)) {
          sim.schedule(BQ_CAST + BQ_HIT, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'Q', 'Q · Boulder Toss', 'physical', boulder(rank, sim.sheet), ['ability', 'aoe']));
            sim.applyCC('slow', 2);
          });
          if (refund) sim.schedule(BQ_CAST + BQ_HIT + BQ_PICKUP, () => sim.refundCooldown('Q', BQ_REFUND), 'dot');
          return;
        }
        sim.schedule(MQ_CAST + MQ_HIT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Boomerang Throw', 'physical', boomerang(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 2);
          gainRage(sim, st, RAGE_Q * rageAmount(sim.level));
          abilityHyper(sim);
        });
        if (sim.opt<boolean>(ID, 'qReturn'))
          sim.schedule(MQ_CAST + MQ_RETURN_HIT, () => {
            if (!sim.target.targetable) return;
            const raw = boomerang(rank, sim.sheet) * MQ_RETURN;
            sim.deal(hit(ID, 'Q', 'Q · Boomerang Throw (return)', 'physical', raw, ['ability', 'aoe']));
            abilityHyper(sim);
          });
        if (refund) sim.schedule(MQ_CAST + MQ_CATCH, () => sim.refundCooldown('Q', MQ_REFUND), 'dot');
      },
      describe(rank, sheet) {
        return [
          `Boomerang Throw: ${fmt(boomerang(rank, sheet))} physical (${fmt(boomerang(rank, sheet) * MQ_RETURN)} on the way back)`,
          `Boulder Toss: ${fmt(boulder(rank, sheet))} physical`,
        ];
      },
    },
    // Hyper: "every third basic attack or ability hit on the same enemy deals 0–40 (+6–14% of
    // the target's max health) (+100% AP) bonus magic damage." Mini only.
    // Wallop: "after 0.6 s, deals 45–165 (+100% AD) physical damage and stuns for 1.25 s." Mega
    // only; casting it from Mini (at full Rage) transforms.
    W: {
      slot: 'W',
      name: 'Hyper / Wallop',
      icon: icon('W'),
      forms: [
        { name: 'Hyper', icon: icon('W') },
        { name: 'Wallop', icon: formIcon('Gnar', 'GnarBig_W') },
      ],
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => WALLOP_CD,
      lockout: () => WALLOP_CAST,
      analytic: {
        damage: (rank, ctx) => ({ physical: wallop(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
        // Mega Gnar only: its cooldown during each 15 s of Mega.
        period: (_rank, ctx, cd) => cd / Math.max(1e-9, megaShare(ctx)),
      },
      canCast: (sim) => formOf(sim) === 'mega',
      cast(sim, rank) {
        toMega(sim, sim.state(gnarState));
        sim.schedule(WALLOP_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Wallop', 'physical', wallop(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('stun', WALLOP_STUN);
        });
      },
      describe(rank, sheet, target) {
        return [
          `Hyper (3rd hit): ${fmt(rankValue(HYPER_BASE, rank))} + ${fmt(rankValue(HYPER_PCT, rank) * 100)}% max HP = ${fmt(hyperDamage(rank, sheet, target.maxHealth))} magic`,
          `Wallop: ${fmt(wallop(rank, sheet))} physical, ${WALLOP_STUN} s stun`,
        ];
      },
    },
    // Hop: "leaps, dealing 50–190 (+6% max health) physical damage if he lands on an enemy, and
    // gains 40–60% bonus attack speed for 6 s." Crunch: "leaps, dealing 80–220 (+6% max health)
    // physical damage around him on landing." Hop at full Rage transforms on landing (Crunch).
    E: {
      slot: 'E',
      name: 'Hop / Crunch',
      icon: icon('E'),
      forms: [
        { name: 'Hop', icon: icon('E') },
        { name: 'Crunch', icon: formIcon('Gnar', 'GnarBig_E') },
      ],
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_TRAVEL,
      analytic: {
        damage: (rank, ctx, w) => {
          const k = megaShare(ctx, w);
          return [
            { source: 'E · Hop', physical: (1 - k) * hop(rank, ctx.sheet) },
            { source: 'E · Crunch', physical: k * crunch(rank, ctx.sheet), aoe: true },
          ];
        },
        dash: 1,
        cc: 1,
      },
      cast(sim, rank) {
        const st = sim.state(gnarState);
        sim.dash();
        const crunchHit = () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Crunch', 'physical', crunch(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 0.5);
        };
        if (st.form === 'mega') {
          sim.schedule(E_TRAVEL, crunchHit);
          return;
        }
        if (rageFull(st)) {
          st.hopping = true;
          sim.schedule(E_TRAVEL, () => {
            sim.clearBuff(HOP_BUFF);
            toMega(sim, st);
            crunchHit();
          });
          return;
        }
        sim.setBuff(HOP_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(HOP_AS, rank), kind: 'buff', source: 'Hop' }], HOP_AS_DURATION);
        sim.schedule(E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Hop', 'physical', hop(rank, sim.sheet)));
          sim.applyCC('slow', 0.5);
          abilityHyper(sim);
        });
      },
      describe(rank, sheet) {
        return [
          `Hop: ${fmt(hop(rank, sheet))} physical, +${rankValue(HOP_AS, rank)}% attack speed for ${HOP_AS_DURATION} s`,
          `Crunch: ${fmt(crunch(rank, sheet))} physical (6% of Gnar's max health, more in Mega form)`,
        ];
      },
    },
    // GNAR!: "knocks nearby enemies back, dealing 200–400 (+50% bonus AD) (+100% AP) physical
    // damage. Enemies hitting a wall take 50% more and are stunned for 1.25–1.75 s." Mega only.
    R: {
      slot: 'R',
      name: 'GNAR!',
      icon: icon('R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ physical: gnarR(rank, ctx.sheet, megaStat(MEGA_AD, ctx.level)) * (ctx.opt<boolean>('rWall') ? R_WALL : 1) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
        // Mega Gnar only: at most once per Mega cycle.
        period: (_rank, ctx, cd) => Math.max(cd, megaCycle(ctx)),
      },
      canCast: (sim) => formOf(sim) === 'mega',
      cast(sim, rank) {
        toMega(sim, sim.state(gnarState));
        const wall = sim.opt<boolean>(ID, 'rWall');
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          const raw = gnarR(rank, sim.sheet, megaStat(MEGA_AD, sim.level)) * (wall ? R_WALL : 1);
          sim.deal(hit(ID, 'R', wall ? 'R · GNAR! (wall)' : 'R · GNAR!', 'physical', raw, ['ability', 'aoe']));
          sim.applyCC(wall ? 'stun' : 'knockup', wall ? rankValue(R_CC, rank) : 0.25);
        });
      },
      describe(rank, sheet) {
        return [
          `${fmt(gnarR(rank, sheet))} physical, ${fmt(gnarR(rank, sheet) * R_WALL)} into a wall (${rankValue(R_CC, rank)} s stun)`,
        ];
      },
    },
  },
};
