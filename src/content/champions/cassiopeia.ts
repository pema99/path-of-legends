/**
 * Cassiopeia — numbers from CommunityDragon game data (reference/kits/Cassiopeia.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { dot, heal, hit, kitIcon } from './shared';

const ID = 'kit:Cassiopeia';
const POISON = 'cassiopeia.poison';

const Q_BASE = [65, 100, 135, 170, 205];
const Q_AP = 0.75;
const Q_CD = 3.5;
const Q_CAST = 0.25;
const Q_DELAY = 0.4; // blast after the cast time
const Q_DURATION = 3;
const Q_TICKS = 7;

const W_DPS = [20, 25, 30, 35, 40];
const W_AP = 0.1; // per second
const W_CD = [24, 22, 20, 18, 16];
const W_CAST = 0.25;
const W_TRAVEL = 0.25; // bolts land and the clouds form (approximate)
const W_TICK = 0.263; // a tick is a quarter of the damage per second; 19 ticks over the 5 s cloud (wiki)
const W_MAX_TICKS = 19;
const W_CLOUD = 5;

const E_BASE_FROM = 50; // levelBreakpoints(L1 50, +4.1176/lvl): 50 at level 1 to 120 at 18
const E_BASE_PER_LEVEL = 70 / 17;
const E_AP = 0.2;
const E_BONUS = [20, 45, 70, 95, 120];
const E_BONUS_AP = 0.45;
const E_CD = 0.75;
const E_CAST = 0.125;
const E_TRAVEL = 0.2; // bolt speed 2500

const R_BASE = [125, 225, 325];
const R_AP = 0.75;
const R_CD = [120, 100, 80];
const R_CAST = 0.5;
const R_STUN = 2;

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * s.total.ap;
const wTick = (rank: number, s: StatSheet) => (rankValue(W_DPS, rank) + W_AP * s.total.ap) / 4;
const eBase = (s: StatSheet) => E_BASE_FROM + E_BASE_PER_LEVEL * (Math.min(18, s.level) - 1) + E_AP * s.total.ap;
const eBonus = (rank: number, s: StatSheet) => rankValue(E_BONUS, rank) + E_BONUS_AP * s.total.ap;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_AP * s.total.ap;

/** Miasma ticks for the time the target spends in the clouds. */
export const miasmaTicks = (seconds: number) => Math.min(W_MAX_TICKS, Math.floor(Math.max(0, seconds) / W_TICK + 1e-9));

/**
 * A simulation that starts mid-combat (analytical long-run DPS) treats the target as always
 * poisoned: in a long fight Noxious Blast (3.5 s cooldown, 3 s poison) keeps it up.
 */
const cassState = simState((sim) => ({ steady: sim.t > 0 }));
const poisoned = (sim: SimApi) => sim.state(cassState).steady || sim.target.hasDebuff(POISON);

/**
 * Poisoned share of Twin Fang hits: in a combo, fangs landing within Noxious Blast's 3 s or
 * Miasma's cloud; in a rotation, the poison's uptime.
 */
function poisonedShare(ctx: AnalyticContext, w: AnalyticWindow) {
  if (!w.castTimes) return uptime((w.castsBySlot.Q ?? 0) + (w.castsBySlot.W ?? 0), w, Q_DURATION);
  const fangs = (w.castTimes.E ?? []).map((t) => t + E_CAST + E_TRAVEL);
  const q = (w.castTimes.Q ?? []).map((t) => t + Q_CAST + Q_DELAY);
  const cloud = Math.max(W_TICK, Math.min(W_CLOUD, ctx.opt<number>('wSeconds')));
  const wt = (w.castTimes.W ?? []).map((t) => t + W_CAST + W_TRAVEL);
  return fangs.length ? fangs.filter((t) => q.some((b) => t >= b && t <= b + Q_DURATION) || wt.some((b) => t >= b && t <= b + cloud)).length / fangs.length : 0;
}
const wTicksOf = (ctx: AnalyticContext) => Math.max(1, miasmaTicks(Math.min(W_CLOUD, ctx.opt<number>('wSeconds'))));

const effect: Effect = {
  id: ID,
  name: 'Cassiopeia',
  kind: 'kit',
  analytic: {},
  options: [
    {
      id: 'wSeconds',
      label: 'Seconds the target stays in Miasma (W)',
      type: 'number',
      default: 2,
      min: 0,
      max: W_CLOUD,
      step: 0.5,
      affects: ['damage'],
      help: 'The clouds last 5 s and tick every 0.263 s (19 ticks at most).',
    },
  ],
  notes: [
    'Long-run analytical DPS assumes the target is always poisoned for Twin Fang.',
    'Noxious Blast and Miasma always hit; Petrifying Gaze always stuns (target facing Cassiopeia).',
  ],
  hooks: {
    init(sim) {
      sim.state(cassState); // record whether this simulation starts mid-combat
    },
  },
};

export const cassiopeia: ChampionKit = {
  key: 'Cassiopeia',
  effect,
  passive: {
    name: 'Serpentine Grace',
    icon: kitIcon('Cassiopeia', 'P'),
    describe(_sheet, level) {
      return [
        `Movement speed bonuses ${fmt(5 + 1.8 * (Math.min(18, level) - 1), 1)}% more effective; Cassiopeia can't buy boots.`,
      ];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['Q', 'E', 'W', 'E', 'R', 'E', 'E', 'E'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Cassiopeia blasts an area after a 0.4 s delay, poisoning enemies for 3 s and dealing
    // 65–205 (+75% AP) magic damage over the duration" (7 ticks, one every 0.429 s).
    Q: {
      slot: 'Q',
      name: 'Noxious Blast',
      icon: kitIcon('Cassiopeia', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), hits: Q_TICKS, aoe: true },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_DELAY, () => {
          if (!sim.target.targetable) return;
          sim.target.setDebuff(POISON, Q_DURATION);
          const perTick = qDamage(rank, sim.sheet) / Q_TICKS;
          dot(sim, { ...hit(ID, 'Q', 'Q · Noxious Blast', 'magic', perTick), tags: ['ability', 'dot', 'aoe'] }, Q_TICKS, Q_DURATION / Q_TICKS);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage over 3 s: ${fmt(qDamage(rank, sheet))} (poisons)`];
      },
    },
    // "Releases clouds of poison for 5 s: enemies inside are poisoned, grounded, slowed by
    // 40–80% and take 20–40 (+10% AP) magic damage per second."
    W: {
      slot: 'W',
      name: 'Miasma',
      icon: kitIcon('Cassiopeia', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: wTicksOf(ctx) * wTick(rank, ctx.sheet) }), hits: (_rank, ctx) => wTicksOf(ctx), aoe: true, cc: 1 },
      cast(sim, rank) {
        const seconds = Math.min(W_CLOUD, sim.opt<number>(ID, 'wSeconds'));
        // At least one tick, so the ability always registers when it is cast.
        const ticks = Math.max(1, miasmaTicks(seconds));
        sim.schedule(W_CAST + W_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.target.setDebuff(POISON, Math.max(W_TICK, seconds));
          sim.applyCC('slow', Math.max(W_TICK, seconds));
          dot(sim, { ...hit(ID, 'W', 'W · Miasma', 'magic', wTick(rank, sim.sheet)), tags: ['ability', 'dot', 'aoe'] }, ticks, W_TICK);
        });
      },
      describe(rank, sheet) {
        const dps = 4 * wTick(rank, sheet);
        return [`Magic damage: ${fmt(dps)} per second in the clouds (${fmt(W_MAX_TICKS * wTick(rank, sheet))} over the full 5 s)`];
      },
    },
    // "Deals 50–120 (by level) (+20% AP) magic damage. Against poisoned targets it deals
    // 20–120 (+45% AP) bonus magic damage." Cooldown 0.75 s.
    E: {
      slot: 'E',
      name: 'Twin Fang',
      icon: kitIcon('Cassiopeia', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx, w) => ({ magic: eBase(ctx.sheet) + poisonedShare(ctx, w) * eBonus(rank, ctx.sheet) }),
        // Attacks woven between fangs hold the next one back by their windup (about a quarter of the cooldown).
        cycleExtra: () => 0.25 * E_CD,
        restore: (rank, ctx, w) => [{ type: 'heal', amount: poisonedShare(ctx, w) * [0.1, 0.115, 0.13, 0.145, 0.16][rank - 1] * ctx.sheet.total.ap }],
      },
      cast(sim, rank) {
        sim.schedule(E_CAST + E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          const raw = eBase(sim.sheet) + (poisoned(sim) ? eBonus(rank, sim.sheet) : 0);
          sim.deal(hit(ID, 'E', 'E · Twin Fang', 'magic', raw));
          if (poisoned(sim)) heal(sim, 'Cassiopeia', 'E', 'E · Twin Fang', [0.1, 0.115, 0.13, 0.145, 0.16][rank - 1] * sim.sheet.total.ap);
        });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(eBase(sheet))}; ${fmt(eBase(sheet) + eBonus(rank, sheet))} against poisoned targets`,
        ];
      },
    },
    // "Deals 125–325 (+75% AP) magic damage in a cone; enemies facing her are stunned for 2 s,
    // others slowed by 40%."
    R: {
      slot: 'R',
      name: 'Petrifying Gaze',
      icon: kitIcon('Cassiopeia', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Petrifying Gaze', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('stun', R_STUN);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}; 2 s stun`];
      },
    },
  },
};
