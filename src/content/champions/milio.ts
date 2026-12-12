/**
 * Milio — numbers from CommunityDragon game data (reference/kits/Milio.json, 16.24),
 * mechanics from the League Wiki. Only what touches Milio himself is modelled: ally effects
 * are out of scope.
 */
import { nextAttacks } from '../../engine/analytic';
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { dot, heal, hit, kitIcon, shield } from './shared';

const ID = 'kit:Milio';

// Fired Up!
const P_DURATION = 4;
const P_BURN_TICKS = 6;
const P_BURN_INTERVAL = 0.25;
const P_BURN_AP = 0.2;

// Ultra Mega Fire Kick
const Q_CD = 10;
const Q_CAST = 0.25;
const Q_TRAVEL = 0.4; // ~500 units at 1200 speed to the first enemy
const Q_FALL = 0.8; // FallTime: the ball drops on the enemy
const Q_BASE = [80, 140, 200, 260, 320];
const Q_AP = 1.2;

// Cozy Campfire
const W_CD = [29, 27, 25, 23, 21];
const W_CAST = 0.25;
const W_REENCHANT = 3; // grants Fired Up on summon and at most every 3 s
const W_DURATION = 6;
const W_HEAL = [70, 90, 110, 130, 150]; // + 15% AP, over the duration in 25 ticks (every 0.25 s)
const W_HEAL_TICKS = 25;
const wHeal = (rank: number, sheet: StatSheet) => rankValue(W_HEAL, rank) + 0.15 * sheet.total.ap;

// Warm Hugs
const E_CD = 0.5; // between casts; charges recharge separately
const E_CHARGES = 2;
const E_RECHARGE = [17, 16, 15, 14, 13];
const E_SHIELD = [45, 75, 105, 135, 165];
const E_SHIELD_AP = 0.45;

// Breath of Life
const R_CD = [160, 145, 130];

/** Fired Up! burst: 7% / 11% / 15% of AD (levels 1 / 6 / 9). */
export const burstRatio = (level: number) => (level >= 9 ? 0.15 : level >= 6 ? 0.11 : 0.07);
const burst = (sheet: StatSheet) => burstRatio(sheet.level) * sheet.total.ad;
/** Fired Up! burn: 10–50 (by level) (+20% AP) over 1.5 s. */
export const burnTotal = (sheet: StatSheet) => byLevel(10, 50, sheet.level) + P_BURN_AP * sheet.total.ap;

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
const eShield = (rank: number, sheet: StatSheet) => rankValue(E_SHIELD, rank) + E_SHIELD_AP * sheet.total.ap;

const st = simState(() => ({ enchantedUntil: -1, charges: E_CHARGES, nextChargeAt: Infinity }));

function enchant(sim: SimApi) {
  sim.state(st).enchantedUntil = sim.t + P_DURATION;
}

/** Milio's next attack or ability hit while enchanted: burst plus a burn. */
function fireUp(sim: SimApi) {
  const s = sim.state(st);
  if (s.enchantedUntil < sim.t) return;
  s.enchantedUntil = -1;
  sim.deal(hit(ID, 'P', 'P · Fired Up!', 'magic', burst(sim.sheet), ['proc']));
  dot(
    sim,
    { source: 'P · Fired Up! burn', effectId: ID, type: 'magic', raw: burnTotal(sim.sheet) / P_BURN_TICKS, slot: 'P', tags: ['proc', 'dot'] },
    P_BURN_TICKS,
    P_BURN_INTERVAL,
  );
}

/** Warm Hugs charges: recharge time shortened by basic ability haste. */
function rechargeTime(sim: SimApi, rank: number) {
  const t = sim.sheet.total;
  return (rankValue(E_RECHARGE, rank) * 100) / (100 + t.abilityHaste + t.basicAbilityHaste);
}
function updateCharges(sim: SimApi, rank: number) {
  const s = sim.state(st);
  while (s.charges < E_CHARGES && sim.t + 1e-9 >= s.nextChargeAt) {
    s.charges++;
    s.nextChargeAt = s.charges < E_CHARGES ? s.nextChargeAt + rechargeTime(sim, rank) : Infinity;
  }
}

/** Fired Up! enchantments: self-cast Warm Hugs, and the campfire (on summon and every 3 s) — spent by the next attack or kick. */
const firedUp = (ctx: AnalyticContext, w: AnalyticWindow) => {
  // A combo: each enchantment is spent by the first attack or kick landing after it.
  if (w.castTimes) {
    const enchants = [
      ...(ctx.opt<boolean>('eSelf') ? (w.castTimes.E ?? []) : []),
      ...(ctx.opt<boolean>('wInZone') ? (w.castTimes.W ?? []).flatMap((t) => [t + W_CAST, t + W_CAST + W_REENCHANT]) : []),
    ].sort((a, b) => a - b);
    const hits = [...(w.autoTimes ?? []), ...(w.castTimes.Q ?? []).map((t) => t + Q_CAST + Q_TRAVEL + Q_FALL)].sort((a, b) => a - b);
    let n = 0;
    let i = 0;
    for (const e of enchants) {
      while (i < hits.length && hits[i] < e) i++;
      if (i < hits.length) {
        n++;
        i++;
      }
    }
    return n;
  }
  const n = (ctx.opt<boolean>('eSelf') ? (w.castsBySlot.E ?? 0) : 0) + (ctx.opt<boolean>('wInZone') ? (w.castsBySlot.W ?? 0) * (W_DURATION / W_REENCHANT) : 0);
  return nextAttacks(n, w, w.autos + (w.castsBySlot.Q ?? 0));
};

const effect: Effect = {
  id: ID,
  name: 'Milio',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [
      { source: 'P · Fired Up!', magic: firedUp(ctx, w) * burst(ctx.sheet) },
      { source: 'P · Fired Up! burn', magic: firedUp(ctx, w) * burnTotal(ctx.sheet) },
    ],
  },
  options: [
    {
      id: 'eSelf',
      label: 'Warm Hugs cast on Milio himself',
      type: 'boolean',
      default: false,
      affects: ['damage', 'ehp'],
      help: 'Self-cast: Milio gets the shield and Fired Up! (usually it goes to an ally).',
    },
    {
      id: 'wInZone',
      label: 'Milio stands in his Cozy Campfire',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'The campfire enchants Milio with Fired Up! on summon and again 3 s later.',
    },
  ],
  notes: ['Ultra Mega Fire Kick lands 1.45 s after the cast (kick, ~500 units of travel, 0.8 s fall).'],
  hooks: {
    onAttack(sim, h) {
      if (h.basic) fireUp(sim);
    },
  },
  defense(ctx) {
    const rank = ctx.rank('E');
    if (!ctx.opt<boolean>('eSelf') || rank <= 0) return undefined;
    const shield = eShield(rank, ctx.sheet);
    return { shield, describe: () => [`Warm Hugs shield (self): ${fmt(shield)}`] };
  },
};

export const milio: ChampionKit = {
  key: 'Milio',
  effect,
  passive: {
    name: 'Fired Up!',
    icon: kitIcon('Milio', 'P'),
    describe(sheet) {
      return [
        `Enchanted for 4 s by his own Warm Hugs / Cozy Campfire: next attack or ability hit deals ${fmt(burst(sheet))} magic (${fmt(burstRatio(sheet.level) * 100)}% AD)`,
        `plus a ${fmt(burnTotal(sheet))} magic burn over 1.5 s.`,
      ];
    },
  },
  defaultMaxOrder: ['E', 'W', 'Q'],
  defaultCombo: ['W', 'AA', 'Q', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Kick a ball that knocks back the first enemy hit; it then falls on them, dealing 80–320
    // (+120% AP) magic damage in an area and slowing."
    Q: {
      slot: 'Q',
      name: 'Ultra Mega Fire Kick',
      icon: kitIcon('Milio', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), aoe: true, cc: 2, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (sim.target.targetable) sim.applyCC('knockup', 0.25); // knockback
        });
        sim.schedule(Q_CAST + Q_TRAVEL + Q_FALL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Ultra Mega Fire Kick', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 1.5);
          fireUp(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // "A campfire follows the nearest ally for 6 s: bonus attack range and healing. Grants
    // Fired Up! on summon and at most once every 3 s."
    W: {
      slot: 'W',
      name: 'Cozy Campfire',
      icon: kitIcon('Milio', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [
          { type: 'heal', amount: wHeal(rank, ctx.sheet), ally: true },
          ...(ctx.opt<boolean>('wInZone') ? [{ type: 'heal' as const, amount: wHeal(rank, ctx.sheet) }] : []),
        ],
      },
      cast(sim, rank) {
        // Heals allied champions near it (Milio counts) every 0.25 s.
        const inZone = sim.opt<boolean>(ID, 'wInZone');
        for (let i = 0; i < W_HEAL_TICKS; i++)
          sim.schedule(W_CAST + i * 0.25, () => {
            const amount = wHeal(rank, sim.sheet) / W_HEAL_TICKS;
            heal(sim, 'Milio', 'W', 'W · Cozy Campfire', amount, { ally: true });
            if (inZone) heal(sim, 'Milio', 'W', 'W · Cozy Campfire', amount);
          }, 'dot');
        if (!inZone) return;
        for (let t = 0; t < W_DURATION; t += W_REENCHANT) sim.schedule(W_CAST + t, () => enchant(sim));
      },
      describe(rank, sheet) {
        return [
          `Heals allies near it ${fmt(wHeal(rank, sheet))} over 6 s`,
          'Enchants Milio with Fired Up! on summon and every 3 s while he stays in it.',
        ];
      },
    },
    // "Shields an ally (or Milio) for 45–165 (+45% AP) and speeds them up. 2 charges (17–13 s)."
    E: {
      slot: 'E',
      name: 'Warm Hugs',
      icon: kitIcon('Milio', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => E_CD,
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        charges: E_CHARGES,
        period: (rank, ctx) => (rankValue(E_RECHARGE, rank) * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste),
        restore: (rank, ctx) => [{ type: 'shield', amount: eShield(rank, ctx.sheet), ally: !ctx.opt<boolean>('eSelf') }],
      },
      canCast(sim, rank) {
        updateCharges(sim, rank);
        return sim.state(st).charges > 0;
      },
      cast(sim, rank) {
        const self = sim.opt<boolean>(ID, 'eSelf');
        updateCharges(sim, rank);
        const s = sim.state(st);
        if (s.charges >= E_CHARGES) s.nextChargeAt = sim.t + rechargeTime(sim, rank);
        s.charges = Math.max(0, s.charges - 1);
        shield(sim, 'Milio', 'E', 'E · Warm Hugs', eShield(rank, sim.sheet), { ally: !self });
        if (self) enchant(sim);
        // Out of charges: the slot is unavailable until the next one is back.
        if (s.charges === 0) sim.setCooldownRemaining('E', Math.max(sim.cooldownRemaining('E'), s.nextChargeAt - sim.t));
      },
      describe(rank, sheet) {
        return [`Shield: ${fmt(eShield(rank, sheet))}; 2 charges, ${rankValue(E_RECHARGE, rank)} s recharge`];
      },
    },
    // "Heals and cleanses nearby allies." No damage.
    R: {
      slot: 'R',
      name: 'Breath of Life',
      icon: kitIcon('Milio', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => {
          const amount = [150, 250, 350][rank - 1] + 0.5 * ctx.sheet.total.ap;
          return [{ type: 'heal', amount }, { type: 'heal', amount, ally: true }];
        },
      },
      cast(sim, rank) {
        const amount = [150, 250, 350][rank - 1] + 0.5 * sim.sheet.total.ap;
        heal(sim, 'Milio', 'R', 'R · Breath of Life', amount);
        heal(sim, 'Milio', 'R', 'R · Breath of Life', amount, { ally: true });
      },
      describe(rank, sheet) {
        return [`Heals and cleanses allies: ${fmt([150, 250, 350][rank - 1] + 0.5 * sheet.total.ap)}`];
      },
    },
  },
};
