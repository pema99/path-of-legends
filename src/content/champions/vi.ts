/**
 * Vi — numbers from CommunityDragon game data (reference/kits/Vi.json, 16.24), mechanics from
 * the League Wiki (V26.23).
 */
import { procs, uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Vi';

// Blast Shield
const P_SHIELD = 0.1; // of max health

// Vault Breaker
const Q_MIN = [40, 60, 80, 100, 120];
const Q_BONUS_AD = 0.6;
const Q_MAX_MULT = 2.5; // MaxDamageMult: full charge (1.25 s) deals 250%
const Q_FULL_CHARGE = 1.25;
const Q_CD = [12, 10.5, 9, 7.5, 6];
const Q_DASH = 0.3; // 250–725 units at ~1500 units/s

// Denting Blows
const W_STACKS = 'vi.dent';
const W_DURATION = 4;
const W_PCT = [4, 5, 6, 7, 8]; // % max health, + 3.5% per 100 bonus AD
const W_AD_PCT = 0.035; // ADCoefficient: % max health per bonus AD
const W_AS = [30, 35, 40, 45, 50];
const W_SHRED = 0.2;
const W_SHRED_DEBUFF = 'vi.shred';
const W_AS_BUFF = 'vi.w';

// Relentless Force
const E_BASE = [10, 35, 60, 85, 110];
const E_CHARGES = 2;
const E_RECHARGE = [12, 11, 10, 9, 8];
const E_STATIC = 1;

// Cease and Desist
const R_BASE = [150, 250, 350];
const R_CD = [140, 115, 90];
const R_CAST = 0.25;
const R_DASH = 0.5; // 800 range, dash speed increasing with travel time
const R_HIT = 0.75; // damage 0.75 s into the 1.05 s grab
const R_GRAB = 1.05;

export const qDamage = (rank: number, sheet: StatSheet, charge: number) =>
  (rankValue(Q_MIN, rank) + Q_BONUS_AD * bonus(sheet, 'ad')) * (1 + (Q_MAX_MULT - 1) * Math.min(1, charge / Q_FULL_CHARGE));
/** Denting Blows: 4–8% (+3.5% per 100 bonus AD) of the target's max health. */
export const wPct = (rank: number, sheet: StatSheet) => (rankValue(W_PCT, rank) + W_AD_PCT * bonus(sheet, 'ad')) / 100;
/** Relentless Force's damage on top of a normal attack's (the attack's 100% AD is the part that crits). */
const eExtra = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + 0.1 * sheet.total.ad + sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + 0.9 * bonus(sheet, 'ad');

/**
 * Relentless Force charges and the pending empowered attack. ENGINE-GAP: no ammo system;
 * charges are tracked here and the slot's cooldown is set to the 1 s static cooldown or the
 * time until the next charge (as Amumu Q). A fight started mid-combat (analytical DPS) has one.
 */
const eState = simState((sim) => ({ charges: sim.t > 0 ? 1 : E_CHARGES, rechargeAt: Infinity, pending: false, castAt: -1 }));

const hasteFactor = (sim: SimApi) => 100 / (100 + sim.sheet.total.abilityHaste + sim.sheet.total.basicAbilityHaste);

function updateCharges(sim: SimApi, rank: number) {
  const s = sim.state(eState);
  while (s.charges < E_CHARGES && s.rechargeAt <= sim.t + 1e-9) {
    s.charges++;
    s.rechargeAt = s.charges < E_CHARGES ? s.rechargeAt + rankValue(E_RECHARGE, rank) * hasteFactor(sim) : Infinity;
  }
  return s;
}

/** Add a Denting Blows stack; the third consumes them all. Returns the proc's damage, if any. */
const blastState = simState(() => ({ readyAt: 0 }));
/** Blast Shield cooldown: 16 s at level 1, −0.5 s per level to 12 s at 9 (wiki). */
export const blastCooldown = (level: number) => 16.5 - 0.5 * Math.min(9, level);
const P_SHIELD_REFUND = 4;

function dent(sim: SimApi) {
  const rank = sim.rank('W');
  if (rank <= 0) return undefined;
  if (sim.target.addStacks(W_STACKS, 1, 3, W_DURATION) < 3) return undefined;
  sim.target.clearStacks(W_STACKS);
  // Consuming the stacks takes 4 s off Blast Shield's cooldown.
  sim.state(blastState).readyAt -= P_SHIELD_REFUND;
  // The armor reduction applies after the triggering damage.
  sim.schedule(0, () => sim.target.setDebuff(W_SHRED_DEBUFF, W_DURATION));
  sim.setBuff(W_AS_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(W_AS, rank), kind: 'buff', source: 'Denting Blows' }], W_DURATION);
  return hit(ID, 'W', 'W · Denting Blows', 'physical', wPct(rank, sim.sheet) * sim.target.maxHp, ['onHit']);
}

const qChargeOf = (ctx: AnalyticContext) => Number(ctx.opt<string>('qCharge'));
/** Denting Blows: every third hit (attacks and Vault Breaker) within 4 s. */
function dents(ctx: AnalyticContext, w: AnalyticWindow) {
  if (ctx.rank('W') <= 0) return 0;
  if (!w.castTimes) return (w.autos + (w.castsBySlot.Q ?? 0)) / 3;
  const ts = [...(w.autoTimes ?? []), ...(w.castTimes.Q ?? []).map((t) => t + qChargeOf(ctx) + Q_DASH)].sort((a, b) => a - b);
  let n = 0;
  let stacks = 0;
  let last = -Infinity;
  for (const t of ts) {
    if (t > last + W_DURATION) stacks = 0;
    last = t;
    if (++stacks >= 3) {
      stacks = 0;
      n++;
    }
  }
  return n;
}

const effect: Effect = {
  id: ID,
  name: 'Vi',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const r = ctx.rank('W');
      return r > 0 ? [{ source: 'W · Denting Blows', physical: dents(ctx, w) * wPct(r, ctx.sheet) * ctx.target.maxHealth, onHit: true }] : [];
    },
    stats: (ctx, w) => {
      const r = ctx.rank('W');
      const up = r > 0 ? uptime(dents(ctx, w), w, W_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * rankValue(W_AS, r), kind: 'buff', source: 'Denting Blows' }] : [];
    },
    shred: (ctx, type, w) => (type === 'physical' && ctx.rank('W') > 0 ? { pct: W_SHRED * uptime(dents(ctx, w), w, W_DURATION) } : undefined),
    // Blast Shield: on ability damage, its cooldown cut by 4 s per Denting Blows proc.
    restore: (ctx, w) => {
      const cd = blastCooldown(ctx.level) / (1 + (P_SHIELD_REFUND * dents(ctx, w)) / Math.max(1e-9, w.duration));
      let n = procs(w.abilityHits, w, cd, true);
      if (w.castTimes) {
        // Along a combo: Vault Breaker and Cease and Desist hits.
        const hits = [...(w.castTimes.Q ?? []).map((t) => t + qChargeOf(ctx) + Q_DASH), ...(w.castTimes.R ?? []).map((t) => t + R_CAST + R_DASH + R_HIT)].sort((a, b) => a - b);
        let ready = 0;
        n = 0;
        for (const t of hits)
          if (t >= ready) {
            n++;
            ready = t + cd;
          }
      }
      return [{ type: 'shield', source: 'P · Blast Shield', amount: n * P_SHIELD * ctx.sheet.total.health, inEhp: ctx.opt<boolean>('blastShield') }];
    },
  },
  options: [
    {
      id: 'qCharge',
      label: 'Vault Breaker charge time',
      type: 'select',
      default: '1.25',
      choices: [
        { value: '0', label: 'Instant release (minimum damage)' },
        { value: '0.625', label: 'Half charge (0.625 s)' },
        { value: '1.25', label: 'Full charge (1.25 s, 250% damage)' },
      ],
      affects: ['damage'],
    },
    {
      id: 'blastShield',
      label: 'Blast Shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: 'Hitting an ability grants a shield of 10% max health (16–12 s cooldown, −4 s per Denting Blows proc).',
    },
  ],
  notes: ['Vault Breaker’s cooldown is counted from the start of the charge; the charge blocks attacks and abilities.'],
  hooks: {
    onDamage(sim, d) {
      if (d.effectId !== ID || !d.tags.includes('ability')) return;
      const s = sim.state(blastState);
      if (sim.t < s.readyAt) return;
      s.readyAt = sim.t + blastCooldown(sim.level);
      shield(sim, 'Vi', 'P', 'P · Blast Shield', P_SHIELD * sim.sheet.total.health, { inEhp: sim.opt<boolean>(ID, 'blastShield') });
    },
    onAttack(sim, h) {
      const s = sim.state(eState);
      if (s.pending && h.basic) {
        s.pending = false;
        h.basic.flat += eExtra(sim.rank('E'), sim.sheet);
        h.basic.source = 'E · Relentless Force';
      }
      const proc = dent(sim);
      if (proc) h.addOnHit(proc);
    },
    resistReduction(sim, type) {
      if (type === 'physical' && sim.target.hasDebuff(W_SHRED_DEBUFF)) return { pct: W_SHRED };
      return undefined;
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('blastShield')) return undefined;
    const shield = P_SHIELD * ctx.sheet.total.health;
    return { shield, describe: () => [`Blast Shield: ${fmt(shield)} shield`] };
  },
};

export const vi: ChampionKit = {
  key: 'Vi',
  effect,
  passive: {
    name: 'Blast Shield',
    icon: kitIcon('Vi', 'P'),
    describe(sheet, level) {
      return [`Hitting an ability grants a ${fmt(P_SHIELD * sheet.total.health)} shield for 3 s (cooldown ${fmt(Math.max(12, 16 - 0.5 * (level - 1)), 1)} s)`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['Q', 'AA', 'E', 'AA', 'R', 'AA', 'E', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'AA'],
  abilities: {
    // "Charge for up to 1.25 s, then dash: 40–120 (+60% bonus AD) up to 100–300 (+150% bonus AD)
    // physical damage by charge time, knocking the champion back. Applies a Denting Blows stack."
    Q: {
      slot: 'Q',
      name: 'Vault Breaker',
      icon: kitIcon('Vi', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: (_rank, _sheet, sim) => Number(sim ? sim.opt<string>(ID, 'qCharge') : Q_FULL_CHARGE) + Q_DASH,
      analytic: {
        damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet, qChargeOf(ctx)) }),
        cc: 1,
        immobilize: 1,
        dash: 1,
        lockout: (_rank, ctx) => qChargeOf(ctx) + Q_DASH,
        cycleExtra: (_rank, ctx) => qChargeOf(ctx),
      },
      cast(sim, rank) {
        const charge = Number(sim.opt<string>(ID, 'qCharge'));
        // The cooldown starts on release (as Varus Q and Xerath Q).
        sim.setCooldownRemaining('Q', sim.cooldownRemaining('Q') + charge);
        sim.schedule(charge, () => sim.dash());
        sim.schedule(charge + Q_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Vault Breaker', 'physical', qDamage(rank, sim.sheet, charge)));
          sim.applyCC('knockup', 0.75);
          const proc = dent(sim);
          if (proc) sim.deal({ ...proc, tags: ['ability'] });
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet, 0))} (instant) to ${fmt(qDamage(rank, sheet, Q_FULL_CHARGE))} (full charge)`];
      },
    },
    // "Every third attack or Vault Breaker on the same target deals 4–8% (+3.5% per 100 bonus AD)
    // of its max health as bonus physical damage, reduces its armor by 20% and grants Vi 30–50%
    // attack speed for 4 s."
    W: {
      slot: 'W',
      name: 'Denting Blows',
      icon: kitIcon('Vi', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => 0,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank, sheet, target) {
        const pct = wPct(rank, sheet);
        return [
          `Third hit: ${fmt(pct * 100, 2)}% max health (${fmt(pct * target.maxHealth)}) physical, −20% armor and +${rankValue(W_AS, rank)}% attack speed for 4 s`,
        ];
      },
    },
    // "Vi's next attack deals 10–110 (+110% AD) (+100% AP) physical damage (crits for +100% AD)
    // and resets the attack timer. 2 charges (recharge 12–8 s), 1 s static cooldown."
    E: {
      slot: 'E',
      name: 'Relentless Force',
      icon: kitIcon('Vi', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_STATIC,
      lockout: () => 0,
      analytic: {
        // The next attack's bonus (counted even with no attack after it).
        damage: (rank, ctx) => [{ source: 'E · Relentless Force', physical: eExtra(rank, ctx.sheet), basic: true }],
        hits: 0,
        resets: 1,
        charges: E_CHARGES,
        cooldown: (rank) => rankValue(E_RECHARGE, rank),
      },
      canCast: (sim, rank) => updateCharges(sim, rank).charges > 0,
      cast(sim, rank) {
        const s = updateCharges(sim, rank);
        s.charges = Math.max(0, s.charges - 1);
        if (s.rechargeAt === Infinity) s.rechargeAt = sim.t + rankValue(E_RECHARGE, rank) * hasteFactor(sim);
        if (s.charges <= 0) sim.setCooldownRemaining('E', Math.max(E_STATIC * hasteFactor(sim), s.rechargeAt - sim.t));
        const castAt = sim.t;
        s.pending = true;
        s.castAt = castAt;
        sim.resetAttack();
        // No attack within one attack period (combo without AA, analytical mode): count it anyway.
        sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
          if (!s.pending || s.castAt !== castAt) return;
          s.pending = false;
          if (!sim.target.targetable) return;
          const raw = eExtra(rank, sim.sheet) + sim.sheet.total.ad * sim.critMultiplier();
          sim.deal(hit(ID, 'E', 'E · Relentless Force', 'physical', raw, ['basic']));
        });
      },
      describe(rank, sheet) {
        return [
          `Next attack: ${fmt(rankValue(E_BASE, rank) + 1.1 * sheet.total.ad + sheet.total.ap)} physical (before crit), resets the attack timer`,
          `2 charges, ${fmt(rankValue(E_RECHARGE, rank))} s recharge`,
        ];
      },
    },
    // "Dash to the target champion, knock it up for 1.3 s and deal 150–350 (+90% bonus AD)
    // physical damage 0.75 s into the 1.05 s grab."
    R: {
      slot: 'R',
      name: 'Cease and Desist',
      icon: kitIcon('Vi', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST + R_DASH + R_GRAB,
      analytic: { damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1, dash: 1 },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => sim.dash());
        sim.schedule(R_CAST + R_DASH, () => sim.applyCC('knockup', 1.3));
        sim.schedule(R_CAST + R_DASH + R_HIT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Cease and Desist', 'physical', rDamage(rank, sim.sheet)));
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(rDamage(rank, sheet))}; 1.3 s knockup`];
      },
    },
  },
};
