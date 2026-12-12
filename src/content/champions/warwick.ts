/**
 * Warwick — numbers from CommunityDragon game data (reference/kits/Warwick.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Warwick';

const P_BONUS_AD = 0.15;
const P_AP = 0.1;

const Q_MAX_HP = [0.06, 0.07, 0.08, 0.09, 0.1];
const Q_AD = 1.2;
const Q_AP = 1;
const Q_CD = [8, 7.5, 7, 6.5, 6];
const Q_DELAY = 0.2475; // bite delay = lockout (wiki)

const W_AS = [70, 80, 90, 100, 110];
const W_CD = [80, 70, 60, 50, 40];
const W_CAST = 0.5;
const W_MARK = 'warwick.bloodHunt';
const W_MARK_DURATION = 8;
const W_AS_DURATION = 1.25;
const W_BUFF = 'warwick.bloodHuntAS';

const E_DR = [0.35, 0.4, 0.45, 0.5, 0.55];
const E_CD = [15, 14, 13, 12, 11];
const E_DURATION = 2.75;
const E_FEAR = 1;
const E_RECAST_LOCKOUT = 0.25;

const R_BASE = [175, 350, 525];
const R_BONUS_AD = 1.67;
const R_CD = [110, 90, 70];
const R_CAST = 0.1;
const R_CHANNEL = 1.5;
const R_TICKS = 6;

export const eternalHunger = (sheet: StatSheet) =>
  byLevel(6, 55, sheet.level) + P_BONUS_AD * bonus(sheet, 'ad') + P_AP * sheet.total.ap;
const qDamage = (rank: number, sheet: StatSheet, maxHp: number) =>
  rankValue(Q_MAX_HP, rank) * maxHp + Q_AD * sheet.total.ad + Q_AP * sheet.total.ap;
export const rTotal = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_BONUS_AD * bonus(sheet, 'ad');

/** Primal Howl: the cast this auto-howl belongs to, and whether it was already recast. */
const howlState = simState(() => ({ id: 0, howled: true, castAt: -1 }));

/**
 * Blood Hunt passive: bonus attack speed for 1.25 s when damaging a target below 50% health
 * (or marked by the active), doubled below 25%.
 */
function bloodHunt(sim: SimApi) {
  const rank = sim.rank('W');
  if (rank <= 0) return;
  const pct = sim.target.hp / sim.target.maxHp;
  if (pct >= 0.5 && !sim.target.hasDebuff(W_MARK)) return;
  const as = rankValue(W_AS, rank) * (pct < 0.25 ? 2 : 1);
  sim.setBuff(W_BUFF, [{ stat: 'attackSpeed', op: 'add', value: as, kind: 'buff', source: 'Blood Hunt' }], W_AS_DURATION);
}

function howl(sim: SimApi) {
  sim.state(howlState).howled = true;
  if (sim.target.targetable) sim.applyCC('fear', E_FEAR);
}

const lowHealth = (ctx: AnalyticContext) => ctx.setting<number>('selfHealthPct');

const effect: Effect = {
  id: ID,
  name: 'Warwick',
  kind: 'kit',
  analytic: {
    // On attacks, Jaws of the Beast and Infinite Duress' strikes.
    damage: (ctx, w) => [
      { source: 'Passive · Eternal Hunger', magic: (w.autos + (w.castsBySlot.Q ?? 0) + R_TICKS / 2 * (w.castsBySlot.R ?? 0)) * eternalHunger(ctx.sheet), onHit: true },
    ],
    restore: (ctx, w) => {
      const hp = lowHealth(ctx);
      if (hp > 50) return [];
      const n = w.autos + (w.castsBySlot.Q ?? 0) + (R_TICKS / 2) * (w.castsBySlot.R ?? 0);
      return [{ type: 'heal', source: 'Passive · Eternal Hunger', amount: (hp <= 25 ? 2.5 : 1) * n * eternalHunger(ctx.sheet) * ctx.mult('magic') }];
    },
    // Blood Hunt: below 50% health (or marked by its active), twice as much below 25%.
    stats: (ctx, w) => {
      const r = ctx.rank('W');
      if (r <= 0) return [];
      const marked = uptime(w.castsBySlot.W ?? 0, w, W_MARK_DURATION);
      const up = Math.max(ctx.targetBelow(0.5), marked) + ctx.targetBelow(0.25);
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * rankValue(W_AS, r), kind: 'buff', source: 'Blood Hunt' }] : [];
    },
  },
  options: [
    {
      id: 'eDR',
      label: 'Primal Howl (E) damage reduction in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: '35–55% damage reduction for up to 2.75 s.',
    },
  ],
  notes: [
    'Infinite Duress assumes Warwick starts next to the target (no leap travel time).',
    'Blood Hunt attack speed is refreshed by damage, not by starting an attack.',
  ],
  hooks: {
    onAttack(sim, h) {
      h.addOnHit(hit(ID, 'P', 'Passive · Eternal Hunger', 'magic', eternalHunger(sim.sheet), ['onHit']));
    },
    onDamage(sim, dealt) {
      if (dealt.final > 0) bloodHunt(sim);
      if (dealt.effectId !== ID) return;
      const hp = sim.setting<number>('selfHealthPct');
      if (dealt.source === 'Passive · Eternal Hunger' && hp <= 50)
        heal(sim, 'Warwick', 'P', 'Passive · Eternal Hunger', (hp <= 25 ? 2.5 : 1) * dealt.final);
      if (dealt.source === 'Q · Jaws of the Beast')
        heal(sim, 'Warwick', 'Q', 'Q · Jaws of the Beast', [0.25, 0.375, 0.5, 0.625, 0.75][sim.rank('Q') - 1] * dealt.final);
    },
  },
  defense(ctx) {
    const rank = ctx.rank('E');
    if (!ctx.opt<boolean>('eDR') || rank <= 0) return undefined;
    const dr = rankValue(E_DR, rank);
    return { reduction: { all: dr }, describe: () => [`Primal Howl: ${fmt(dr * 100)}% damage reduction`] };
  },
};

export const warwick: ChampionKit = {
  key: 'Warwick',
  effect,
  passive: {
    name: 'Eternal Hunger',
    icon: kitIcon('Warwick', 'P'),
    describe(sheet) {
      return [`Attacks deal +${fmt(eternalHunger(sheet))} magic damage on-hit (6–55 by level + 15% bonus AD + 10% AP)`];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['W', 'Q', 'AA', 'E', 'AA', 'E', 'R', 'AA', 'AA'],
  defaultPriority: ['W', 'R', 'Q', 'AA', 'E'],
  abilities: {
    // "Warwick lunges and bites the target for 6–10% of its max health (+120% AD) (+100% AP)
    // magic damage, applying on-hit effects." Cooldown 8–6 s.
    Q: {
      slot: 'Q',
      name: 'Jaws of the Beast',
      icon: kitIcon('Warwick', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_DELAY,
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet, ctx.target.maxHealth) }),
        attacks: 1,
        dash: 1,
        restore: (rank, ctx) => [{ type: 'heal', amount: [0.25, 0.375, 0.5, 0.625, 0.75][rank - 1] * qDamage(rank, ctx.sheet, ctx.target.maxHealth) * ctx.mult('magic') }],
      },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(Q_DELAY, () => {
          if (!sim.target.targetable) return;
          sim.strike(hit(ID, 'Q', 'Q · Jaws of the Beast', 'magic', qDamage(rank, sim.sheet, sim.target.maxHp)), {
            isAttack: false,
          });
        });
      },
      describe(rank, sheet, target) {
        return [
          `Magic damage: ${fmt(qDamage(rank, sheet, target.maxHealth))} (${fmt(rankValue(Q_MAX_HP, rank) * 100)}% max health + 120% AD + 100% AP), applies on-hit`,
        ];
      },
    },
    // "Passive: 70–110% bonus attack speed against targets below 50% health, doubled below 25%.
    // Active: marks the nearest enemy champion for 8 s, granting the bonuses regardless of health."
    // (The Data Dragon tooltip says "triple"; the wiki and its 140–220% figures say doubled.)
    W: {
      slot: 'W',
      name: 'Blood Hunt',
      icon: kitIcon('Warwick', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim) {
        sim.schedule(W_CAST, () => {
          sim.target.setDebuff(W_MARK, W_MARK_DURATION);
          bloodHunt(sim);
        });
      },
      describe(rank) {
        return [
          `Bonus attack speed: ${fmt(rankValue(W_AS, rank))}% below 50% health, ${fmt(2 * rankValue(W_AS, rank))}% below 25%`,
          'Active: the bonuses apply for 8 s regardless of health',
        ];
      },
    },
    // "Warwick gains 35–55% damage reduction for up to 2.75 s. Recast (after 1 s, or automatically
    // at the end): howls, fearing nearby enemies for 1 s. The recast resets the attack timer."
    E: {
      slot: 'E',
      name: 'Primal Howl',
      icon: kitIcon('Warwick', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0, cc: 1, immobilize: 1, resets: 1 },
      cast(sim) {
        const st = sim.state(howlState);
        const id = ++st.id;
        st.howled = false;
        st.castAt = sim.t;
        // Post-effect cooldown: it starts when the howl ends the effect.
        sim.setCooldownRemaining('E', sim.cooldownRemaining('E') + E_DURATION);
        sim.schedule(E_DURATION, () => {
          if (st.id === id && !st.howled) howl(sim);
        });
      },
      recast: {
        window: E_DURATION,
        lockout: () => E_RECAST_LOCKOUT,
        cast(sim) {
          const st = sim.state(howlState);
          if (st.howled) return;
          // Recast early: the post-effect cooldown starts now.
          sim.setCooldownRemaining('E', sim.cooldownRemaining('E') - Math.max(0, st.castAt + E_DURATION - sim.t));
          howl(sim);
          sim.resetAttack();
        },
      },
      describe(rank) {
        return [`Damage reduction: ${fmt(rankValue(E_DR, rank) * 100)}% for up to 2.75 s; recast fears for 1 s and resets the attack timer`];
      },
    },
    // "Warwick leaps, suppressing the first champion hit for 1.5 s and dealing 175/350/525
    // (+167% bonus AD) magic damage over the duration, applying on-hit effects 3 times."
    // Wiki: 6 ticks every 0.25 s; ticks 1/3/5 deal 2/9 of the total and apply on-hit, 2/4/6 deal 1/9.
    R: {
      slot: 'R',
      name: 'Infinite Duress',
      icon: kitIcon('Warwick', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST + R_CHANNEL,
      analytic: {
        damage: (rank, ctx) => ({ magic: rTotal(rank, ctx.sheet) }),
        hits: R_TICKS,
        attacks: R_TICKS / 2,
        cc: 1,
        immobilize: 1,
        dash: 1,
      },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          sim.dash();
          if (!sim.target.targetable) return;
          sim.applyCC('suppress', R_CHANNEL);
          for (let i = 1; i <= R_TICKS; i++)
            sim.schedule(i * (R_CHANNEL / R_TICKS), () => {
              if (!sim.target.targetable) return;
              const total = rTotal(rank, sim.sheet);
              const inst = hit(ID, 'R', 'R · Infinite Duress', 'magic', i % 2 === 1 ? (2 / 9) * total : total / 9);
              if (i % 2 === 1) sim.strike(inst, { isAttack: false });
              else sim.deal(inst);
            });
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rTotal(rank, sheet))} over 1.5 s (applies on-hit 3 times)`];
      },
    },
  },
};
