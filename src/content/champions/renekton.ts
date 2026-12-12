/**
 * Renekton — numbers from CommunityDragon game data (reference/kits/Renekton.json, 16.24),
 * mechanics from the League Wiki.
 *
 * Fury (0–100) is tracked per run. At 50+ Fury the next Cull the Meek, Ruthless Predator or
 * Dice (Slice and Dice's recast) consumes 50 Fury and is empowered; empowered casts generate
 * no Fury.
 */
import { critFactor, uptime } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { dot, heal, hit, kitIcon } from './shared';

const ID = 'kit:Renekton';

const FURY_MAX = 100;
const FURY_COST = 50;
const FURY_PER_ATTACK = 5;

const Q_BASE = [60, 90, 120, 150, 180];
const Q_EMP_BASE = [90, 135, 180, 225, 270];
const Q_EMP_RATIO = 1.4;
const Q_FURY = 10; // per champion hit
const Q_NO_ATTACK = 0.25;

const W_CD = [16, 14, 12, 10, 8];
const W_PER_HIT = [5, 20, 35, 50, 65];
const W_AD = 0.75; // total AD per strike
const W_CAST = 0.2;
const W_STUN = 0.75;
const W_EMP_STUN = 1.5;
const W_FURY_BONUS = 10;

const E_CD = [16, 14.5, 13, 11.5, 10];
const E_BASE = [40, 70, 100, 130, 160];
const E_RATIO = 0.9;
const E_EMP_BASE = [70, 115, 160, 205, 250];
const E_EMP_RATIO = 1.35;
const E_SHRED = [0.25, 0.275, 0.3, 0.325, 0.35];
const E_SHRED_DURATION = 4;
const E_WINDOW = 4;
const E_FURY = 10;
const E_RANGE = 450;
const E_DASH_SPEED = 750; // game data BaseDashSpeed (the wiki says 760) + move speed

const R_CD = [120, 100, 80];
const R_HEALTH = [300, 500, 700];
const R_DPS = [60, 150, 240]; // + 10% bonus AD + 10% AP per second
const R_DURATION = 15;
const R_TICK = 0.5;
const R_CAST = 0.25;
const R_FURY_ON_CAST = 20;
const R_FURY_PER_SECOND = 5;
const R_FURY_CAP = 75;

const SHRED = 'renekton.eShred';
const R_BUFF = 'renekton.dominus';

const bonusAd = (s: StatSheet) => bonus(s, 'ad');
const qDamage = (rank: number, s: StatSheet, emp: boolean) =>
  emp ? rankValue(Q_EMP_BASE, rank) + Q_EMP_RATIO * bonusAd(s) : rankValue(Q_BASE, rank) + bonusAd(s);
const wStrike = (rank: number, s: StatSheet) => rankValue(W_PER_HIT, rank) + W_AD * s.total.ad;
const eDamage = (rank: number, s: StatSheet, emp: boolean) =>
  emp ? rankValue(E_EMP_BASE, rank) + E_EMP_RATIO * bonusAd(s) : rankValue(E_BASE, rank) + E_RATIO * bonusAd(s);
const rTick = (rank: number, s: StatSheet) => (rankValue(R_DPS, rank) + 0.1 * bonusAd(s) + 0.1 * s.total.ap) * R_TICK;

const furyState = simState((sim) => ({
  fury: Math.min(FURY_MAX, Math.max(0, sim.opt<number>(ID, 'startFury'))),
  /** Empowered strikes in progress: they generate no Fury. */
  noFury: false,
  shredPct: 0,
}));
type St = ReturnType<typeof furyState.init>;

const gain = (st: St, n: number) => {
  if (!st.noFury) st.fury = Math.min(FURY_MAX, st.fury + n);
};
/** Consume 50 Fury if available: the cast is empowered. */
const empower = (st: St) => {
  if (st.fury < FURY_COST) return false;
  st.fury -= FURY_COST;
  return true;
};

const shredReduction = { pct: 0 };

/**
 * Share of Cull the Meek, Ruthless Predator and Dice casts empowered by Fury. In a combo, Fury
 * is followed along the timeline; in a rotation, gains (5 per attack, 10 per unempowered cast,
 * Dominus) balance the 50 each empowered cast spends.
 */
function furyShares(ctx: AnalyticContext, w: AnalyticWindow) {
  const start = Math.min(FURY_MAX, Math.max(0, ctx.opt<number>('startFury')));
  if (!w.castTimes) {
    const q = w.castsBySlot.Q ?? 0;
    const ww = w.castsBySlot.W ?? 0;
    const e = w.castsBySlot.E ?? 0;
    const c = q + ww + e;
    if (!(c > 0)) return { Q: 0, W: 0, E: 0 };
    const r = (w.castsBySlot.R ?? 0) * (R_FURY_ON_CAST + R_FURY_PER_SECOND * R_DURATION * 0.5);
    const x = (FURY_PER_ATTACK * (w.autos + ww) + Q_FURY * c + E_FURY * e + r) / (FURY_COST + Q_FURY);
    const f = Math.min(1, x / c);
    return { Q: f, W: f, E: f };
  }
  const ev: { t: number; s: 'AA' | 'Q' | 'W' | 'E' | 'R'; i: number }[] = (w.autoTimes ?? []).map((t) => ({ t, s: 'AA' as const, i: 0 }));
  for (const s of ['R', 'Q', 'W', 'E'] as const) (w.castTimes[s] ?? []).forEach((t, i) => ev.push({ t, s, i }));
  ev.sort((a, b) => a.t - b.t);
  let fury = start;
  let rFrom = Infinity;
  let rNext = Infinity;
  const add = (n: number) => (fury = Math.min(FURY_MAX, fury + n));
  const emp = { Q: 0, W: 0, E: 0 };
  for (const e of ev) {
    for (; rNext <= e.t && rNext <= rFrom + R_DURATION; rNext++) if (fury < R_FURY_CAP) fury = Math.min(R_FURY_CAP, fury + R_FURY_PER_SECOND);
    const spend = () => (fury >= FURY_COST ? ((fury -= FURY_COST), true) : false);
    if (e.s === 'AA') add(FURY_PER_ATTACK);
    else if (e.s === 'R') {
      rFrom = e.t + R_CAST;
      rNext = rFrom + 1;
      add(R_FURY_ON_CAST);
    } else if (e.s === 'Q') spend() ? emp.Q++ : add(Q_FURY);
    else if (e.s === 'W') spend() ? emp.W++ : add(W_FURY_BONUS + FURY_PER_ATTACK);
    else if (e.i % 2 === 0) add(E_FURY);
    else spend() ? emp.E++ : add(E_FURY);
  }
  const n = (s: 'Q' | 'W') => Math.max(1, w.castTimes?.[s]?.length ?? 0);
  return { Q: emp.Q / n('Q'), W: emp.W / n('W'), E: emp.E / Math.max(1, Math.floor((w.castTimes.E?.length ?? 0) / 2)) };
}

const effect: Effect = {
  id: ID,
  name: 'Renekton',
  kind: 'kit',
  analytic: {
    stats: (ctx, w) => {
      const r = ctx.rank('R');
      const up = r > 0 ? uptime(w.castsBySlot.R ?? 0, w, R_DURATION) : 0;
      return up > 0 ? [{ stat: 'health', op: 'add', value: up * rankValue(R_HEALTH, r), kind: 'buff', source: 'Dominus' }] : [];
    },
    shred: (ctx, type, w) => {
      const r = ctx.rank('E');
      if (type !== 'physical' || r <= 0) return undefined;
      const dice = furyShares(ctx, w).E * (w.castsBySlot.E ?? 0);
      return { pct: rankValue(E_SHRED, r) * uptime(dice, w, E_SHRED_DURATION) };
    },
  },
  options: [
    {
      id: 'startFury',
      label: 'Fury at the start of the fight',
      type: 'number',
      default: 50,
      min: 0,
      max: FURY_MAX,
      step: 5,
      affects: ['damage'],
      help: 'Renekton usually enters trades with Fury built on minions; 50 empowers the first ability.',
    },
    {
      id: 'dominusEhp',
      label: 'Dominus active in eHP (bonus health)',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'The 50% bonus Fury below half health and Fury decay out of combat are ignored.',
    'Ruthless Predator strikes at the end of its 0.2 s cast, then resets the attack timer.',
  ],
  hooks: {
    onAttack(sim) {
      gain(sim.state(furyState), FURY_PER_ATTACK);
    },
    resistReduction(sim, type) {
      if (type !== 'physical' || !sim.target.hasDebuff(SHRED)) return undefined;
      shredReduction.pct = sim.state(furyState).shredPct;
      return shredReduction;
    },
  },
  defense(ctx) {
    const rank = ctx.rank('R');
    if (!ctx.opt<boolean>('dominusEhp') || rank <= 0) return undefined;
    const hp = rankValue(R_HEALTH, rank);
    return { health: hp, describe: () => [`Dominus: +${fmt(hp)} bonus health`] };
  },
};

/** One Slice or Dice: damage along the dash. */
function sliceOrDice(sim: SimApi, rank: number, dice: boolean) {
  const st = sim.state(furyState);
  const emp = dice && empower(st);
  sim.dash();
  const lock = E_RANGE / (E_DASH_SPEED + sim.sheet.total.moveSpeed);
  sim.schedule(lock / 2, () => {
    if (!sim.target.targetable) return;
    const name = dice ? (emp ? 'E · Dice (Fury)' : 'E · Dice') : 'E · Slice';
    sim.deal(hit(ID, 'E', name, 'physical', eDamage(rank, sim.sheet, emp), ['ability', 'aoe']));
    if (emp) {
      st.shredPct = rankValue(E_SHRED, rank);
      sim.target.setDebuff(SHRED, E_SHRED_DURATION);
    } else gain(st, E_FURY);
  });
}

export const renekton: ChampionKit = {
  key: 'Renekton',
  effect,
  passive: {
    name: 'Reign of Anger',
    icon: kitIcon('Renekton', 'P'),
    describe() {
      return [
        `Attacks generate ${FURY_PER_ATTACK} Fury. At ${FURY_COST} Fury, the next Cull the Meek, Ruthless Predator or Dice consumes ${FURY_COST} Fury to empower it.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // Ult, Slice in, empowered stun, Cull, Dice, attacks.
  defaultCombo: ['R', 'E', 'AA', 'W', 'Q', 'AA', 'E', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'E', 'AA'],
  abilities: {
    // "Renekton swings his blade, dealing 60–180 (+100% bonus AD) physical damage to nearby
    // enemies. Fury: 90–270 (+140% bonus AD). Generates 10 Fury per champion hit." Renekton
    // cannot attack for 0.25 s after casting.
    Q: {
      slot: 'Q',
      name: 'Cull the Meek',
      icon: kitIcon('Renekton', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => 7,
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx, w) => {
          const f = furyShares(ctx, w).Q;
          return [
            { source: 'Q · Cull the Meek', physical: (1 - f) * qDamage(rank, ctx.sheet, false), aoe: true },
            { source: 'Q · Cull the Meek (Fury)', physical: f * qDamage(rank, ctx.sheet, true), aoe: true },
          ];
        },
        lockout: () => Q_NO_ATTACK,
        restore: (rank, ctx, w) => {
          const f = furyShares(ctx, w).Q;
          const base = [12, 20, 28, 36, 44][rank - 1] + 0.17 * bonus(ctx.sheet, 'ad');
          const amount = (1 - f) * Math.min(base, [50, 75, 100, 125, 150][rank - 1]) + f * Math.min(3 * base, [200, 300, 400, 500, 600][rank - 1]);
          return [{ type: 'heal', amount }];
        },
      },
      cast(sim, rank) {
        const st = sim.state(furyState);
        const emp = empower(st);
        sim.blockAttacks(Q_NO_ATTACK);
        sim.deal(hit(ID, 'Q', emp ? 'Q · Cull the Meek (Fury)' : 'Q · Cull the Meek', 'physical', qDamage(rank, sim.sheet, emp), ['ability', 'aoe']));
        const qHeal = ([12, 20, 28, 36, 44][rank - 1] + 0.17 * bonus(sim.sheet, 'ad')) * (emp ? 3 : 1);
        heal(sim, 'Renekton', 'Q', 'Q · Cull the Meek', Math.min(qHeal, (emp ? [200, 300, 400, 500, 600] : [50, 75, 100, 125, 150])[rank - 1]));
        if (!emp) gain(st, Q_FURY);
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet, false))}; with Fury ${fmt(qDamage(rank, sheet, true))}`];
      },
    },
    // "The next basic attack strikes twice for 5–65 (+75% AD) physical damage each and stuns for
    // 0.75 s. Fury: three strikes, stun 1.5 s. Each strike applies on-hit effects; the first can
    // crit (+100% AD)." 0.2 s cast time; 10 bonus Fury on champion hit.
    W: {
      slot: 'W',
      name: 'Ruthless Predator',
      icon: kitIcon('Renekton', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: {
        // Two strikes (three with Fury); the first can crit.
        damage: (rank, ctx, w) => {
          const f = furyShares(ctx, w).W;
          const per = wStrike(rank, ctx.sheet);
          const crit = (critFactor(ctx.sheet) - 1) * ctx.sheet.total.ad;
          return [
            { source: 'W · Ruthless Predator', physical: (1 - f) * (2 * per + crit) },
            { source: 'W · Ruthless Predator (Fury)', physical: f * (3 * per + crit) },
          ];
        },
        hits: 2.5,
        attacks: 1,
        cc: 1,
        immobilize: 1,
        resets: 1,
        cycleExtra: () => W_CAST,
      },
      cast(sim, rank) {
        const st = sim.state(furyState);
        const emp = empower(st);
        sim.schedule(W_CAST, () => {
          sim.restartCooldown('W'); // cooldown starts after the strikes (wiki: post-effect)
          if (!sim.target.targetable) return;
          const strikes = emp ? 3 : 2;
          const name = emp ? 'W · Ruthless Predator (Fury)' : 'W · Ruthless Predator';
          const per = wStrike(rank, sim.sheet);
          st.noFury = emp;
          // First strike: the attack itself (counts as an attack); its crit adds 100% AD.
          const crit = (sim.critMultiplier() - 1) * sim.sheet.total.ad;
          sim.strike(hit(ID, 'W', name, 'physical', per + crit, ['ability']));
          for (let i = 1; i < strikes; i++) sim.strike(hit(ID, 'W', name, 'physical', per, ['ability']), { isAttack: false });
          st.noFury = false;
          sim.applyCC('stun', emp ? W_EMP_STUN : W_STUN);
          if (!emp) gain(st, W_FURY_BONUS);
          sim.resetAttack(); // resets the basic attack timer (wiki)
        });
      },
      describe(rank, sheet) {
        const per = wStrike(rank, sheet);
        return [
          `2 strikes × ${fmt(per)} = ${fmt(2 * per)} physical, stun ${W_STUN} s`,
          `Fury: 3 strikes = ${fmt(3 * per)} physical, stun ${W_EMP_STUN} s`,
        ];
      },
    },
    // "Slice: dashes, dealing 40–160 (+90% bonus AD) physical damage. If it hits, Dice can be cast
    // within 4 s, repeating the dash. Fury Dice: 70–250 (+135% bonus AD) and reduces armor by
    // 25–35% for 4 s." Cooldown starts after Dice.
    E: {
      slot: 'E',
      name: 'Slice and Dice',
      icon: kitIcon('Renekton', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: (_r, sheet) => E_RANGE / (E_DASH_SPEED + (sheet?.total.moveSpeed ?? 345)),
      analytic: {
        // A use: Slice, then Dice.
        damage: (rank, ctx, w) => {
          const f = furyShares(ctx, w).E;
          return [
            { source: 'E · Slice', physical: eDamage(rank, ctx.sheet, false), aoe: true },
            { source: 'E · Dice', physical: (1 - f) * eDamage(rank, ctx.sheet, false), aoe: true },
            { source: 'E · Dice (Fury)', physical: f * eDamage(rank, ctx.sheet, true), aoe: true },
          ];
        },
        hits: 2,
        dash: 2,
      },
      cast(sim, rank) {
        sliceOrDice(sim, rank, false);
      },
      recast: {
        window: E_WINDOW,
        cooldownOnRecast: true,
        lockout: (_r, sheet) => E_RANGE / (E_DASH_SPEED + (sheet?.total.moveSpeed ?? 345)),
        cast(sim, rank) {
          sliceOrDice(sim, rank, true);
        },
      },
      describe(rank, sheet) {
        return [
          `Slice / Dice: ${fmt(eDamage(rank, sheet, false))} physical each`,
          `Fury Dice: ${fmt(eDamage(rank, sheet, true))} physical, −${fmt(rankValue(E_SHRED, rank) * 100, 1)}% armor for ${E_SHRED_DURATION} s`,
        ];
      },
    },
    // "Renekton transforms for 15 s, gaining 300/500/700 bonus health and 20 Fury, then 5 Fury
    // per second (up to 75). Deals 60/150/240 (+10% bonus AD) (+10% AP) magic damage per second
    // to nearby enemies (every 0.5 s)."
    R: {
      slot: 'R',
      name: 'Dominus',
      icon: kitIcon('Renekton', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: (R_DURATION / R_TICK) * rTick(rank, ctx.sheet) }), aoe: true, hits: R_DURATION / R_TICK },
      cast(sim, rank) {
        const st = sim.state(furyState);
        sim.schedule(R_CAST, () => {
          sim.setBuff(R_BUFF, [{ stat: 'health', op: 'add', value: rankValue(R_HEALTH, rank), kind: 'buff', source: 'Dominus' }], R_DURATION);
          gain(st, R_FURY_ON_CAST);
          for (let s = 1; s <= R_DURATION; s++)
            sim.schedule(s, () => {
              if (st.fury < R_FURY_CAP) st.fury = Math.min(R_FURY_CAP, st.fury + R_FURY_PER_SECOND);
            }, 'dot');
          if (!sim.target.targetable) return;
          dot(
            sim,
            { source: 'R · Dominus', effectId: ID, type: 'magic', raw: rTick(rank, sim.sheet), slot: 'R', tags: ['ability', 'aoe', 'dot'] },
            R_DURATION / R_TICK,
            R_TICK,
          );
        });
      },
      describe(rank, sheet) {
        return [
          `+${fmt(rankValue(R_HEALTH, rank))} bonus health for ${R_DURATION} s`,
          `Aura: ${fmt(rTick(rank, sheet) / R_TICK)} magic per second (${fmt((rTick(rank, sheet) * R_DURATION) / R_TICK)} total)`,
        ];
      },
    },
  },
};
