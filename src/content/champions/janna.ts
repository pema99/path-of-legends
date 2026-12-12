/**
 * Janna — numbers from CommunityDragon game data (reference/kits/Janna.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon, shield } from './shared';

const ID = 'kit:Janna';

const TAILWIND_RATIO = 0.3;

const Q_MIN = [55, 90, 125, 160, 195];
const Q_PER_SECOND = [10, 15, 20, 25, 30];
const Q_CD = 14;
const Q_MAX_CHARGE = 3;
const Q_TRAVEL = 0.5;

const W_BASE = [55, 85, 115, 145, 175];
const W_MS = [6, 7, 8, 9, 10];
const W_CD = [8, 7.5, 7, 6.5, 6];
const W_CAST = 0.245;
const W_TRAVEL = 0.25; // ~400 units at 1600

const E_SHIELD = [80, 120, 160, 200, 240];
const E_AD = [10, 15, 20, 25, 30];
const E_CD = [16, 15, 14, 13, 12];
const E_DURATION = 4;
const E_CC_REFUND = 0.2;
const E_BUFF = 'janna.eye';

const R_CD = [130, 115, 100];

/** Bonus move speed: total (flat × (1 + %)) minus base. */
export const bonusMoveSpeed = (s: StatSheet) => s.total.moveSpeed * (1 + s.total.moveSpeedPct / 100) - s.base.moveSpeed;
/** Tailwind: 30% of bonus move speed as magic damage on attacks and Zephyr. */
export const tailwind = (s: StatSheet) => TAILWIND_RATIO * Math.max(0, bonusMoveSpeed(s));

/** Howling Gale: 55–195 (+50% AP), +10–30 (+10% AP) per second charged (up to 3 s). */
export const qDamage = (rank: number, s: StatSheet, charge: number) =>
  rankValue(Q_MIN, rank) + 0.5 * s.total.ap + Math.min(Q_MAX_CHARGE, Math.max(0, charge)) * (rankValue(Q_PER_SECOND, rank) + 0.1 * s.total.ap);
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + 0.5 * s.total.ap + tailwind(s);
const eShield = (rank: number, s: StatSheet) => (rankValue(E_SHIELD, rank) + 0.55 * s.total.ap);
const eAD = (rank: number, s: StatSheet) => rankValue(E_AD, rank) + 0.1 * s.total.ap;

const qCharge = (sim: SimApi) => Math.min(Q_MAX_CHARGE, Math.max(0, sim.opt<number>(ID, 'qCharge')));

const chargeOf = (ctx: AnalyticContext) => Math.min(Q_MAX_CHARGE, Math.max(0, ctx.opt<number>('qCharge')));
const haste = (ctx: AnalyticContext, base: number) => (base * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);

const effect: Effect = {
  id: ID,
  name: 'Janna',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'P · Tailwind', magic: w.autos * tailwind(ctx.sheet), onHit: true }],
    stats: (ctx, w) => {
      const r = ctx.rank('E');
      const up = r > 0 && ctx.opt<boolean>('eSelf') ? uptime(w.castsBySlot.E ?? 0, w, E_DURATION) : 0;
      return up > 0 ? [{ stat: 'ad', op: 'add', value: up * eAD(r, ctx.sheet), kind: 'buff', source: 'Eye of the Storm' }] : [];
    },
  },
  options: [
    {
      id: 'qCharge',
      label: 'Howling Gale charge time (s)',
      type: 'number',
      default: 0,
      min: 0,
      max: Q_MAX_CHARGE,
      step: 0.25,
      affects: ['damage'],
      help: 'Each second charged adds damage. Janna can’t attack while charging.',
    },
    {
      id: 'eSelf',
      label: 'Eye of the Storm cast on Janna herself',
      type: 'boolean',
      default: true,
      affects: ['damage', 'ehp'],
      help: 'Shield in eHP and bonus AD on her own attacks. Off: it goes to an ally.',
    },
  ],
  notes: ['Eye of the Storm’s bonus AD lasts its full 4 s (in game, while the shield holds).'],
  // Zephyr passive: 6–10% (+2% per 100 AP) move speed.
  modifiers(ctx) {
    const rank = ctx.rank('W');
    if (rank <= 0) return [];
    return [
      {
        stat: 'moveSpeedPct',
        op: 'add',
        stage: 3,
        kind: 'kit',
        source: 'Zephyr',
        value: (s: StatSheet) => rankValue(W_MS, rank) + 0.02 * s.total.ap,
      },
    ];
  },
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      const dmg = tailwind(sim.sheet);
      if (dmg > 0) h.addOnHit(hit(ID, 'P', 'P · Tailwind', 'magic', dmg, ['onHit']));
    },
  },
  defense(ctx) {
    const rank = ctx.rank('E');
    if (!ctx.opt<boolean>('eSelf') || rank <= 0) return undefined;
    const shield = eShield(rank, ctx.sheet);
    return { shield, describe: () => [`Eye of the Storm: ${fmt(shield)} shield`] };
  },
};

export const janna: ChampionKit = {
  key: 'Janna',
  effect,
  passive: {
    name: 'Tailwind',
    icon: kitIcon('Janna', 'P'),
    describe(sheet) {
      return [`Attacks and Zephyr: +${fmt(tailwind(sheet))} magic damage (30% of ${fmt(bonusMoveSpeed(sheet))} bonus move speed)`];
    },
  },
  defaultMaxOrder: ['E', 'W', 'Q'],
  defaultCombo: ['E', 'W', 'AA', 'Q', 'AA', 'AA'],
  defaultPriority: ['E', 'W', 'Q', 'AA', 'R'],
  abilities: {
    // "Janna charges a whirlwind for up to 3 s, then releases it: 55–195 (+50% AP) magic damage,
    // +10–30 (+10% AP) per second charged, and a 0.5–1.25 s knockup." Slowing or knocking up a
    // champion refunds 20% of Eye of the Storm's cooldown.
    Q: {
      slot: 'Q',
      name: 'Howling Gale',
      icon: kitIcon('Janna', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: (_rank, _sheet, sim) => (sim ? qCharge(sim) : 0),
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet, chargeOf(ctx)) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
        lockout: (_rank, ctx) => chargeOf(ctx),
        cycleExtra: (_rank, ctx) => chargeOf(ctx),
      },
      cast(sim, rank) {
        const charge = qCharge(sim);
        // The cooldown starts on release.
        sim.setCooldownRemaining('Q', sim.cooldownRemaining('Q') + charge);
        sim.schedule(charge + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Howling Gale', 'magic', qDamage(rank, sim.sheet, charge), ['ability', 'aoe']));
          sim.applyCC('knockup', 0.5 + 0.25 * charge);
          sim.refundCooldown('E', E_CC_REFUND);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet, 0))}–${fmt(qDamage(rank, sheet, Q_MAX_CHARGE))} (by charge time)`];
      },
    },
    // "Passive: 6–10% (+2% per 100 AP) move speed. Active: 55–175 (+50% AP) (+30% bonus move
    // speed) magic damage and a slow for 2 s."
    W: {
      slot: 'W',
      name: 'Zephyr',
      icon: kitIcon('Janna', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }), cc: 1 },
      cast(sim, rank) {
        sim.schedule(W_CAST + W_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Zephyr', 'magic', wDamage(rank, sim.sheet)));
          sim.applyCC('slow', 2);
          sim.refundCooldown('E', E_CC_REFUND);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))} (incl. Tailwind)`];
      },
    },
    // "Shields an ally champion, turret or Janna for 80–240 (+55% AP) for 4 s; the target gains
    // 10–30 (+10% AP) attack damage while the shield holds."
    E: {
      slot: 'E',
      name: 'Eye of the Storm',
      icon: kitIcon('Janna', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [{ type: 'shield', amount: eShield(rank, ctx.sheet), ally: !ctx.opt<boolean>('eSelf') }],
        // Howling Gale and Zephyr hits refund 20% of its cooldown each.
        period: (_rank, ctx, cd) => {
          const q = ctx.rank('Q') > 0 ? 1 / (haste(ctx, Q_CD) + chargeOf(ctx)) : 0;
          const w = ctx.rank('W') > 0 ? 1 / haste(ctx, rankValue(W_CD, ctx.rank('W'))) : 0;
          return cd / (1 + E_CC_REFUND * cd * (q + w));
        },
      },
      cast(sim, rank) {
        const self = sim.opt<boolean>(ID, 'eSelf');
        shield(sim, 'Janna', 'E', 'E · Eye of the Storm', eShield(rank, sim.sheet), { ally: !self });
        if (!self) return;
        sim.setBuff(E_BUFF, [{ stat: 'ad', op: 'add', value: eAD(rank, sim.sheet), kind: 'buff', source: 'Eye of the Storm' }], E_DURATION);
      },
      describe(rank, sheet) {
        return [`Shield: ${fmt(eShield(rank, sheet))} for 4 s; +${fmt(eAD(rank, sheet))} AD`];
      },
    },
    // "Janna knocks nearby enemies back, then channels a heal for up to 3 s." No damage.
    R: {
      slot: 'R',
      name: 'Monsoon',
      icon: kitIcon('Janna', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        lockout: () => 3,
        restore: (rank, ctx) => {
          const total = 3 * ([100, 150, 200][rank - 1] + 0.5 * ctx.sheet.total.ap);
          return [{ type: 'heal', amount: total }, { type: 'heal', amount: total, ally: true }];
        },
      },
      cast(sim, rank) {
        sim.blockAttacks(3);
        const perTick = () => ([100, 150, 200][rank - 1] + 0.5 * sim.sheet.total.ap) / 2;
        for (let i = 1; i <= 6; i++)
          sim.schedule(i * 0.5, () => {
            heal(sim, 'Janna', 'R', 'R · Monsoon', perTick());
            heal(sim, 'Janna', 'R', 'R · Monsoon', perTick(), { ally: true });
          }, 'dot');
      },
      describe(rank, sheet) {
        return [`Knocks nearby enemies back; heals ${fmt([100, 150, 200][rank - 1] + 0.5 * sheet.total.ap)} per second for 3 s`];
      },
    },
  },
};
