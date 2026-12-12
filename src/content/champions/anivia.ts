/**
 * Anivia — numbers from CommunityDragon game data (reference/kits/Anivia.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Anivia';

const ICED = 'anivia.iced';
const Q_ICED = 3;

const Q_PASS = [50, 70, 90, 110, 130];
const Q_PASS_AP = 0.25;
const Q_BLAST = [60, 95, 130, 165, 200];
const Q_BLAST_AP = 0.45;
const Q_STUN = [1.1, 1.2, 1.3, 1.4, 1.5];
const Q_CD = [11, 10, 9, 8, 7];
const Q_CAST = 0.25;
const Q_TRAVEL = 600 / 850; // ~600 units at 850 missile speed (game data; wiki: 950)

const E_BASE = [55, 80, 105, 130, 155];
const E_AP = 0.55;
const E_CD = 4;
const E_CAST = 0.25;
const E_TRAVEL = 600 / 1600;

// Glacial Storm: 30/45/60 (+12.5% AP) per second in 0.5 s ticks; 300% once formed (1.5 s).
const R_DPS = [30, 45, 60];
const R_DPS_AP = 0.125;
const R_TICK = 0.5;
const R_GROWTH = 1.5;
const R_FORMED = 3;
const R_CHILL = 1.5; // slow: ChillDuration 1 × SlowDurationAtMaxMultiplier 1.5
const R_CD = [4, 3, 2];

/** Rebirth egg bonus armor and MR: −40, +15 at levels 5, 8, 12 and 15 (up to +20). */
export const eggResists = (level: number) => -40 + 15 * [5, 8, 12, 15].filter((l) => level >= l).length;

const qPass = (rank: number, ap: number) => rankValue(Q_PASS, rank) + Q_PASS_AP * ap;
const qBlast = (rank: number, ap: number) => rankValue(Q_BLAST, rank) + Q_BLAST_AP * ap;
const eDamage = (rank: number, ap: number) => rankValue(E_BASE, rank) + E_AP * ap;
/** Glacial Storm damage per 0.5 s tick, before the formed-storm multiplier. */
export const stormTick = (rank: number, ap: number) => (rankValue(R_DPS, rank) + R_DPS_AP * ap) * R_TICK;

/**
 * Glacial Storm state: when it was cast (null: off). A simulation that starts mid-combat
 * (analytical DPS) starts with a formed storm, as in a long fight where it is kept up.
 */
const storm = simState((sim) => ({ since: sim.t > 0 ? -Infinity : (null as number | null) }));

const uptimeOf = (sim: SimApi) => Math.max(0, Math.min(100, sim.opt<number>(ID, 'stormUptime'))) / 100;

/** Is a fully formed Glacial Storm on the target (it Ices)? */
function stormFormed(sim: SimApi) {
  const since = sim.state(storm).since;
  return sim.rank('R') > 0 && since !== null && sim.t - since >= R_GROWTH - 1e-9 && uptimeOf(sim) > 0;
}

function stormTickFn(sim: SimApi) {
  const rank = sim.rank('R');
  const since = sim.state(storm).since;
  if (rank <= 0 || since === null || !sim.target.targetable) return;
  const formed = sim.t - since >= R_GROWTH - 1e-9;
  const uptime = uptimeOf(sim);
  const raw = stormTick(rank, sim.sheet.total.ap) * (formed ? R_FORMED : 1) * uptime;
  sim.deal(hit(ID, 'R', 'R · Glacial Storm', 'magic', raw, ['ability', 'aoe', 'dot']));
  sim.applyCC('slow', formed ? R_CHILL : 1);
}

/** Glacial Storm ticks (0.5 s) once toggled on: all of a DPS rotation using it, a combo from the start. */
const stormOn = (ctx: AnalyticContext, w: AnalyticWindow) => ctx.rank('R') > 0 && w.used.has('R') && ctx.opt<number>('stormUptime') > 0;
const stormTicks = (w: AnalyticWindow) => (w.fresh ? Math.floor(w.duration / R_TICK) : w.duration / R_TICK);
/** Formed (×3) after 1.5 s: the first 3 ticks of a combo are not. */
const stormDamage = (ctx: AnalyticContext, w: AnalyticWindow) => {
  if (!stormOn(ctx, w)) return 0;
  const n = stormTicks(w);
  const early = w.fresh ? Math.min(n, R_GROWTH / R_TICK) : 0;
  return stormTick(ctx.rank('R'), ctx.sheet.total.ap) * (early + R_FORMED * (n - early)) * (Math.min(100, ctx.opt<number>('stormUptime')) / 100);
};

const effect: Effect = {
  id: ID,
  name: 'Anivia',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'R · Glacial Storm', magic: stormDamage(ctx, w), aoe: true }],
    adjust: (ctx, w) => {
      if (!stormOn(ctx, w)) return;
      w.abilityHits += stormTicks(w);
      w.cc += stormTicks(w);
    },
  },
  options: [
    {
      id: 'stormUptime',
      label: 'Glacial Storm uptime on the target (%)',
      type: 'number',
      default: 75,
      min: 0,
      max: 100,
      step: 5,
      affects: ['damage'],
      help: 'Share of storm ticks that hit the target once it is up (targets walk out of it).',
    },
    {
      id: 'rebirth',
      label: 'Rebirth egg in eHP (passive off cooldown)',
      type: 'boolean',
      default: false,
      affects: ['ehp'],
      help: 'The egg has full health and −40 to +20 bonus armor and MR; it must survive 6 s.',
    },
  ],
  notes: [
    'Glacial Storm stays on once cast (a toggle; mana is not modelled); uptime scales its damage.',
    'Flash Frost explodes on the target as it passes through (both hits land).',
  ],
  hooks: {
    init(sim) {
      sim.state(storm); // create the storm state at the simulation's start time
    },
    periodic: { interval: R_TICK, fn: stormTickFn },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('rebirth')) return undefined;
    const b = eggResists(ctx.sheet.level);
    const { armor, mr } = ctx.sheet.total;
    // The egg is a second health pool with modified resists: average of the physical and magic ratios.
    const ratio = (r: number) => (100 + Math.max(0, r)) / (100 + Math.max(0, r + b));
    const mult = (1 / ratio(armor) + 1 / ratio(mr)) / 2;
    return {
      healthPoolMultiplier: mult,
      describe: () => [`Rebirth egg: full health with ${b >= 0 ? '+' : ''}${fmt(b)} armor and MR → +${fmt(mult * 100)}% health pool`],
    };
  },
};

export const anivia: ChampionKit = {
  key: 'Anivia',
  effect,
  passive: {
    name: 'Rebirth',
    icon: kitIcon('Anivia', 'P'),
    describe(sheet: StatSheet) {
      const b = eggResists(sheet.level);
      return [`On fatal damage, becomes an egg with full health and ${b >= 0 ? '+' : ''}${fmt(b)} armor and MR for 6 s (240 s cooldown).`];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['Q', 'R', 'E', 'AA', 'E', 'Q', 'E'],
  defaultPriority: ['R', 'Q', 'E', 'AA'],
  abilities: {
    // "A sphere of ice deals 50–130 (+25% AP) magic damage to enemies it passes through and
    // chills them; it detonates (recast or at max range) for 60–200 (+45% AP) magic damage,
    // stunning for 1.1–1.5 s." Hits apply Iced for 3 s (Frostbite deals double damage).
    Q: {
      slot: 'Q',
      name: 'Flash Frost',
      icon: kitIcon('Anivia', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      // Anivia follows the sphere to detonate it on the target (recast), then follows up.
      lockout: () => Q_CAST + Q_TRAVEL,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'Q · Flash Frost', magic: qPass(rank, ctx.sheet.total.ap) },
          { source: 'Q · Flash Frost (detonation)', magic: qBlast(rank, ctx.sheet.total.ap), aoe: true },
        ],
        hits: 2,
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          const ap = sim.sheet.total.ap;
          sim.deal(hit(ID, 'Q', 'Q · Flash Frost', 'magic', qPass(rank, ap)));
          sim.target.setDebuff(ICED, Q_ICED);
          sim.deal(hit(ID, 'Q', 'Q · Flash Frost (detonation)', 'magic', qBlast(rank, ap), ['ability', 'aoe']));
          sim.applyCC('stun', rankValue(Q_STUN, rank));
        });
      },
      describe(rank, sheet) {
        const ap = sheet.total.ap;
        return [
          `Magic damage: ${fmt(qPass(rank, ap))} + ${fmt(qBlast(rank, ap))} detonation = ${fmt(qPass(rank, ap) + qBlast(rank, ap))}`,
          `Stun: ${fmt(rankValue(Q_STUN, rank), 1)} s; Iced for 3 s`,
        ];
      },
    },
    // "Creates an impassable wall of ice for 5 s." No damage.
    W: {
      slot: 'W',
      name: 'Crystallize',
      icon: kitIcon('Anivia', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => 17,
      lockout: () => 0.25,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Wall of ice for 5 s (no damage).'];
      },
    },
    // "Deals 55–155 (+55% AP) magic damage, doubled against Iced targets (hit by Flash Frost or a
    // fully formed Glacial Storm)." Checked when the missile lands.
    E: {
      slot: 'E',
      name: 'Frostbite',
      icon: kitIcon('Anivia', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      analytic: {
        // Doubled on an Iced target: hit by Flash Frost in the last 3 s, or in the formed storm.
        damage: (rank, ctx, w) => {
          const iced = stormOn(ctx, w) ? (w.fresh ? Math.max(0, 1 - R_GROWTH / Math.max(1e-9, w.duration)) : 1) : uptime(w.castsBySlot.Q ?? 0, w, Q_ICED);
          return { magic: eDamage(rank, ctx.sheet.total.ap) * (1 + iced) };
        },
      },
      cast(sim, rank) {
        sim.schedule(E_CAST + E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          const iced = sim.target.hasDebuff(ICED) || stormFormed(sim);
          const raw = eDamage(rank, sim.sheet.total.ap) * (iced ? 2 : 1);
          sim.deal(hit(ID, 'E', iced ? 'E · Frostbite (Iced)' : 'E · Frostbite', 'magic', raw));
        });
      },
      describe(rank, sheet) {
        const d = eDamage(rank, sheet.total.ap);
        return [`Magic damage: ${fmt(d)} (${fmt(2 * d)} against Iced targets)`];
      },
    },
    // "Toggle: a storm deals 30/45/60 (+12.5% AP) magic damage per second (every 0.5 s); after
    // 1.5 s it is fully formed and deals 300% damage and applies Iced."
    R: {
      slot: 'R',
      name: 'Glacial Storm',
      icon: kitIcon('Anivia', 'R'),
      maxRank: 3,
      // Its damage comes from the storm's ticks (a periodic effect), not from the cast.
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0, period: () => Infinity },
      canCast: (sim) => sim.state(storm).since === null,
      cast(sim) {
        sim.state(storm).since = sim.t;
      },
      describe(rank, sheet) {
        const t = stormTick(rank, sheet.total.ap);
        return [`Magic damage per second: ${fmt(2 * t)}, ${fmt(2 * t * R_FORMED)} once formed (after 1.5 s)`];
      },
    },
  },
};
