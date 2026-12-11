/**
 * Renekton — numbers from CommunityDragon game data (reference/kits/Renekton.json, 16.24),
 * mechanics from the League Wiki.
 *
 * Fury (0–100) is tracked per run. At 50+ Fury the next Cull the Meek, Ruthless Predator or
 * Dice (Slice and Dice's recast) consumes 50 Fury and is empowered; empowered casts generate
 * no Fury.
 */
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet } from '../../engine/types';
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

const effect: Effect = {
  id: ID,
  name: 'Renekton',
  kind: 'kit',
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
