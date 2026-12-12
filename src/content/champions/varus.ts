/**
 * Varus — numbers from CommunityDragon game data (reference/kits/Varus.json, 16.24),
 * mechanics from the League Wiki.
 */
import { ATTACK_SPEED_CAP, attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type Modifier, type SimApi, type StatSheet, type AbilitySlot, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Varus';
const BLIGHT = 'varus.blight';
const BLIGHT_MAX = 3;
const BLIGHT_DURATION = 6;

// Passive: Living Vengeance
const P_CHAMP_AS = 30;
const P_CHAMP_RATIO = 0.42; // AD and AP per 1% bonus attack speed
const P_MINION_RATIO = 0.14;
const P_CHAMP_AS_CAP = 3.33;

// Q
const Q_BASE = [50, 100, 150, 200, 250];
const Q_BONUS_AD = 0.8;
const Q_MAX_AMP = 0.7;
const Q_FULL_CHARGE = 1.25;
const Q_CD = [16, 15, 14, 13, 12];
const Q_TRAVEL = 0.4;

// W
const W_ON_HIT = [4, 10, 16, 22, 28];
const W_ON_HIT_AP = 0.3;
const W_ON_HIT_BONUS_AD = 0.2;
const W_PCT = [0.025, 0.03, 0.035, 0.04, 0.045];
const W_PCT_AP = 0.00014; // +1.4% max health per 100 AP, per stack
const W_CDR_PER_STACK = 0.11;
const W_EMPOWER = [0.06, 0.07, 0.08, 0.09, 0.1]; // of missing health
const W_EMPOWER_WINDOW = 5.5;
const W_CD = 40;

// E
const E_BASE = [60, 90, 120, 150, 180];
const E_BONUS_AD = 0.9;
const E_CD = [18, 16, 14, 12, 10];
const E_CAST = 0.2419;
const E_LAND = 0.5;

// R
const R_BASE = [150, 250, 350];
const R_AP = 1;
const R_CD = [100, 80, 60];
const R_CAST = 0.2419;
const R_TRAVEL = 0.3;
const R_STACK_TIMES = [0.65, 1.2, 1.75];

const chargeTime = (sim?: SimApi) => (sim ? Number(sim.opt<string>(ID, 'qCharge')) : Q_FULL_CHARGE);
/** Piercing Arrow's charge bonus: 0–70% over 1.25 s (damage, Blight detonation, its cooldown refund). */
export const chargeMult = (seconds: number) => 1 + Q_MAX_AMP * Math.min(1, Math.max(0, seconds) / Q_FULL_CHARGE);

export const qDamage = (rank: number, sheet: StatSheet, charge: number) =>
  (rankValue(Q_BASE, rank) + Q_BONUS_AD * bonus(sheet, 'ad')) * chargeMult(charge);
export const onHit = (rank: number, sheet: StatSheet) =>
  rankValue(W_ON_HIT, rank) + W_ON_HIT_AP * sheet.total.ap + W_ON_HIT_BONUS_AD * bonus(sheet, 'ad');
/** Blight per stack, as a fraction of max health (rank 0: Chain of Corruption stacks use 2.5%). */
export const blightPerStack = (wRank: number, sheet: StatSheet) =>
  (wRank > 0 ? rankValue(W_PCT, wRank) : W_PCT[0]) + W_PCT_AP * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_BONUS_AD * bonus(sheet, 'ad');
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AP * sheet.total.ap;

/** Blighted Quiver's active: the next Piercing Arrow until this time deals missing-health damage. */
const wState = simState(() => ({ empoweredUntil: -1 }));

/**
 * Varus' abilities detonate Blight: per stack, a % of max health as magic damage and 11% of
 * Q/W/E's total cooldowns refunded (both × Piercing Arrow's charge bonus).
 */
function detonate(sim: SimApi, mult = 1) {
  const stacks = sim.target.getStacks(BLIGHT);
  if (stacks <= 0) return;
  sim.target.clearStacks(BLIGHT);
  const raw = blightPerStack(sim.rank('W'), sim.sheet) * stacks * mult * sim.target.maxHp;
  sim.deal(hit(ID, 'W', 'W · Blight detonation', 'magic', raw));
  for (const s of ['Q', 'W', 'E'] as const) if (sim.rank(s) > 0) sim.refundCooldown(s, W_CDR_PER_STACK * stacks * mult);
}

const minionAs = (level: number) => (level >= 13 ? 20 : level >= 7 ? 15 : 10);

const chargeOf = (ctx: AnalyticContext) => Number(ctx.opt<string>('qCharge'));
/**
 * Blight along a combo: attacks add a stack (up to 3, 6 s); Piercing Arrow, Hail of Arrows and
 * Chain of Corruption detonate them (the arrow by its charge), and the chain adds three after.
 * Returns the stacks detonated by each slot per cast, and Blighted Quiver's empowered arrows.
 * A rotation detonates three stacks each time.
 */
/**
 * Stacks per detonation in a rotation, at `stacks` new stacks a second. Shared refunds keep
 * Piercing Arrow and Hail of Arrows in step, cast back to back: the first takes what built up
 * since the last pair, the second little more. The hail settles first when its cooldown is
 * clearly the longer (as the simulation's rotation does), else the arrow.
 */
const hailFirst = (ctx: AnalyticContext) =>
  ctx.rank('Q') > 0 && ctx.rank('E') > 0 && rankValue(E_CD, ctx.rank('E')) > 1.2 * rankValue(Q_CD, ctx.rank('Q'));
function rotationStacks(stacks: number, rQ: number, rE: number, rR: number, hailFirst: boolean) {
  const d = rQ + rE + rR;
  if (!(d > 0)) return { Q: 0, E: 0, R: 0 };
  if (!(rQ > 0 && rE > 0)) {
    const per = Math.min(BLIGHT_MAX, stacks / d);
    return { Q: per, E: per, R: per };
  }
  const gap = E_CAST + E_LAND;
  let q = Math.min(BLIGHT_MAX, hailFirst ? stacks * gap : stacks / rQ);
  let e = Math.min(BLIGHT_MAX, hailFirst ? stacks / rE : stacks * gap);
  const used = q * rQ + e * rE;
  if (used > stacks) {
    q *= stacks / used;
    e *= stacks / used;
  }
  return { Q: q, E: e, R: Math.min(BLIGHT_MAX, stacks / d) };
}

function blight(ctx: AnalyticContext, w: AnalyticWindow) {
  const charge = chargeOf(ctx);
  if (!w.castTimes) {
    // Detonations share the stacks attacks build.
    const k = rotationStacks((w.autos + BLIGHT_MAX * (w.castsBySlot.R ?? 0)) / w.duration, w.castsBySlot.Q ?? 0, w.castsBySlot.E ?? 0, w.castsBySlot.R ?? 0, hailFirst(ctx));
    return { ...k, empowered: (w.castsBySlot.W ?? 0) / Math.max(1e-9, w.castsBySlot.Q ?? 0) };
  }
  const ev: { t: number; s: string }[] = (w.autoTimes ?? []).map((t) => ({ t, s: 'AA' }));
  for (const t of w.castTimes.Q ?? []) ev.push({ t: t + charge + Q_TRAVEL, s: 'Q' });
  for (const t of w.castTimes.E ?? []) ev.push({ t: t + E_CAST + E_LAND, s: 'E' });
  for (const t of w.castTimes.R ?? []) {
    ev.push({ t: t + R_CAST + R_TRAVEL, s: 'R' });
    for (const d of R_STACK_TIMES) ev.push({ t: t + R_CAST + R_TRAVEL + d, s: 'AA' });
  }
  ev.sort((a, b) => a.t - b.t);
  let stacks = 0;
  let last = -Infinity;
  const det = { Q: 0, E: 0, R: 0 } as Record<string, number>;
  for (const e of ev) {
    if (e.t > last + BLIGHT_DURATION) stacks = 0;
    if (e.s === 'AA') {
      stacks = Math.min(BLIGHT_MAX, stacks + 1);
      last = e.t;
    } else {
      det[e.s] += stacks;
      stacks = 0;
    }
  }
  const per = (s: 'Q' | 'E' | 'R') => det[s] / Math.max(1, w.castTimes?.[s]?.length ?? 0);
  // Blighted Quiver: Piercing Arrows released within 5.5 s of it.
  const ws = w.castTimes.W ?? [];
  const qs = w.castTimes.Q ?? [];
  const empowered = qs.filter((t) => ws.some((x) => x <= t + charge && t + charge <= x + W_EMPOWER_WINDOW)).length / Math.max(1, qs.length);
  return { Q: per('Q'), E: per('E'), R: per('R'), empowered };
}
/** Cooldown rates from detonation refunds (11% of the total per stack, the arrow's by its charge). */
function refundRates(ctx: AnalyticContext) {
  const haste = (s: AbilitySlot) =>
    100 / (100 + ctx.sheet.total.abilityHaste + (s === 'R' ? ctx.sheet.total.ultimateHaste : ctx.sheet.total.basicAbilityHaste));
  const cds: Record<string, number> = {
    Q: ctx.rank('Q') > 0 ? rankValue(Q_CD, ctx.rank('Q')) * haste('Q') : Infinity,
    W: ctx.rank('W') > 0 ? W_CD * haste('W') : Infinity,
    E: ctx.rank('E') > 0 ? rankValue(E_CD, ctx.rank('E')) * haste('E') : Infinity,
    R: ctx.rank('R') > 0 ? rankValue(R_CD, ctx.rank('R')) * haste('R') : Infinity,
  };
  const mult = { Q: chargeMult(chargeOf(ctx)), E: 1, R: 1 };
  // Detonations share the stacks attacks build (most of the attack rate: arrows take time to charge).
  const stacks = 0.9 * attacksPerSecond(ctx.sheet);
  const r: Record<string, number> = { Q: 1, W: 1, E: 1, R: 1 };
  for (let i = 0; i < 5; i++) {
    const rates = (['Q', 'E', 'R'] as const).map((s) => (cds[s] < Infinity ? r[s] / cds[s] : 0));
    const per = rotationStacks(stacks, rates[0], rates[1], rates[2], hailFirst(ctx));
    const drain = (['Q', 'E', 'R'] as const).reduce((a, s, i) => a + rates[i] * W_CDR_PER_STACK * per[s] * mult[s], 0);
    for (const s of ['Q', 'W', 'E'] as const) if (cds[s] < Infinity) r[s] = 1 + cds[s] * drain;
  }
  return r;
}

const effect: Effect = {
  id: ID,
  name: 'Varus',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const r = ctx.rank('W');
      return r > 0 ? [{ source: 'W · Blighted Quiver', magic: w.autos * onHit(r, ctx.sheet), onHit: true }] : [];
    },
    cooldownRate: (ctx, slot) => (slot === 'R' || ctx.rank('W') <= 0 ? 1 : refundRates(ctx)[slot]),
  },
  options: [
    {
      id: 'qCharge',
      label: 'Piercing Arrow charge time',
      type: 'select',
      default: '1.25',
      choices: [
        { value: '0', label: 'Quick release (no bonus)' },
        { value: '0.625', label: 'Half charge (+35%)' },
        { value: '1.25', label: 'Full charge (+70%)' },
      ],
      affects: ['damage'],
      help: 'Charging for 1.25 s raises damage, Blight detonation and its cooldown refund by up to 70%. No attacks while charging.',
    },
    {
      id: 'passive',
      label: 'Living Vengeance',
      type: 'select',
      default: 'off',
      choices: [
        { value: 'off', label: 'Inactive' },
        { value: 'minion', label: 'After a kill (minion)' },
        { value: 'champion', label: 'After a champion takedown' },
      ],
      affects: ['damage'],
      help: 'Kill: +10–20% attack speed and AD/AP = 14% of bonus attack speed. Takedown: +30%, 42% of bonus attack speed and a 3.33 attack speed cap.',
    },
  ],
  notes: [
    'Piercing Arrow hits a single target (no damage falloff from other enemies).',
    'Piercing Arrow’s cooldown starts when the arrow is released.',
  ],
  modifiers(ctx) {
    const mode = ctx.opt<string>('passive');
    if (mode === 'off') return [];
    const champ = mode === 'champion';
    const ratio = champ ? P_CHAMP_RATIO : P_MINION_RATIO;
    const scaled = (s: StatSheet) => ratio * Math.max(0, s.total.attackSpeed);
    const mods: Modifier[] = [
      { stat: 'attackSpeed', op: 'add', value: champ ? P_CHAMP_AS : minionAs(ctx.level), kind: 'kit', source: 'Living Vengeance' },
      { stat: 'ad', op: 'add', stage: 3, value: scaled, kind: 'kit', source: 'Living Vengeance' },
      { stat: 'ap', op: 'add', stage: 3, value: scaled, kind: 'kit', source: 'Living Vengeance' },
    ];
    if (champ) mods.push({ stat: 'attackSpeedCap', op: 'add', value: P_CHAMP_AS_CAP - ATTACK_SPEED_CAP, kind: 'kit', source: 'Living Vengeance' });
    return mods;
  },
  hooks: {
    onAttack(sim, h) {
      const rank = sim.rank('W');
      if (rank <= 0) return;
      h.addOnHit({ source: 'W · Blighted Quiver', effectId: ID, type: 'magic', raw: onHit(rank, sim.sheet), tags: ['onHit'], slot: 'W' });
      sim.target.addStacks(BLIGHT, 1, BLIGHT_MAX, BLIGHT_DURATION);
    },
  },
};

export const varus: ChampionKit = {
  key: 'Varus',
  effect,
  passive: {
    name: 'Living Vengeance',
    icon: kitIcon('Varus', 'P'),
    describe(sheet) {
      const as = Math.max(0, sheet.total.attackSpeed);
      return [
        `Champion takedown: +30% attack speed and +${fmt(P_CHAMP_RATIO * as)} AD and AP (42% of bonus attack speed)`,
        `Kill: +${fmt(minionAs(sheet.level))}% attack speed and +${fmt(P_MINION_RATIO * as)} AD and AP`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['AA', 'AA', 'AA', 'W', 'Q', 'R', 'AA', 'AA', 'E', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'E', 'AA'],
  abilities: {
    // "Charges up to 1.25 s, then fires: 50–250 (+80% bonus AD) physical damage, increased by up to
    // 70% with charge (85–425 (+136% bonus AD))." Channel (no attacks); detonates Blight.
    Q: {
      slot: 'Q',
      name: 'Piercing Arrow',
      icon: kitIcon('Varus', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: (_rank, _sheet, sim) => chargeTime(sim),
      analytic: {
        damage: (rank, ctx, w) => {
          const b = blight(ctx, w);
          const charge = chargeOf(ctx);
          const mult = chargeMult(charge);
          const wr = ctx.rank('W');
          const qs = w.castTimes?.Q;
          const missing = qs?.length ? qs.reduce((a, t) => a + (1 - ctx.targetHpAt(t + charge)), 0) / qs.length : 1 - ctx.targetHp;
          return [
            { source: 'Q · Piercing Arrow', physical: qDamage(rank, ctx.sheet, charge) },
            { source: 'W · Blight detonation', magic: wr > 0 ? b.Q * mult * blightPerStack(wr, ctx.sheet) * ctx.target.maxHealth : 0 },
            { source: 'W · Blighted Quiver (empowered Q)', magic: wr > 0 ? Math.min(1, b.empowered) * rankValue(W_EMPOWER, wr) * mult * missing * ctx.target.maxHealth : 0 },
          ];
        },
        lockout: (_rank, ctx) => chargeOf(ctx),
        cycleExtra: (_rank, ctx) => chargeOf(ctx),
      },
      cast(sim, rank) {
        const charge = chargeTime(sim);
        // The cooldown starts on release.
        sim.setCooldownRemaining('Q', sim.cooldownRemaining('Q') + charge);
        const w = sim.state(wState);
        const empowered = w.empoweredUntil >= sim.t + charge - 1e-9;
        if (empowered) w.empoweredUntil = -1;
        sim.schedule(charge + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          const mult = chargeMult(charge);
          const missing = Math.max(0, sim.target.maxHp - sim.target.hp);
          sim.deal(hit(ID, 'Q', 'Q · Piercing Arrow', 'physical', qDamage(rank, sim.sheet, charge)));
          if (empowered)
            sim.deal(hit(ID, 'W', 'W · Blighted Quiver (empowered Q)', 'magic', rankValue(W_EMPOWER, sim.rank('W')) * mult * missing));
          detonate(sim, mult);
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(qDamage(rank, sheet, 0))} – ${fmt(qDamage(rank, sheet, Q_FULL_CHARGE))} (full charge)`,
          'Charge boosts Blight detonation and its cooldown refund by up to 70%',
        ];
      },
    },
    // "Passive: attacks deal 4–28 (+20% bonus AD)(+30% AP) bonus magic damage and apply Blight
    // (max 3, 6 s). Other abilities detonate Blight for 2.5–4.5% (+1.4% per 100 AP) max health
    // per stack and reduce basic ability cooldowns by 11% per stack. Active: the next Piercing
    // Arrow within 5.5 s deals 6–10% missing health (up to ×1.7 with charge) bonus magic damage."
    W: {
      slot: 'W',
      name: 'Blighted Quiver',
      icon: kitIcon('Varus', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        // Cast only as an arrow is about to fire: it waits for the arrow after its cooldown.
        period: (_rank, ctx, cd) => {
          const q = ctx.rank('Q');
          if (q <= 0) return cd;
          const haste = 100 / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);
          const arrow = (rankValue(Q_CD, q) * haste) / refundRates(ctx).Q + chargeOf(ctx);
          return arrow * Math.max(1, Math.ceil(cd / arrow - 0.05));
        },
      },
      // Used when Piercing Arrow is (nearly) ready, so the empowerment isn't wasted.
      canCast: (sim) => sim.rank('Q') > 0 && sim.cooldownRemaining('Q') <= 1,
      cast(sim) {
        sim.state(wState).empoweredUntil = sim.t + W_EMPOWER_WINDOW;
      },
      describe(rank, sheet) {
        const pct = blightPerStack(rank, sheet) * 100;
        return [
          `On-hit: ${fmt(onHit(rank, sheet))} magic, applies Blight`,
          `Blight: ${fmt(pct, 2)}% max health per stack (${fmt(3 * pct, 2)}% at 3)`,
          `Active: next Q deals ${fmt(rankValue(W_EMPOWER, rank) * 100)}–${fmt(rankValue(W_EMPOWER, rank) * 170, 1)}% missing health`,
        ];
      },
    },
    // "Arrows land after 0.5 s: 60–180 (+90% bonus AD) physical damage; slows and applies Grievous
    // Wounds for 4 s." Cast time 0.2419 s; detonates Blight.
    E: {
      slot: 'E',
      name: 'Hail of Arrows',
      icon: kitIcon('Varus', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx, w) => {
          const wr = ctx.rank('W');
          return [
            { source: 'E · Hail of Arrows', physical: eDamage(rank, ctx.sheet), aoe: true },
            { source: 'W · Blight detonation', magic: wr > 0 ? blight(ctx, w).E * blightPerStack(wr, ctx.sheet) * ctx.target.maxHealth : 0 },
          ];
        },
        cc: 1,
      },
      cast(sim, rank) {
        sim.schedule(E_CAST + E_LAND, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Hail of Arrows', 'physical', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          detonate(sim);
          sim.applyCC('slow', 4);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDamage(rank, sheet))}`];
      },
    },
    // "150/250/350 (+100% AP) magic damage, roots for 2 s and applies 3 Blight stacks over the
    // root (at about 0.65, 1.2 and 1.75 s)." Cast time 0.2419 s; detonates existing Blight.
    R: {
      slot: 'R',
      name: 'Chain of Corruption',
      icon: kitIcon('Varus', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx, w) => {
          const wr = ctx.rank('W');
          return [
            { source: 'R · Chain of Corruption', magic: rDamage(rank, ctx.sheet) },
            { source: 'W · Blight detonation', magic: wr > 0 ? blight(ctx, w).R * blightPerStack(wr, ctx.sheet) * ctx.target.maxHealth : 0 },
          ];
        },
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        sim.schedule(R_CAST + R_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Chain of Corruption', 'magic', rDamage(rank, sim.sheet)));
          detonate(sim);
          sim.applyCC('root', 2);
          for (const t of R_STACK_TIMES) sim.schedule(t, () => sim.target.addStacks(BLIGHT, 1, BLIGHT_MAX, BLIGHT_DURATION));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}; applies 3 Blight stacks over 1.75 s`];
      },
    },
  },
};
