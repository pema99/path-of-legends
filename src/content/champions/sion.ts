/**
 * Sion — numbers from CommunityDragon game data (reference/kits/Sion.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Sion/*).
 */
import { uptime } from '../../engine/analytic';
import { bonus, type ChampionKit, type Effect, type EffectContext, type SimApi, type StatSheet, type AnalyticContext } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Sion';

// Decimating Smash: damage grows from the minimum to the maximum over a 2 s charge (in 0.25 s
// steps). Game data uses total AD (the wiki says bonus AD in one place).
const Q_LOW = [30, 45, 60, 75, 90];
const Q_HIGH = [90, 155, 220, 285, 350];
const Q_AD_LOW = [0.4, 0.5, 0.6, 0.7, 0.8];
const Q_AD_HIGH = [1.2, 1.5, 1.8, 2.1, 2.4];
const Q_CD = [10, 9, 8, 7, 6];
const Q_MAX_CHARGE = 2;
const Q_STEP = 0.25;
const Q_AFTER = 0.25; // locked out for 0.25 s after the release

const W_SHIELD = [60, 75, 90, 105, 120];
const W_SHIELD_HP = [0.08, 0.1, 0.12, 0.14, 0.16];
const W_SHIELD_AP = 0.4;
const W_BASE = [40, 65, 90, 115, 140];
const W_AP = 0.4;
// MaxHPDamageRatio 14 (matches the wiki); the game data's tooltip field lists 10–14% by rank.
const W_TARGET_HP = 0.14;
const W_CD = [15, 14, 13, 12, 11];
const W_RECAST = 3; // earliest detonation

const E_BASE = [65, 100, 135, 170, 205];
const E_AP = 0.55;
const E_CD = [12, 11, 10, 9, 8];
const E_CAST = 0.25;
const E_TRAVEL = 0.2;
const E_SHRED = 0.25;
const E_SHRED_DURATION = 4;
const E_SHRED_DEBUFF = 'sion.eShred';

const R_MIN = [150, 300, 450];
const R_MAX = [450, 900, 1350];
const R_BONUS_AD_MIN = 0.4;
const R_BONUS_AD_MAX = 1.2;
const R_CD = [140, 100, 60];
const R_MAX_CHARGE = 3;
const R_LEAP = 0.55; // wind-up/leap before impact (wiki: the recast leap lands after 0.55 s)
const R_STUN_MIN = 0.75;
const R_STUN_MAX = 1.75;

/** Decimating Smash damage for a charge time in seconds. */
export function qDamage(rank: number, sheet: StatSheet, charge: number) {
  const f = Math.min(Q_MAX_CHARGE, Math.floor(Math.max(0, charge) / Q_STEP + 1e-9) * Q_STEP) / Q_MAX_CHARGE;
  const lerp = (lo: number[], hi: number[]) => rankValue(lo, rank) + f * (rankValue(hi, rank) - rankValue(lo, rank));
  return lerp(Q_LOW, Q_HIGH) + lerp(Q_AD_LOW, Q_AD_HIGH) * sheet.total.ad;
}

/** Unstoppable Onslaught damage: minimum to maximum (×3) over 3 s of charge. */
export function rDamage(rank: number, sheet: StatSheet, charge: number) {
  const f = Math.min(1, Math.max(0, charge) / R_MAX_CHARGE);
  return (
    rankValue(R_MIN, rank) + f * (rankValue(R_MAX, rank) - rankValue(R_MIN, rank)) +
    (R_BONUS_AD_MIN + f * (R_BONUS_AD_MAX - R_BONUS_AD_MIN)) * bonus(sheet, 'ad')
  );
}

export const wShield = (rank: number, sheet: StatSheet) =>
  rankValue(W_SHIELD, rank) + W_SHIELD_AP * sheet.total.ap + rankValue(W_SHIELD_HP, rank) * sheet.total.health;
export const wDamage = (rank: number, sheet: StatSheet, targetMaxHp: number) =>
  rankValue(W_BASE, rank) + W_AP * sheet.total.ap + W_TARGET_HP * targetMaxHp;

/** Soul Furnace bonus health from kills: a rate × game time, or a fixed amount. */
function killHealth(ctx: EffectContext) {
  const v = ctx.opt<string>('hpMode') === 'fixed' ? ctx.opt<number>('hpFixed') : ctx.opt<number>('hpPerMinute') * ctx.gameMinute;
  return Math.max(0, v);
}

const qCharge = (sim: SimApi) => Number(sim.opt<string>(ID, 'qCharge'));
const rCharge = (sim: SimApi) => Number(sim.opt<string>(ID, 'rCharge'));

const qChargeOf = (ctx: AnalyticContext) => Number(ctx.opt<string>('qCharge'));
const rChargeOf = (ctx: AnalyticContext) => Number(ctx.opt<string>('rCharge'));

const effect: Effect = {
  id: ID,
  name: 'Sion',
  kind: 'kit',
  analytic: {
    shred: (ctx, type, w) => (type === 'physical' && ctx.rank('E') > 0 ? { pct: E_SHRED * uptime(w.castsBySlot.E ?? 0, w, E_CAST + E_TRAVEL + E_SHRED_DURATION) } : undefined),
  },
  options: [
    {
      id: 'qCharge',
      label: 'Decimating Smash charge time',
      type: 'select',
      default: '1',
      choices: [
        { value: '0', label: 'Instant release (minimum damage)' },
        { value: '1', label: '1 s (knock-up threshold)' },
        { value: '2', label: '2 s (full charge)' },
      ],
      affects: ['damage'],
    },
    {
      id: 'rCharge',
      label: 'Unstoppable Onslaught charge time',
      type: 'select',
      default: '3',
      choices: [
        { value: '0', label: 'Point blank (minimum damage)' },
        { value: '1.5', label: '1.5 s (half)' },
        { value: '3', label: '3 s or more (maximum damage)' },
      ],
      affects: ['damage'],
    },
    {
      id: 'hpMode',
      label: 'Soul Furnace bonus health from kills',
      type: 'select',
      default: 'time',
      choices: [
        { value: 'time', label: 'From game time' },
        { value: 'fixed', label: 'Fixed amount' },
      ],
      affects: ['damage', 'ehp'],
      help: '4 health per small minion or monster kill, 15 per large one or champion takedown.',
    },
    {
      id: 'hpPerMinute',
      label: 'Bonus health per minute (from game time)',
      type: 'number',
      default: 30,
      min: 0,
      max: 100,
      step: 1,
      affects: ['damage', 'ehp'],
    },
    {
      id: 'hpFixed',
      label: 'Bonus health (fixed amount)',
      type: 'number',
      default: 500,
      min: 0,
      max: 5000,
      step: 25,
      affects: ['damage', 'ehp'],
    },
    {
      id: 'wShield',
      label: 'Soul Furnace shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Soul Furnace detonates at the earliest recast, 3 s after the cast.',
    'Unstoppable Onslaught charge time counts as combat time (option sets the charge).',
  ],
  modifiers(ctx) {
    const hp = ctx.rank('W') > 0 ? killHealth(ctx) : 0;
    return hp ? [{ stat: 'health', op: 'add', value: hp, kind: 'kit', source: 'Soul Furnace' }] : [];
  },
  hooks: {
    resistReduction(sim, type) {
      if (type === 'physical' && sim.target.hasDebuff(E_SHRED_DEBUFF)) return { pct: E_SHRED };
      return undefined;
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('wShield') || rank <= 0) return undefined;
    const shield = wShield(rank, ctx.sheet);
    return { shield, describe: () => [`Soul Furnace: ${fmt(shield)} shield`] };
  },
};

export const sion: ChampionKit = {
  key: 'Sion',
  effect,
  passive: {
    name: 'Glory in Death',
    icon: kitIcon('Sion', 'P'),
    describe() {
      return ['After dying, Sion reanimates briefly with decaying health and attacks dealing 10% of the target’s max health (not modelled).'];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['R', 'E', 'W', 'Q', 'AA', 'AA'],
  defaultPriority: ['R', 'W', 'E', 'Q', 'AA'],
  abilities: {
    // "Sion charges for up to 2 s, then swings, dealing 30–90 (+40–80% AD) to 90–350 (+120–240%
    // AD) physical damage by charge time. Charged 1 s or more: knock-up 0.5–1 s and stun 1.25–2.25 s."
    Q: {
      slot: 'Q',
      name: 'Decimating Smash',
      icon: kitIcon('Sion', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: (_rank, _sheet, sim) => (sim ? qCharge(sim) : 1) + Q_AFTER,
      analytic: {
        damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet, qChargeOf(ctx)) }),
        aoe: true,
        cc: 2,
        immobilize: 1,
        lockout: (_rank, ctx) => qChargeOf(ctx) + Q_AFTER,
        cycleExtra: (_rank, ctx) => qChargeOf(ctx),
      },
      cast(sim, rank) {
        const charge = qCharge(sim);
        // The cooldown starts at the release.
        sim.setCooldownRemaining('Q', sim.cooldownRemaining('Q') + charge);
        sim.schedule(charge, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Decimating Smash', 'physical', qDamage(rank, sim.sheet, charge), ['ability', 'aoe']));
          if (charge >= 1) {
            const steps = Math.floor((Math.min(charge, Q_MAX_CHARGE) - 1) / Q_STEP + 1e-9);
            sim.applyCC('knockup', 0.5 + 0.125 * steps);
            sim.applyCC('stun', 1.25 + 0.25 * steps);
          } else sim.applyCC('slow', 0.25);
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(qDamage(rank, sheet, 0))} (instant) to ${fmt(qDamage(rank, sheet, Q_MAX_CHARGE))} (2 s charge)`,
          `At 1 s: ${fmt(qDamage(rank, sheet, 1))} with knock-up and stun`,
        ];
      },
    },
    // "Shield of 60–120 (+40% AP) (+8–16% max health) for 6 s. Recast after 3 s (automatic at the
    // end): 40–140 (+40% AP) (+14% of the target's max health) magic damage. Passive: +4 max
    // health per small kill, +15 per large kill or champion takedown."
    W: {
      slot: 'W',
      name: 'Soul Furnace',
      icon: kitIcon('Sion', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet, ctx.target.maxHealth) }),
        aoe: true,
        cycleExtra: () => W_RECAST,
        restore: (rank, ctx) => [{ type: 'shield', amount: wShield(rank, ctx.sheet), inEhp: ctx.opt<boolean>('wShield') }],
      },
      cast(sim, rank) {
        shield(sim, 'Sion', 'W', 'W · Soul Furnace', wShield(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'wShield') });
        // The cooldown starts once the shield is removed (at the detonation).
        sim.setCooldownRemaining('W', sim.cooldownRemaining('W') + W_RECAST);
        sim.schedule(W_RECAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Soul Furnace', 'magic', wDamage(rank, sim.sheet, sim.target.maxHp), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet, target) {
        return [
          `Shield: ${fmt(wShield(rank, sheet))} for up to 6 s`,
          `Detonation: ${fmt(wDamage(rank, sheet, target.maxHealth))} magic (14% of target max health)`,
        ];
      },
    },
    // "Fires a shockwave dealing 65–205 (+55% AP) magic damage to the first enemy hit, slowing it
    // and reducing its armor by 25% for 4 s."
    E: {
      slot: 'E',
      name: 'Roar of the Slayer',
      icon: kitIcon('Sion', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rankValue(E_BASE, rank) + E_AP * ctx.sheet.total.ap }), cc: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST + E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Roar of the Slayer', 'magic', rankValue(E_BASE, rank) + E_AP * sim.sheet.total.ap));
          sim.target.setDebuff(E_SHRED_DEBUFF, E_SHRED_DURATION);
          sim.applyCC('slow', 2.5);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rankValue(E_BASE, rank) + E_AP * sheet.total.ap)}; −25% armor for 4 s`];
      },
    },
    // "Sion charges for up to 8 s; on collision deals 150–450 (+40% bonus AD) to 450–1350 (+120%
    // bonus AD) physical damage by charge time (maximum at 3 s), knocking up and stunning."
    R: {
      slot: 'R',
      name: 'Unstoppable Onslaught',
      icon: kitIcon('Sion', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: (_rank, _sheet, sim) => (sim ? rCharge(sim) : R_MAX_CHARGE) + R_LEAP,
      analytic: {
        damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet, rChargeOf(ctx)) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
        dash: 1,
        lockout: (_rank, ctx) => rChargeOf(ctx) + R_LEAP,
        cycleExtra: (_rank, ctx) => rChargeOf(ctx) + R_LEAP,
      },
      cast(sim, rank) {
        const charge = rCharge(sim);
        sim.setCooldownRemaining('R', sim.cooldownRemaining('R') + charge + R_LEAP);
        sim.schedule(charge + R_LEAP, () => {
          sim.dash();
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Unstoppable Onslaught', 'physical', rDamage(rank, sim.sheet, charge), ['ability', 'aoe']));
          // Knock-up/stun 0.75–1.75 s by charge (game data MinStunDuration/MaxStunDuration).
          sim.applyCC('knockup', R_STUN_MIN + (R_STUN_MAX - R_STUN_MIN) * Math.min(1, charge / R_MAX_CHARGE));
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(rDamage(rank, sheet, 0))} (no charge) to ${fmt(rDamage(rank, sheet, R_MAX_CHARGE))} (3 s charge)`];
      },
    },
  },
};
