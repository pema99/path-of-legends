/**
 * Varus — numbers from CommunityDragon game data (reference/kits/Varus.json, 16.24),
 * mechanics from the League Wiki.
 */
import { ATTACK_SPEED_CAP, bonus, simState, type ChampionKit, type Effect, type Modifier, type SimApi, type StatSheet } from '../../engine/types';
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

const effect: Effect = {
  id: ID,
  name: 'Varus',
  kind: 'kit',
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
