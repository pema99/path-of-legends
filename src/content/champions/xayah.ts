/**
 * Xayah — numbers from CommunityDragon game data (reference/kits/Xayah.json, 16.24),
 * mechanics from the League Wiki.
 */
import { critFactor, uptime } from '../../engine/analytic';
import { bonus, simState, totalCritDamage, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Xayah';

const P_STACKS_PER_CAST = 3;
const P_STACK_MAX = 5;
const P_STACK_DURATION = 8;
const FEATHER_DURATION = 6;

const Q_BASE = [45, 60, 75, 90, 105];
const Q_BONUS_AD = 0.5;
const Q_CD = [10, 9.5, 9, 8.5, 8];
const Q_CAST = 0.25;
const Q_CAST_PER_AS = 0.07; // −0.07 s per 100% bonus attack speed
const Q_CAST_MIN = 0.1;
const Q_SECOND_DAGGER = 0.25; // Missile2DelayTime − Missile1DelayTime

const W_AS = [35, 40, 45, 50, 55];
const W_DURATION = 4;
const W_EXTRA = 0.25; // extra feather: 25% of the attack's damage
const W_CD = [18, 17, 16, 15, 14];
const W_CAST = 0.25; // game data castTime (wiki: none)
const W_BUFF = 'xayah.deadlyPlumage';

const E_BASE = [50, 65, 80, 95, 110];
const E_BONUS_AD = 0.4;
const E_CRIT_RATIO = 0.5;
const E_FALLOFF = 0.05;
const E_MIN_FACTOR = 0.1;
const E_CD = [12, 11, 10, 9, 8];
const E_RETURN = 0.25; // FeatherReturnDelay
const E_ROOT_FEATHERS = 3;
const E_ROOT = 1.25;

const R_BASE = [200, 300, 400];
const R_BONUS_AD = 1;
const R_CD = [140, 120, 100];
const R_DELAY = 1; // RAttackDelay
const R_LOCKOUT = 1.25; // game data RUntargetable (wiki: 1.5 s)
const R_FEATHERS = 5;

/** Double Daggers cast time: 0.25 s − 0.07 s per 100% bonus attack speed, at least 0.1 s. */
export const qCastTime = (sheet: StatSheet) => Math.max(Q_CAST_MIN, Q_CAST - (Q_CAST_PER_AS * Math.max(0, sheet.total.attackSpeed)) / 100);
const qDagger = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_BONUS_AD * bonus(sheet, 'ad');

/** One feather: (50–110 + 40% bonus AD) × (1 + 50% × crit chance × (crit damage − 1)). */
export const featherDamage = (rank: number, sheet: StatSheet) =>
  (rankValue(E_BASE, rank) + E_BONUS_AD * bonus(sheet, 'ad')) *
  (1 + E_CRIT_RATIO * Math.min(1, sheet.total.critChance / 100) * (totalCritDamage(sheet) - 1));

/** Feather k (1-based) deals 100% − 5% per previous feather, at least 10%: sum of the first n factors. */
export function featherFactor(n: number) {
  let sum = 0;
  for (let k = 1; k <= n; k++) sum += Math.max(E_MIN_FACTOR, 1 - E_FALLOFF * (k - 1));
  return sum;
}

const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_BONUS_AD * bonus(sheet, 'ad');

/** Planted feathers (expiry times) and Clean Cuts stacks. */
const xayahState = simState(() => ({ feathers: [] as number[], stacks: 0, stacksUntil: -1 }));

function plant(sim: SimApi, n: number) {
  const st = sim.state(xayahState);
  for (let i = 0; i < n; i++) st.feathers.push(sim.t + FEATHER_DURATION);
}
const liveFeathers = (sim: SimApi) => sim.state(xayahState).feathers.filter((t) => t > sim.t).length;

/**
 * Feathers along a combo: each cast gives 3 stacks (up to 5, 8 s), each attack spends one to plant
 * a feather (6 s); Double Daggers plant 2, Featherstorm 5; Bladecaller pulls those alive.
 * Returns the feathers per Bladecaller and the attacks during Deadly Plumage.
 */
function feathers(w: AnalyticWindow) {
  if (!w.presses) {
    const casts = w.casts;
    const planted = Math.min(w.autos, P_STACKS_PER_CAST * casts) + 2 * (w.castsBySlot.Q ?? 0) + R_FEATHERS * (w.castsBySlot.R ?? 0);
    const e = w.castsBySlot.E ?? 0;
    const per = e > 0 ? Math.min(planted / e, (planted / w.duration) * FEATHER_DURATION) : 0;
    return { perE: Math.max(1, per), plumage: w.autos * uptime(w.castsBySlot.W ?? 0, w, W_DURATION) };
  }
  let stacks = 0;
  let stacksUntil = -1;
  let field: number[] = [];
  let pulled = 0;
  let es = 0;
  let plumage = 0;
  const ws = w.castTimes?.W ?? [];
  const plant = (t: number, n: number) => {
    for (let i = 0; i < n; i++) field.push(t + FEATHER_DURATION);
  };
  for (const p of w.presses) {
    const t = p.t;
    if (p.a === 'AA') {
      if (ws.some((x) => t >= x + W_CAST && t < x + W_CAST + W_DURATION)) plumage++;
      if (stacks > 0 && t <= stacksUntil) {
        stacks--;
        plant(t, 1);
      }
      continue;
    }
    if (!['Q', 'W', 'E', 'R'].includes(p.a)) continue;
    if (t > stacksUntil) stacks = 0;
    stacks = Math.min(P_STACK_MAX, stacks + P_STACKS_PER_CAST);
    stacksUntil = t + P_STACK_DURATION;
    if (p.a === 'Q') plant(t, 2);
    else if (p.a === 'R') plant(t + R_DELAY, R_FEATHERS);
    else if (p.a === 'E') {
      pulled += Math.max(1, field.filter((x) => x > t).length);
      field = [];
      es++;
    }
  }
  return { perE: es ? pulled / es : 0, plumage };
}

const effect: Effect = {
  id: ID,
  name: 'Xayah',
  kind: 'kit',
  analytic: {
    // Deadly Plumage: attacks fire an extra feather for 25% of their damage.
    damage: (ctx, w) => (ctx.rank('W') > 0 ? [{ source: 'W · Deadly Plumage', physical: feathers(w).plumage * W_EXTRA * ctx.sheet.total.ad * critFactor(ctx.sheet), onHit: true }] : []),
    stats: (ctx, w) => {
      const r = ctx.rank('W');
      const up = r > 0 ? uptime(w.castsBySlot.W ?? 0, w, W_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * rankValue(W_AS, r), kind: 'buff', source: 'Deadly Plumage' }] : [];
    },
  },
  options: [
    {
      id: 'featherHitPct',
      label: 'Feathers that pass through the target on Bladecaller (%)',
      type: 'number',
      default: 100,
      min: 0,
      max: 100,
      step: 5,
      affects: ['damage'],
      help: 'Share of planted Feathers whose path back to Xayah crosses the target.',
    },
  ],
  notes: [
    'Feathers count as planted as soon as they are thrown (in game they must land first).',
    'Bladecaller\'s feathers are counted as one damage instance.',
  ],
  hooks: {
    onCast(sim, slot) {
      if (!['Q', 'W', 'E', 'R'].includes(slot)) return;
      const st = sim.state(xayahState);
      if (sim.t > st.stacksUntil) st.stacks = 0;
      st.stacks = Math.min(P_STACK_MAX, st.stacks + P_STACKS_PER_CAST);
      st.stacksUntil = sim.t + P_STACK_DURATION;
    },
    onAttack(sim, h) {
      if (!h.basic) return;
      // Clean Cuts: an empowered attack shoots a Feather that plants behind the target.
      const st = sim.state(xayahState);
      if (st.stacks > 0 && sim.t <= st.stacksUntil) {
        st.stacks--;
        plant(sim, 1);
      }
      // Deadly Plumage: an extra smaller feather for 25% of the attack's damage (not itself a crit).
      if (sim.hasBuff(W_BUFF)) {
        const b = h.basic;
        const attack = sim.sheet.total.ad * b.multiplier * (b.canCrit ? sim.critMultiplier() : 1) + b.flat;
        h.addOnHit(hit(ID, 'W', 'W · Deadly Plumage', b.type, W_EXTRA * attack, ['onHit']));
      }
    },
  },
};

export const xayah: ChampionKit = {
  key: 'Xayah',
  effect,
  passive: {
    name: 'Clean Cuts',
    icon: kitIcon('Xayah', 'P'),
    describe() {
      return [
        'Each ability cast grants 3 stacks (max 5, 8 s); an attack consumes one to plant a Feather for 6 s',
      ];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['W', 'AA', 'AA', 'Q', 'AA', 'R', 'E', 'AA', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'AA', 'E'],
  abilities: {
    // "Xayah throws two daggers that each deal 45–105 (+50% bonus AD) physical damage and plant
    // a Feather." Cast time 0.25 s, reduced by bonus attack speed.
    Q: {
      slot: 'Q',
      name: 'Double Daggers',
      icon: kitIcon('Xayah', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: (_rank, sheet) => (sheet ? qCastTime(sheet) : Q_CAST),
      analytic: {
        damage: (rank, ctx) => ({ physical: 2 * qDagger(rank, ctx.sheet) }),
        aoe: true,
        hits: 2,
        lockout: (_rank, ctx) => qCastTime(ctx.sheet),
      },
      cast(sim, rank) {
        const cast = qCastTime(sim.sheet);
        // Feathers still in flight are recalled by Bladecaller once they land: count both now.
        plant(sim, 2);
        for (const delay of [cast, cast + Q_SECOND_DAGGER])
          sim.schedule(delay, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'Q', 'Q · Double Daggers', 'physical', qDagger(rank, sim.sheet), ['ability', 'aoe']));
          });
      },
      describe(rank, sheet) {
        return [`Physical damage: 2 × ${fmt(qDagger(rank, sheet))}; cast time ${fmt(qCastTime(sheet), 2)} s`];
      },
    },
    // "For 4 s, Xayah gains 35–55% bonus attack speed and her attacks fire an extra feather that
    // deals 25% of the attack's damage."
    W: {
      slot: 'W',
      name: 'Deadly Plumage',
      icon: kitIcon('Xayah', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim, rank) {
        sim.setBuff(W_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(W_AS, rank), kind: 'buff', source: 'Deadly Plumage' }], W_DURATION);
      },
      describe(rank) {
        return [`+${fmt(rankValue(W_AS, rank))}% attack speed for 4 s; attacks deal +25% damage`];
      },
    },
    // "Xayah recalls all Feathers, each dealing 50–110 (+40% bonus AD) physical damage, increased
    // by 0–50% with crit chance. Each feather after the first deals 5% less (at least 10%).
    // Three feathers root for 1.25 s."
    E: {
      slot: 'E',
      name: 'Bladecaller',
      icon: kitIcon('Xayah', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx, w) => {
          const hits = Math.round((feathers(w).perE * ctx.opt<number>('featherHitPct')) / 100);
          return { physical: hits > 0 ? featherDamage(rank, ctx.sheet) * featherFactor(hits) : 0 };
        },
        aoe: true,
        cc: 1,
        immobilize: 1,
      },
      canCast: (sim) => liveFeathers(sim) > 0,
      cast(sim, rank) {
        const st = sim.state(xayahState);
        // Analytical mode ignores the "needs a Feather" condition: count at least one.
        const planted = Math.max(1, liveFeathers(sim));
        st.feathers = [];
        const hits = Math.round((planted * sim.opt<number>(ID, 'featherHitPct')) / 100);
        if (hits <= 0) return;
        sim.schedule(E_RETURN, () => {
          if (!sim.target.targetable) return;
          const raw = featherDamage(rank, sim.sheet) * featherFactor(hits);
          sim.deal(hit(ID, 'E', `E · Bladecaller`, 'physical', raw, ['ability', 'aoe']));
          if (hits >= E_ROOT_FEATHERS) sim.applyCC('root', E_ROOT);
        });
      },
      describe(rank, sheet) {
        const f = featherDamage(rank, sheet);
        return [
          `Per Feather: ${fmt(f)} physical (−5% per previous Feather)`,
          `3 Feathers: ${fmt(f * featherFactor(3))}, 5: ${fmt(f * featherFactor(5))}, 10: ${fmt(f * featherFactor(10))}`,
        ];
      },
    },
    // "Xayah leaps up, untargetable, and after 1 s throws 5 Feathers in a cone dealing 200/300/400
    // (+100% bonus AD) physical damage."
    R: {
      slot: 'R',
      name: 'Featherstorm',
      icon: kitIcon('Xayah', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_LOCKOUT,
      analytic: { damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.blockAttacks(R_LOCKOUT);
        sim.schedule(R_DELAY, () => {
          plant(sim, R_FEATHERS);
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Featherstorm', 'physical', rDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(rDamage(rank, sheet))} (${fmt(rankValue(R_BASE, rank))} + 100% bonus AD); plants 5 Feathers`];
      },
    },
  },
};
