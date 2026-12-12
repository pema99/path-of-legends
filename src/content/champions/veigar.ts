/**
 * Veigar — values from CommunityDragon veigar.bin.json (reference/kits/Veigar.json, 16.24),
 * mechanics from the League Wiki.
 */
import type { AnalyticContext, ChampionKit, Effect, EffectContext, StatSheet } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Veigar';

const Q_BASE = [80, 120, 160, 200, 240];
const Q_RATIO = [0.5, 0.55, 0.6, 0.65, 0.7];
const Q_CD = [6, 5.5, 5, 4.5, 4];
const W_BASE = [85, 140, 195, 250, 305];
const W_RATIO = [0.7, 0.8, 0.9, 1, 1.1];
const W_CD = 8;
const W_DELAY = 1.2; // from the start of the cast
const E_STUN = [1.5, 1.75, 2, 2.25, 2.5];
const E_CD = [20, 18.5, 17, 15.5, 14];
const E_DELAY = 0.5; // cage erects 0.5 s after the cast
const R_BASE = [175, 250, 325];
const R_RATIO = [0.65, 0.7, 0.75];
const R_CD = [120, 90, 60];
const CAST = 0.25;

/** Phenomenal Evil stacks from the options: a fixed count, or a rate × game time. */
function stacksFor(ctx: EffectContext) {
  const n =
    ctx.opt<string>('stackMode') === 'fixed'
      ? ctx.opt<number>('stacks')
      : ctx.opt<number>('stacksPerMinute') * ctx.gameMinute;
  return Math.max(0, Math.floor(n));
}

/** The stacks' AP is Veigar's only 'kit' AP, so the sheet carries the stack count. */
const stacksOf = (sheet?: StatSheet) => sheet?.flatByKind.kit?.ap ?? 0;

/** Dark Matter: 8 × 0.9^N seconds, N = completed sets of 50 Phenomenal Evil stacks. */
const wCooldown = (sheet?: StatSheet) => W_CD * 0.9 ** Math.floor(stacksOf(sheet) / 50);

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + rankValue(Q_RATIO, rank) * s.total.ap;
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + rankValue(W_RATIO, rank) * s.total.ap;
const rMin = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + rankValue(R_RATIO, rank) * s.total.ap;
/** +1.5% per 1% missing health, capped at +100% (66.67% missing health). */
export const rMultiplier = (hpFraction: number) => 1 + Math.min(1, 1.5 * Math.max(0, 1 - hpFraction));

/** Primordial Burst's multiplier: at the hit in a combo; averaged over the target's health in a rotation. */
function burstMult(ctx: AnalyticContext, t?: number) {
  if (t !== undefined) return rMultiplier(ctx.targetHpAt(t));
  // 1 + E[min(1, 1.5 × missing)] = 1 + ∫ P(missing > u / 1.5) du.
  let sum = 0;
  const n = 12;
  for (let i = 0; i < n; i++) sum += ctx.targetBelow(1 - (i + 0.5) / n / 1.5);
  return 1 + sum / n;
}

const effect: Effect = {
  id: ID,
  name: 'Veigar',
  kind: 'kit',
  options: [
    {
      id: 'stackMode',
      label: 'Phenomenal Evil stacks',
      type: 'select',
      default: 'time',
      choices: [
        { value: 'time', label: 'From game time' },
        { value: 'fixed', label: 'Fixed number' },
      ],
      affects: ['damage'],
      help: 'Each stack is 1 AP. "From game time" uses the stacks-per-minute rate × the game time setting.',
    },
    {
      id: 'stacksPerMinute',
      label: 'Stacks per minute (from game time)',
      type: 'number',
      default: 8,
      min: 0,
      max: 30,
      step: 1,
      affects: ['damage'],
    },
    {
      id: 'stacks',
      label: 'Stacks (fixed number)',
      type: 'number',
      default: 200,
      min: 0,
      max: 2000,
      step: 10,
      affects: ['damage'],
    },
  ],
  notes: [
    'Stacks gained during the fight (1 per champion hit) are not added.',
    'Event Horizon is assumed to stun the target as soon as the cage forms.',
    'Baleful Strike and Primordial Burst land at the end of their cast (no travel time).',
  ],
  modifiers: (ctx) => [{ stat: 'ap', op: 'add', value: stacksFor(ctx), kind: 'kit', source: 'Phenomenal Evil Power' }],
};

export const veigar: ChampionKit = {
  key: 'Veigar',
  effect,
  passive: {
    name: 'Phenomenal Evil Power',
    icon: kitIcon('Veigar', 'P'),
    describe(sheet) {
      const n = stacksOf(sheet);
      return [
        `${fmt(n)} stacks: +${fmt(n)} AP`,
        `Dark Matter cooldown: ${fmt(wCooldown(sheet), 2)} s (−10% per 50 stacks, multiplicative)`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['E', 'W', 'Q', 'R'],
  defaultPriority: ['R', 'W', 'Q', 'E', 'AA'],
  abilities: {
    // Baleful Strike: "blasts a dark bolt that deals 80–240 (+50–70% AP) magic damage to the
    // first two enemies hit."
    Q: {
      slot: 'Q',
      name: 'Baleful Strike',
      icon: kitIcon('Veigar', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }) },
      cast(sim, rank) {
        sim.schedule(CAST, () => {
          if (sim.target.targetable) sim.deal(hit(ID, 'Q', 'Q · Baleful Strike', 'magic', qDamage(rank, sim.sheet)));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // Dark Matter: "strikes the target location after a 1.2 s delay (from the start of the cast),
    // dealing 85–305 (+70–110% AP) magic damage. Cooldown 8 × 0.9^N, N = number of times 50
    // Phenomenal Evil stacks are earned."
    W: {
      slot: 'W',
      name: 'Dark Matter',
      icon: kitIcon('Veigar', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (_rank, sheet) => wCooldown(sheet),
      lockout: () => CAST,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(W_DELAY, () => {
          if (sim.target.targetable)
            sim.deal(hit(ID, 'W', 'W · Dark Matter', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))} after ${W_DELAY} s`, `Cooldown: ${fmt(wCooldown(sheet), 2)} s`];
      },
    },
    // Event Horizon: "forms a cage that erects after a 0.5 s delay, lasting 3 s. Enemies that
    // collide with its edges are knocked down and stunned for 1.5–2.5 s."
    E: {
      slot: 'E',
      name: 'Event Horizon',
      icon: kitIcon('Veigar', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => CAST,
      analytic: { damage: () => ({}), hits: 0, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(CAST + E_DELAY, () => {
          if (sim.target.targetable) sim.applyCC('stun', rankValue(E_STUN, rank));
        });
      },
      describe(rank) {
        return [`Stun: ${fmt(rankValue(E_STUN, rank), 2)} s`];
      },
    },
    // Primordial Burst: "deals 175–325 (+65–75% AP) magic damage, increased by 1.5% per 1% of the
    // target's missing health, up to double at 66.67% missing health."
    R: {
      slot: 'R',
      name: 'Primordial Burst',
      icon: kitIcon('Veigar', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => CAST,
      analytic: {
        damage: (rank, ctx, w) => {
          const rs = w.castTimes?.R;
          const m = rs?.length ? rs.reduce((a, t) => a + burstMult(ctx, t + CAST - 0.01), 0) / rs.length : burstMult(ctx);
          return { magic: rMin(rank, ctx.sheet) * m };
        },
      },
      cast(sim, rank) {
        sim.schedule(CAST, () => {
          if (!sim.target.targetable) return;
          const mult = rMultiplier(sim.target.hp / sim.target.maxHp);
          sim.deal(hit(ID, 'R', 'R · Primordial Burst', 'magic', rMin(rank, sim.sheet) * mult));
        });
      },
      describe(rank, sheet) {
        const min = rMin(rank, sheet);
        return [`Magic damage: ${fmt(min)} to ${fmt(2 * min)} (max at 66.7% missing health)`];
      },
    },
  },
};
