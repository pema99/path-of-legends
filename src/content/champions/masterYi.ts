/**
 * Master Yi — numbers from CommunityDragon game data (reference/kits/MasterYi.json, 16.24),
 * mechanics from the League Wiki.
 */
import { critFactor, uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:MasterYi';

// Double Strike
const P_ATTACKS = 4; // AttackCount: every 4th consecutive attack strikes twice
const P_STACK_DURATION = 4;
const P_AD = 0.5;
const P_DELAY = 0.05; // the second strike follows the first almost at once

// Alpha Strike
const Q_CD = [20, 19.5, 19, 18.5, 18];
const Q_BASE = [20, 40, 60, 80, 100];
const Q_AD = 0.6; // game data: 0.6 × AD (the wiki says "AD" too)
const Q_MARKS = 4; // AlphaStrikeBounces: alone, every mark lands on the same target
const Q_SUBSEQUENT = 0.25;
const Q_ON_HIT = 0.75; // first mark; later marks apply on-hit at 0.75 × 0.25 = 18.75%
const Q_MARK_INTERVAL = 0.231;
const Q_LOCKOUT = 1.087; // wiki: ~1.087 s from cast until Yi can act again
const Q_ATTACK_REFUND = 1;

// Meditate
const W_CD = 10;
const W_DR = [0.45, 0.475, 0.5, 0.525, 0.55];

// Wuju Style
const E_CD = 14;
const E_BASE = [20, 25, 30, 35, 40];
const E_BONUS_AD = 0.35;
const E_DURATION = 5;

// Highlander
const R_CD = 85;
const R_AS = [25, 45, 65];
const R_DURATION = 7;
const R_BUFF = 'masterYi.highlander';

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AD * sheet.total.ad;
const wujuDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_BONUS_AD * bonus(sheet, 'ad');

const st = simState(() => ({
  stacks: 0,
  lastHitAt: -Infinity,
  wujuUntil: -1,
  /** Inside an Alpha Strike or Double Strike `strike` (no stacks; Alpha Strike gives no cooldown refund). */
  inQ: false,
  inDouble: false,
}));

/** Basic attack on-hits (including Double Strike's second hit) take 1 s off Alpha Strike. */
function alphaRefund(sim: SimApi) {
  if (sim.rank('Q') > 0) sim.setCooldownRemaining('Q', Math.max(0, sim.cooldownRemaining('Q') - Q_ATTACK_REFUND));
}

/** Double Strike: every 4th attack strikes again. */
const doubles = (w: AnalyticWindow) => (w.fresh ? Math.floor(w.autos / P_ATTACKS) : w.autos / P_ATTACKS);
const Q_TOTAL = 1 + (Q_MARKS - 1) * Q_SUBSEQUENT;

const effect: Effect = {
  id: ID,
  name: 'Master Yi',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const e = ctx.rank('E');
      return [
        { source: 'P · Double Strike', physical: doubles(w) * P_AD * ctx.sheet.total.ad * critFactor(ctx.sheet), basic: true, onHit: true },
        { source: 'E · Wuju Style', true: e > 0 ? w.attacks * uptime(w.castsBySlot.E ?? 0, w, E_DURATION) * wujuDamage(e, ctx.sheet) : 0, onHit: true },
      ];
    },
    stats: (ctx, w) => {
      const r = ctx.rank('R');
      const up = r > 0 ? uptime(w.castsBySlot.R ?? 0, w, R_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * rankValue(R_AS, r), kind: 'buff', source: 'Highlander' }] : [];
    },
    adjust: (_ctx, w) => {
      w.attacks += doubles(w);
    },
  },
  options: [
    {
      id: 'meditate',
      label: 'Meditate (W) damage reduction in eHP',
      type: 'boolean',
      default: false,
      affects: ['ehp'],
      help: '45–55% less damage taken while channelling (up to 4 s, no attacks meanwhile).',
    },
  ],
  notes: [
    'Alpha Strike assumes no other enemies nearby: all 4 marks hit the target.',
    'Meditate is not used in combos or rotations (its Double Strike stacks are ignored).',
  ],
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(st);
      if (s.wujuUntil >= sim.t)
        h.addOnHit(hit(ID, 'E', 'E · Wuju Style', 'true', wujuDamage(sim.rank('E'), sim.sheet), ['onHit']));
      if (s.inQ) return;
      if (s.inDouble || !h.basic) {
        if (s.inDouble) alphaRefund(sim);
        return;
      }
      alphaRefund(sim);
      if (sim.t - s.lastHitAt > P_STACK_DURATION) s.stacks = 0;
      s.lastHitAt = sim.t;
      if (s.stacks < P_ATTACKS - 1) {
        s.stacks++;
        return;
      }
      s.stacks = 0;
      // The second strike: 50% AD, crits separately, applies on-hit and on-attack effects.
      sim.schedule(P_DELAY, () => {
        if (!sim.target.targetable) return;
        s.inDouble = true;
        const raw = P_AD * sim.sheet.total.ad * sim.critMultiplier();
        sim.strike(hit(ID, 'P', 'P · Double Strike', 'physical', raw, ['basic']));
        s.inDouble = false;
      });
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('meditate') || rank <= 0) return undefined;
    const dr = rankValue(W_DR, rank);
    return { reduction: { all: dr }, describe: () => [`Meditate: ${fmt(dr * 100, 1)}% damage reduction`] };
  },
};

export const masterYi: ChampionKit = {
  key: 'MasterYi',
  effect,
  passive: {
    name: 'Double Strike',
    icon: kitIcon('MasterYi', 'P'),
    describe(sheet) {
      return [`Every 4th consecutive attack strikes again for ${fmt(P_AD * sheet.total.ad)} physical (50% AD, can crit, applies on-hit).`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['R', 'E', 'Q', 'AA', 'AA', 'AA', 'AA', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'AA'],
  abilities: {
    // "Yi blinks to the target and marks up to 4 enemies, dealing 20–100 (+60% AD) physical
    // damage; later marks on the same enemy deal 25%. Can crit. The first mark applies on-hit at
    // 75% effectiveness. Basic attack on-hits reduce the cooldown by 1 s." Untargetable, can't act.
    Q: {
      slot: 'Q',
      name: 'Alpha Strike',
      icon: kitIcon('MasterYi', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_LOCKOUT,
      analytic: {
        damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) * Q_TOTAL * critFactor(ctx.sheet) }),
        aoe: true,
        hits: Q_MARKS,
        // The first mark applies on-hit at 75%, the others at 18.75%.
        attacks: Q_MARKS,
        onHitScale: () => Array.from({ length: Q_MARKS }, (_, i) => Q_ON_HIT * (i === 0 ? 1 : Q_SUBSEQUENT)),
        attackSpacing: Q_MARK_INTERVAL,
        attackDelay: Q_MARK_INTERVAL,
        dash: 1,
        // Each attack takes 1 s off it.
        period: (_rank, ctx, cd) => cd / (1 + Q_ATTACK_REFUND * attacksPerSecond(ctx.sheet) * (1 + 1 / P_ATTACKS)),
      },
      cast(sim, rank) {
        sim.dash();
        const s = sim.state(st);
        for (let i = 0; i < Q_MARKS; i++)
          sim.schedule((i + 1) * Q_MARK_INTERVAL, () => {
            if (!sim.target.targetable) return;
            const mult = i === 0 ? 1 : Q_SUBSEQUENT;
            const raw = qDamage(rank, sim.sheet) * mult * sim.critMultiplier();
            s.inQ = true;
            sim.strike(hit(ID, 'Q', 'Q · Alpha Strike', 'physical', raw, ['ability', 'aoe']), {
              isAttack: false,
              onHitScale: Q_ON_HIT * mult,
            });
            s.inQ = false;
          });
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet);
        return [
          `Physical: ${fmt(d)} + 3 × ${fmt(d * Q_SUBSEQUENT)} on one target = ${fmt(d * (1 + Q_SUBSEQUENT * (Q_MARKS - 1)))} (before crits)`,
          'On-hit at 75% (later marks 18.75%); attacks reduce the cooldown by 1 s.',
        ];
      },
    },
    // "Channel up to 4 s: 45–55% damage reduction (70% the first 0.5 s), heals, 1 Double Strike
    // stack per second. Resets the attack timer."
    W: {
      slot: 'W',
      name: 'Meditate',
      icon: kitIcon('MasterYi', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        lockout: () => 4,
        restore: (rank, ctx) => [
          { type: 'heal', amount: ([120, 200, 280, 360, 440][rank - 1] + ctx.sheet.total.ap) * (1 + (100 - ctx.setting<number>('selfHealthPct')) / 100) },
        ],
      },
      cast(sim, rank) {
        sim.blockAttacks(4);
        const amp = 1 + (100 - sim.setting<number>('selfHealthPct')) / 100;
        for (let i = 1; i <= 8; i++)
          sim.schedule(i * 0.5, () => heal(sim, 'MasterYi', 'W', 'W · Meditate', (([120, 200, 280, 360, 440][rank - 1] + sim.sheet.total.ap) * amp) / 8), 'dot');
      },
      describe(rank) {
        return [`Damage reduction while channelling: ${fmt(rankValue(W_DR, rank) * 100, 1)}%`];
      },
    },
    // "For 5 s, basic attacks deal 20–40 (+35% bonus AD) bonus true damage on-hit." Cooldown starts on cast.
    E: {
      slot: 'E',
      name: 'Wuju Style',
      icon: kitIcon('MasterYi', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => E_CD,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim) {
        sim.state(st).wujuUntil = sim.t + E_DURATION;
      },
      describe(rank, sheet) {
        return [`On-hit true damage for 5 s: ${fmt(wujuDamage(rank, sheet))}`];
      },
    },
    // "For 7 s: +25/45/65% attack speed, +40/50/60% movement speed, slow immunity."
    R: {
      slot: 'R',
      name: 'Highlander',
      icon: kitIcon('MasterYi', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: () => R_CD,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim, rank) {
        sim.setBuff(
          R_BUFF,
          [{ stat: 'attackSpeed', op: 'add', value: rankValue(R_AS, rank), kind: 'buff', source: 'Highlander' }],
          R_DURATION,
        );
      },
      describe(rank) {
        return [`+${rankValue(R_AS, rank)}% attack speed for 7 s`];
      },
    },
  },
};
