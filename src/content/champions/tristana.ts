/**
 * Tristana — numbers from CommunityDragon game data (reference/kits/Tristana.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, totalCritDamage, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Tristana';

const Q_AS = [40, 60, 80, 100, 120];
const Q_CD = [20, 19, 18, 17, 16];
const Q_DURATION = 7;
const Q_BUFF = 'tristana.q';

const W_BASE = [70, 105, 140, 175, 210];
const W_CD = [22, 20, 18, 16, 14];
const W_TIME = 0.75; // 0.25 s cast + the jump

const E_BASE = [60, 85, 110, 135, 160];
const E_AD = 0.8;
const E_AP = 0.5;
const E_CD = [16, 15.5, 15, 14.5, 14];
const E_CAST = 0.15;
const E_TRAVEL = 0.2; // ~500 units at 2400 speed
const E_DURATION = 4;
const E_STACKS = 4;
const E_PER_STACK = 0.25;
const E_CRIT_MOD = 0.4;

const R_BASE = [225, 275, 325];
const R_AD = 0.7;
const R_CD = 100;
const R_CAST = 0.25;
const R_TRAVEL = 0.25; // ~500 units at 2000 speed
const R_STUN = [0.4, 0.55, 0.7];

const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + bonus(s, 'ad') + 0.5 * s.total.ap;
/** Explosive Charge crit scaling (game data): × (1 + 40% × crit chance × (crit damage − 1)). */
export const eCritMult = (s: StatSheet) => 1 + E_CRIT_MOD * (Math.min(100, s.total.critChance) / 100) * (totalCritDamage(s) - 1);
/** Explosive Charge with no stacks (each stack adds 25%, up to 4). */
export const eDamage = (rank: number, s: StatSheet) =>
  (rankValue(E_BASE, rank) + E_AD * bonus(s, 'ad') + E_AP * s.total.ap) * eCritMult(s);
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_AD * bonus(s, 'ad') + s.total.ap;

/** The bomb on the target: id (0 = none), stacks, rank at cast. */
const st = simState(() => ({ bomb: 0, nextId: 0, stacks: 0, rank: 1 }));

function detonate(sim: SimApi) {
  const s = sim.state(st);
  if (!s.bomb) return;
  const stacks = s.stacks;
  s.bomb = 0;
  s.stacks = 0;
  if (!sim.target.targetable) return;
  sim.deal(hit(ID, 'E', 'E · Explosive Charge', 'physical', eDamage(s.rank, sim.sheet) * (1 + E_PER_STACK * stacks), ['ability', 'aoe']));
  // Rocket Jump resets when a full-stack charge detonates on a champion.
  if (stacks >= E_STACKS) sim.setCooldownRemaining('W', 0);
}

/** Attacks and ability hits add a stack; at 4 stacks the charge detonates. */
function addStack(sim: SimApi) {
  const s = sim.state(st);
  if (!s.bomb) return;
  s.stacks = Math.min(E_STACKS, s.stacks + 1);
  if (s.stacks >= E_STACKS) sim.schedule(0, () => detonate(sim));
}

/** Explosive Charge stacks at detonation: attacks, Rocket Jump and Buster Shot within 4 s (it bursts at 4). */
function chargeStacks(ctx: AnalyticContext, w: AnalyticWindow) {
  const es = w.castTimes?.E;
  if (!es) return Math.min(E_STACKS, attacksPerSecond(ctx.sheet) * E_DURATION);
  if (!es.length) return 0;
  const hits = [
    ...(w.autoTimes ?? []),
    ...(w.castTimes?.W ?? []).map((t) => t + W_TIME),
    ...(w.castTimes?.R ?? []).map((t) => t + R_CAST + R_TRAVEL),
  ];
  let sum = 0;
  es.forEach((t, i) => {
    const from = t + E_CAST + E_TRAVEL;
    const to = Math.min(from + E_DURATION, (es[i + 1] ?? Infinity) + E_CAST + E_TRAVEL);
    sum += Math.min(E_STACKS, hits.filter((h) => h > from && h <= to).length);
  });
  return sum / es.length;
}

const effect: Effect = {
  id: ID,
  name: 'Tristana',
  kind: 'kit',
  analytic: {
    stats: (ctx, w) => {
      const r = ctx.rank('Q');
      const up = r > 0 ? uptime(w.castsBySlot.Q ?? 0, w, Q_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * rankValue(Q_AS, r), kind: 'buff', source: 'Rapid Fire' }] : [];
    },
  },
  notes: ['Rocket Jump lands 0.75 s after the cast.'],
  hooks: {
    onAttack(sim, h) {
      if (h.basic) addStack(sim);
    },
  },
};

export const tristana: ChampionKit = {
  key: 'Tristana',
  effect,
  passive: {
    name: 'Draw a Bead',
    icon: kitIcon('Tristana', 'P'),
    describe() {
      return ['Attack range grows with level (range is not modelled).'];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['Q', 'E', 'AA', 'AA', 'AA', 'R', 'AA', 'W', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'AA'],
  abilities: {
    // "Tristana gains 40–120% bonus attack speed for 7 s." (game data)
    Q: {
      slot: 'Q',
      name: 'Rapid Fire',
      icon: kitIcon('Tristana', 'Q'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim, rank) {
        sim.setBuff(Q_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(Q_AS, rank), kind: 'buff', source: 'Rapid Fire' }], Q_DURATION);
      },
      describe(rank) {
        return [`+${fmt(rankValue(Q_AS, rank))}% attack speed for 7 s`];
      },
    },
    // "Tristana jumps to a location, dealing 70–210 (+100% bonus AD) (+50% AP) magic damage where she
    // lands. Resets on takedown or a full-stack Explosive Charge detonation on a champion."
    W: {
      slot: 'W',
      name: 'Rocket Jump',
      icon: kitIcon('Tristana', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_TIME,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }), aoe: true, cc: 1, dash: 1 },
      cast(sim, rank) {
        sim.schedule(W_TIME, () => {
          sim.dash();
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Rocket Jump', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 2);
          addStack(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}`];
      },
    },
    // "Tristana places a charge that detonates after 4 s, dealing 60–160 (+80% bonus AD) (+50% AP)
    // physical damage, +25% per attack or ability hit on the target (up to 4; at 4 it detonates)."
    // Crit chance scales it (game data).
    E: {
      slot: 'E',
      name: 'Explosive Charge',
      icon: kitIcon('Tristana', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx, w) => ({ physical: eDamage(rank, ctx.sheet) * (1 + E_PER_STACK * chargeStacks(ctx, w)) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(E_CAST + E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          const s = sim.state(st);
          if (s.bomb) detonate(sim);
          const id = ++s.nextId;
          s.bomb = id;
          s.stacks = 0;
          s.rank = rank;
          sim.schedule(E_DURATION, () => {
            if (s.bomb === id) detonate(sim);
          });
        });
      },
      describe(rank, sheet) {
        const d = eDamage(rank, sheet);
        return [`Physical damage: ${fmt(d)}, up to ${fmt(d * (1 + E_PER_STACK * E_STACKS))} at 4 stacks`];
      },
    },
    // "Tristana fires a cannonball dealing 225–325 (+70% bonus AD) (+100% AP) magic damage and knocking
    // the target back." (game data)
    R: {
      slot: 'R',
      name: 'Buster Shot',
      icon: kitIcon('Tristana', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: () => R_CD,
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(R_CAST + R_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Buster Shot', 'magic', rDamage(rank, sim.sheet)));
          sim.applyCC('knockup', rankValue(R_STUN, rank));
          addStack(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}; knocks back`];
      },
    },
  },
};
