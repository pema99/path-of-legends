/**
 * Sivir — numbers from CommunityDragon game data (reference/kits/Sivir.json, 16.24),
 * mechanics from the League Wiki.
 */
import { critFactor, uptime } from '../../engine/analytic';
import { attacksPerSecond, simState, totalCritDamage, type AbilitySlot, type ChampionKit, type Effect, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Sivir';

const Q_BASE = [60, 85, 110, 135, 160];
const Q_BONUS_AD = 0.7;
const Q_AP = 0.6;
const Q_CRIT_RATIO = 0.4;
const Q_CD = [10, 9.5, 9, 8.5, 8];
const Q_CAST = 0.25;
const Q_CAST_REDUCTION = 0.5; // per 100% bonus attack speed
const Q_CAST_REDUCTION_MAX = 0.6;
const Q_OUT = 0.3; // outgoing travel to the target (~450 units at 1450)
const Q_RETURN = 1.3; // out to max range and back to the target

const W_AS = [20, 25, 30, 35, 40];
const W_BOUNCE = [0.4, 0.425, 0.45, 0.475, 0.5];
const W_CD = 12;
const W_DURATION = 4;
const W_BUFF = 'sivir.ricochet';
const W_BOUNCE_DELAY = 0.15;

const E_CD = [24, 22.5, 21, 19.5, 18];

const R_CD = [120, 100, 80];
const R_DURATION = [8, 10, 12];
const R_REFUND = 0.5; // seconds off basic ability cooldowns per attack

/** Boomerang Blade per pass: (60–160 + 70% bonus AD + 60% AP) × (1 + 40% × crit chance × (crit damage − 1)). */
export function qDamage(rank: number, s: StatSheet) {
  const pre = rankValue(Q_BASE, rank) + Q_BONUS_AD * (s.total.ad - s.base.ad) + Q_AP * s.total.ap;
  const crit = Math.min(1, s.total.critChance / 100);
  return pre * (1 + Q_CRIT_RATIO * crit * (totalCritDamage(s) - 1));
}

/** Cast time 0.25 s, reduced by 50% of bonus attack speed, at most 60% (0.1 s). */
export const qCast = (s?: StatSheet) =>
  Q_CAST * (1 - Math.min(Q_CAST_REDUCTION_MAX, Q_CAST_REDUCTION * Math.max(0, s?.total.attackSpeed ?? 0) / 100));

const hunt = simState(() => ({ until: -1 }));

/** Attacks during Ricochet (4 s after each cast). */
function ricochetAttacks(w: AnalyticWindow) {
  const ws = w.castTimes?.W;
  if (!ws) return w.autos * uptime(w.castsBySlot.W ?? 0, w, W_DURATION);
  return (w.autoTimes ?? []).filter((a) => ws.some((t) => a >= t && a < t + W_DURATION)).length;
}
/** On the Hunt's share of the time: its duration over its cooldown. */
const huntUpOf = (ctx: AnalyticContext) => {
  const r = ctx.rank('R');
  if (r <= 0) return 0;
  const cd = (rankValue(R_CD, r) * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.ultimateHaste);
  return Math.min(1, rankValue(R_DURATION, r) / cd);
};

const effect: Effect = {
  id: ID,
  name: 'Sivir',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const r = ctx.rank('W');
      if (r <= 0 || !ctx.opt<boolean>('wBounce')) return [];
      return [{ source: 'W · Ricochet bounce', physical: ricochetAttacks(w) * rankValue(W_BOUNCE, r) * ctx.sheet.total.ad * critFactor(ctx.sheet) }];
    },
    stats: (ctx, w) => {
      const r = ctx.rank('W');
      const up = r > 0 ? uptime(w.castsBySlot.W ?? 0, w, W_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * rankValue(W_AS, r), kind: 'buff', source: 'Ricochet' }] : [];
    },
    // On the Hunt: each attack takes 0.5 s off basic ability cooldowns.
    cooldownRate: (ctx, slot) => (slot === 'R' ? 1 : 1 + R_REFUND * attacksPerSecond(ctx.sheet) * huntUpOf(ctx)),
  },
  options: [
    {
      id: 'qPasses',
      label: 'Boomerang Blade hits the target',
      type: 'select',
      default: '2',
      choices: [
        { value: '2', label: 'Both ways' },
        { value: '1', label: 'One way' },
      ],
      affects: ['damage'],
    },
    {
      id: 'wBounce',
      label: 'Ricochet bounces back to the target (another enemy nearby)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Each enemy can be bounced to once more per attack: with any other enemy (minion or champion) near the target, each empowered attack hits the target with one bounce.',
    },
  ],
  notes: [
    'Boomerang Blade’s return hits 1.3 s after the throw (travel to max range and back).',
    'Ricochet bounces hit the target once per empowered attack, never more.',
  ],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      // Ricochet: the bounce crits if the attack does (expected crit), deals proc damage, no on-hit.
      const wRank = sim.rank('W');
      if (wRank > 0 && sim.hasBuff(W_BUFF) && sim.opt<boolean>(ID, 'wBounce')) {
        const raw = rankValue(W_BOUNCE, wRank) * sim.sheet.total.ad * (h.basic.canCrit ? sim.critMultiplier() : 1);
        sim.schedule(W_BOUNCE_DELAY, () => {
          if (sim.target.targetable) sim.deal(hit(ID, 'W', 'W · Ricochet bounce', 'physical', raw, ['proc']));
        }, 'hit');
      }
      // On The Hunt: attacks against champions take 0.5 s off basic ability cooldowns.
      if (sim.state(hunt).until >= sim.t)
        for (const s of ['Q', 'W', 'E'] as AbilitySlot[]) {
          const left = sim.cooldownRemaining(s);
          if (left > 0) sim.setCooldownRemaining(s, Math.max(0, left - R_REFUND));
        }
    },
  },
};

export const sivir: ChampionKit = {
  key: 'Sivir',
  effect,
  passive: {
    name: 'Fleet of Foot',
    icon: kitIcon('Sivir', 'P'),
    describe() {
      return ['Bonus movement speed after hitting champions (movement is not part of any metric).'];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['R', 'W', 'AA', 'Q', 'AA', 'AA', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'AA'],
  abilities: {
    // "Sivir hurls her crossblade like a boomerang, dealing 60–160 (+70% bonus AD) (+60% AP)
    // physical damage [+0–40% based on crit chance] to all enemies it cuts through", each way.
    Q: {
      slot: 'Q',
      name: 'Boomerang Blade',
      icon: kitIcon('Sivir', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: (_rank, sheet) => qCast(sheet),
      analytic: {
        damage: (rank, ctx) => ({ physical: (ctx.opt<string>('qPasses') === '1' ? 1 : 2) * qDamage(rank, ctx.sheet) }),
        aoe: true,
        hits: (_rank, ctx) => (ctx.opt<string>('qPasses') === '1' ? 1 : 2),
      },
      cast(sim, rank) {
        const cast = qCast(sim.sheet);
        const passes = sim.opt<string>(ID, 'qPasses') === '1' ? 1 : 2;
        const delays = passes === 2 ? [Q_OUT, Q_RETURN] : [Q_OUT];
        for (const d of delays)
          sim.schedule(cast + d, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'Q', 'Q · Boomerang Blade', 'physical', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          }, 'hit');
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(qDamage(rank, sheet))} per pass, ×2 if it hits both ways`,
          `Cast time: ${fmt(qCast(sheet), 3)} s`,
        ];
      },
    },
    // "For the next 4 seconds, Sivir gains 20–40% attack speed and her attacks bounce to
    // surrounding enemies dealing 40–50% AD physical damage each bounce, up to 8 bounces.
    // Bounces critically strike if the attack does." Resets the attack timer.
    W: {
      slot: 'W',
      name: 'Ricochet',
      icon: kitIcon('Sivir', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0, resets: 1 },
      cast(sim, rank) {
        if (!sim.hasBuff(W_BUFF)) sim.resetAttack();
        sim.setBuff(W_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(W_AS, rank), source: 'Ricochet' }], W_DURATION);
      },
      describe(rank, sheet) {
        return [
          `+${fmt(rankValue(W_AS, rank))}% attack speed for 4 s`,
          `Bounce: ${fmt(rankValue(W_BOUNCE, rank) * sheet.total.ad)} physical (${fmt(rankValue(W_BOUNCE, rank) * 100, 1)}% AD)`,
        ];
      },
    },
    // "Blocks the next enemy ability for 1.5 s; heals if one is blocked." No damage or eHP effect.
    E: {
      slot: 'E',
      name: 'Spell Shield',
      icon: kitIcon('Sivir', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Blocks one enemy ability (not part of any metric).'];
      },
    },
    // "Sivir rallies nearby allies (20–30% move speed for 8–12 s). Sivir's attacks against
    // champions while On The Hunt reduce the cooldown of her basic abilities by 0.5 seconds."
    R: {
      slot: 'R',
      name: 'On The Hunt',
      icon: kitIcon('Sivir', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim, rank) {
        sim.state(hunt).until = sim.t + rankValue(R_DURATION, rank);
      },
      describe(rank) {
        return [`For ${fmt(rankValue(R_DURATION, rank))} s, each attack takes 0.5 s off Q/W/E cooldowns`];
      },
    },
  },
};
