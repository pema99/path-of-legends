/**
 * Nasus — numbers from CommunityDragon game data (reference/kits/Nasus.json, 16.24),
 * mechanics from the League Wiki.
 */
import { critFactor, uptime } from '../../engine/analytic';
import { attacksPerSecond, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { dot, hit, kitIcon } from './shared';

const ID = 'kit:Nasus';

const Q_BASE = [30, 50, 70, 90, 110];
const Q_CD = [7.5, 6.5, 5.5, 4.5, 3.5];

const W_CD = [15, 14, 13, 12, 11];

const E_INITIAL = [50, 80, 110, 140, 170];
const E_INITIAL_AP = 0.6;
const E_DOT = [10, 16, 22, 28, 34];
const E_DOT_AP = 0.12;
const E_SHRED = [0.3, 0.35, 0.4, 0.45, 0.5];
const E_DURATION = 5;
const E_LINGER = 1;
const E_CAST = 0.25;
const E_DELAY = 0.25;
const E_CD = 12;
const E_SHRED_DEBUFF = 'nasus.eShred';

const R_HEALTH = [300, 450, 600];
const R_RESISTS = [40, 55, 70];
const R_PCT = [0.03, 0.04, 0.05]; // of max health per second
const R_PCT_PER_AP = 0.0001; // +1% per 100 AP
const R_TICK = 0.5;
const R_CAP_PER_SECOND = 240;
const R_DURATION = 15;
const R_CAST = 0.2;
const R_CD = [120, 100, 80];
const R_Q_CDR = 0.5;

/** Siphoning Strike bonus damage: (30–110) × expected crit + stacks (stacks don't crit, game data). */
const qBonus = (rank: number, stacks: number, critMult = 1) => rankValue(Q_BASE, rank) * critMult + stacks;

const rPctPerSecond = (rank: number, sheet: StatSheet) => rankValue(R_PCT, rank) + R_PCT_PER_AP * sheet.total.ap;

const eSeconds = (sim: SimApi) => Math.min(E_DURATION, Math.max(0, Math.round(sim.opt<number>(ID, 'eSeconds'))));

const st = simState(() => ({ qPending: false, qCastAt: -1, rUntil: -1 }));

/** Siphoning Strike's cooldown starts when the empowered attack lands (post-effect). */
function startQCooldown(sim: SimApi, castAt: number) {
  sim.setCooldownRemaining('Q', sim.cooldownRemaining('Q') + (sim.t - castAt));
}

/** The bonus part of the empowered attack: ability damage riding on the attack (it counts as both). */
const qInstance = (sim: SimApi) =>
  hit(ID, 'Q', 'Q · Siphoning Strike', 'physical', qBonus(sim.rank('Q'), sim.opt<number>(ID, 'qStacks'), sim.critMultiplier()));

const eSecondsOf = (ctx: AnalyticContext) => Math.min(E_DURATION, Math.max(0, Math.round(ctx.opt<number>('eSeconds'))));
const stacksOf = (ctx: AnalyticContext) => ctx.opt<number>('qStacks');
/** Fury of the Sands' uptime, from its cooldown (Siphoning Strike's cooldown halves during it). */
const rUpEst = (ctx: AnalyticContext) => {
  const r = ctx.rank('R');
  return r > 0 ? Math.min(1, (R_DURATION * (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.ultimateHaste)) / (100 * rankValue(R_CD, r))) : 0;
};

const effect: Effect = {
  id: ID,
  name: 'Nasus',
  kind: 'kit',
  analytic: {
    shred: (ctx, type, w) =>
      type === 'physical' && ctx.rank('E') > 0
        ? { pct: rankValue(E_SHRED, ctx.rank('E')) * uptime(w.castsBySlot.E ?? 0, w, E_CAST + E_DELAY + eSecondsOf(ctx) + E_LINGER) }
        : undefined,
  },
  options: [
    {
      id: 'qStacks',
      label: 'Siphoning Strike stacks',
      type: 'number',
      default: 300,
      min: 0,
      max: 2000,
      step: 10,
      affects: ['damage'],
      help: '+4 per kill with Siphoning Strike (+10 for champions, large minions and monsters): roughly 12 per minute of farming.',
    },
    {
      id: 'eSeconds',
      label: 'Seconds the target stays in Spirit Fire',
      type: 'number',
      default: E_DURATION,
      min: 0,
      max: E_DURATION,
      step: 1,
      affects: ['damage'],
      help: 'Damage-over-time ticks and armor reduction (which lingers 1 s after leaving).',
    },
    {
      id: 'rInEhp',
      label: 'Fury of the Sands (R) active in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: 'Bonus health, armor and magic resist for 15 s.',
    },
  ],
  notes: [
    'If no basic attack follows Siphoning Strike, its bonus damage is still counted (as if the attack landed).',
    'Siphoning Strike bonus is a separate ability-damage instance landing with the attack.',
  ],
  modifiers(ctx) {
    const ls = 10 + (ctx.level >= 7 ? 5 : 0) + (ctx.level >= 13 ? 5 : 0);
    return [{ stat: 'lifeSteal', op: 'add', value: ls, kind: 'kit', source: 'Soul Eater' }];
  },
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(st);
      if (!s.qPending || !h.basic) return;
      s.qPending = false;
      h.basic.spell = true; // the attack is also spell damage (wiki)
      h.addOnHit(qInstance(sim));
      startQCooldown(sim, s.qCastAt);
    },
    resistReduction(sim, type) {
      if (type === 'physical' && sim.target.hasDebuff(E_SHRED_DEBUFF))
        return { pct: rankValue(E_SHRED, sim.rank('E')) };
      return undefined;
    },
  },
  defense(ctx) {
    const rank = ctx.rank('R');
    if (!ctx.opt<boolean>('rInEhp') || rank <= 0) return undefined;
    const health = rankValue(R_HEALTH, rank);
    const resists = rankValue(R_RESISTS, rank);
    return {
      // Bonus health counts like a shield for eHP (resists apply to both).
      health,
      armor: resists,
      mr: resists,
      describe: () => [`Fury of the Sands: +${fmt(health)} health, +${fmt(resists)} armor and MR`],
    };
  },
};

export const nasus: ChampionKit = {
  key: 'Nasus',
  effect,
  passive: {
    name: 'Soul Eater',
    icon: kitIcon('Nasus', 'P'),
    describe(_sheet, level) {
      const ls = 10 + (level >= 7 ? 5 : 0) + (level >= 13 ? 5 : 0);
      return [`${ls}% life steal`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['R', 'AA', 'Q', 'AA', 'E', 'AA', 'Q', 'AA'],
  defaultPriority: ['R', 'Q', 'AA', 'E'],
  abilities: {
    // "Nasus's next basic attack within 10 s deals 30–110 (+ stacks) bonus physical damage; killing
    // the target grants stacks. Resets the basic attack timer." Cooldown 7.5–3.5 s, post-effect.
    Q: {
      slot: 'Q',
      name: 'Siphoning Strike',
      icon: kitIcon('Nasus', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ physical: qBonus(rank, stacksOf(ctx), critFactor(ctx.sheet)) }),
        resets: 1,
        cycleExtra: (_rank, ctx) => 0.25 / attacksPerSecond(ctx.sheet),
        period: (_rank, ctx, cd) => cd * (1 - R_Q_CDR * rUpEst(ctx)),
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const castAt = sim.t;
        s.qPending = true;
        s.qCastAt = castAt;
        if (s.rUntil > sim.t) sim.setCooldown('Q', rankValue(Q_CD, rank) * (1 - R_Q_CDR));
        sim.resetAttack();
        // If no attack consumes the empowerment within one attack period (combo without AA, or
        // analytical mode), count the bonus damage anyway.
        sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
          if (!s.qPending || s.qCastAt !== castAt) return;
          s.qPending = false;
          if (sim.target.targetable) sim.deal(qInstance(sim));
          startQCooldown(sim, castAt);
        });
      },
      describe(rank) {
        return [
          `Next attack: +${fmt(rankValue(Q_BASE, rank))} + stacks physical (the ${fmt(rankValue(Q_BASE, rank))} can crit), resets the attack timer`,
          `Cooldown ${fmt(rankValue(Q_CD, rank), 1)} s after the attack; halved during Fury of the Sands`,
        ];
      },
    },
    // "Nasus ages an enemy champion, slowing them by 35% (increasing over 5 s) and reducing their
    // attack speed." No damage.
    W: {
      slot: 'W',
      name: 'Wither',
      icon: kitIcon('Nasus', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0.25,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Slow and attack speed reduction (no damage).'];
      },
    },
    // "After 0.25 s, deals 50–170 (+60% AP) magic damage, then 10–34 (+12% AP) magic damage each
    // second for 5 s, and reduces the armor of enemies in it by 30–50% (lingers 1 s)."
    // Wiki totals the damage over time as ×10; game data says (per tick + 0.12 AP) × Duration (5).
    E: {
      slot: 'E',
      name: 'Spirit Fire',
      icon: kitIcon('Nasus', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx) => {
          const ap = ctx.sheet.total.ap;
          return [
            { source: 'E · Spirit Fire', magic: rankValue(E_INITIAL, rank) + E_INITIAL_AP * ap, aoe: true },
            { source: 'E · Spirit Fire (burn)', magic: eSecondsOf(ctx) * (rankValue(E_DOT, rank) + E_DOT_AP * ap), aoe: true },
          ];
        },
        hits: (_rank, ctx) => 1 + eSecondsOf(ctx),
      },
      cast(sim, rank) {
        const seconds = eSeconds(sim);
        sim.schedule(E_CAST + E_DELAY, () => {
          if (!sim.target.targetable) return;
          const ap = sim.sheet.total.ap;
          sim.deal(hit(ID, 'E', 'E · Spirit Fire', 'magic', rankValue(E_INITIAL, rank) + E_INITIAL_AP * ap, ['ability', 'aoe']));
          sim.target.setDebuff(E_SHRED_DEBUFF, seconds + E_LINGER);
          if (seconds > 0)
            dot(
              sim,
              { source: 'E · Spirit Fire (burn)', effectId: ID, type: 'magic', raw: rankValue(E_DOT, rank) + E_DOT_AP * ap, slot: 'E', tags: ['ability', 'aoe', 'dot'] },
              seconds,
              1,
            );
        });
      },
      describe(rank, sheet) {
        const ap = sheet.total.ap;
        return [
          `Magic damage: ${fmt(rankValue(E_INITIAL, rank) + E_INITIAL_AP * ap)} + ${fmt(rankValue(E_DOT, rank) + E_DOT_AP * ap)}/s for 5 s`,
          `Armor reduction: ${fmt(rankValue(E_SHRED, rank) * 100)}% while in the fire`,
        ];
      },
    },
    // "Nasus empowers himself for 15 s: +300/450/600 health, +40/55/70 armor and MR, Siphoning
    // Strike cooldown halved, and every 0.5 s deals magic damage equal to 3/4/5% (+1% per 100 AP)
    // of nearby enemies' max health per second, capped at 240 per second."
    R: {
      slot: 'R',
      name: 'Fury of the Sands',
      icon: kitIcon('Nasus', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: (R_DURATION / R_TICK) * Math.min(R_CAP_PER_SECOND, rPctPerSecond(rank, ctx.sheet) * ctx.target.maxHealth) * R_TICK }),
        aoe: true,
        hits: R_DURATION / R_TICK,
      },
      cast(sim, rank) {
        sim.state(st).rUntil = sim.t + R_CAST + R_DURATION;
        sim.schedule(R_CAST, () => {
          const pct = rPctPerSecond(rank, sim.sheet);
          const perTick = Math.min(R_CAP_PER_SECOND, pct * sim.target.maxHp) * R_TICK;
          dot(sim, { source: 'R · Fury of the Sands', effectId: ID, type: 'magic', raw: perTick, slot: 'R', tags: ['ability', 'aoe', 'dot'] }, R_DURATION / R_TICK, R_TICK);
        });
      },
      describe(rank, sheet, target) {
        const pct = rPctPerSecond(rank, sheet);
        const perSecond = Math.min(R_CAP_PER_SECOND, pct * target.maxHealth);
        return [
          `Magic damage: ${fmt(pct * 100, 2)}% max health per second = ${fmt(perSecond)}/s (cap 240), ${fmt(perSecond * R_DURATION)} over 15 s`,
          `+${fmt(rankValue(R_HEALTH, rank))} health, +${fmt(rankValue(R_RESISTS, rank))} armor and MR; Siphoning Strike cooldown halved`,
        ];
      },
    },
  },
};
