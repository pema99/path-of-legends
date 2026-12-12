/**
 * K'Sante — numbers from CommunityDragon game data (reference/kits/KSante.json, 16.24),
 * mechanics from the League Wiki.
 */
import { hitShare, nextAttacks } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:KSante';

// Dauntless Instinct
const MARK = 'ksante.mark';
const MARK_DURATION = 4;
const MARK_FLAT = 12;
const MARK_PCT_MIN = 0.01;
const MARK_PCT_MAX = 0.02;
const AO_PCT = 0.01; // All Out: 1% max health
const AO_PCT_PER_RESIST = 0.0001; // +1% per 100 bonus armor and per 100 bonus MR

// Ntofo Strikes
const Q_BASE = [70, 100, 130, 160, 190];
const Q_RESIST_RATIO = 0.4;
const Q_CD = 3.5;
const Q_CD_PER_RESIST = 0.0125;
const Q_RESIST_CAP = 120;
const Q_CAST = 0.45;
const Q_CAST_PER_RESIST = 1 / 1200;
const Q_AO_CD = 2 / 3;
const Q_STACK_DURATION = 6;
const Q3_PULL = 0.65;
const Q3_STUN = 0.8;

// Path Maker
const W_BASE = [45, 85, 125, 165, 205];
const W_MAX_HP = 0.08;
const W_MAX_HP_PER_RESIST = 0.0002; // +2% per 100 bonus armor and per 100 bonus MR
const W_CD = [14, 13, 12, 11, 10];
const W_MIN_CHARGE = 0.4;
const W_FULL_CHARGE = 1;
const W_DASH = 0.25; // up to 450 units at 1400–1800 units/s
const W_STUN_MIN = 0.5;
const W_STUN_MAX = 1.75;
const W_AO_TRUE_MIN = 0.1; // All Out: bonus true damage, 10–75% by charge time
const W_AO_TRUE_MAX = 0.75;

// Footwork
const E_CD = [10, 9.5, 9, 8.5, 8];
const E_SHIELD = [70, 112.5, 155, 197.5, 240];
const E_SHIELD_HP = 0.135;
const E_AO_CD = 0.5;

// All Out
const R_BASE = [80, 115, 150];
const R_WALL_HP = 0.05; // terrain strike: base again + 5% bonus health
const R_CD = [120, 100, 80];
const R_CAST = 0.4;
const R_PULL = 0.15; // 300 units at 2000 units/s
const R_ROOT = 0.5;
const R_DURATION = 15;
const R_AS = [40, 60, 80];
const R_BONUS_ARMOR_PEN = 0.5;
const R_RESIST_LOSS = 0.85; // base resists reduced by 85% of bonus resists
const R_HEALTH_CAP = 0.65;
const R_BUFF = 'ksante.allOut';
const R_OMNIVAMP = 20; // game data Omnivamp 0.2

const bonusResists = (s: StatSheet) => Math.max(0, bonus(s, 'armor')) + Math.max(0, bonus(s, 'mr'));
const cappedResists = (s: StatSheet) => Math.min(Q_RESIST_CAP, bonusResists(s));

/** Ntofo Strikes cooldown: 3.5 s − 0.0125 s per bonus resist (cap 120 → 2 s); ×2/3 in All Out. */
export const qCooldown = (s: StatSheet | undefined, allOut = false) =>
  (Q_CD - Q_CD_PER_RESIST * (s ? cappedResists(s) : 0)) * (allOut ? Q_AO_CD : 1);
/** Ntofo Strikes cast time: 0.45 s − 1/1200 s per bonus resist (cap 120 → 0.35 s). */
export const qCastTime = (s?: StatSheet) => Q_CAST - Q_CAST_PER_RESIST * (s ? cappedResists(s) : 0);

const qDamage = (rank: number, s: StatSheet) =>
  rankValue(Q_BASE, rank) + Q_RESIST_RATIO * (Math.max(0, bonus(s, 'armor')) + Math.max(0, bonus(s, 'mr')));
const wPct = (s: StatSheet) => W_MAX_HP + W_MAX_HP_PER_RESIST * bonusResists(s);
const wDamage = (rank: number, s: StatSheet, maxHp: number) => rankValue(W_BASE, rank) + wPct(s) * maxHp;
const markPct = (level: number) => byLevel(MARK_PCT_MIN, MARK_PCT_MAX, level);
const markDamage = (level: number, maxHp: number) => MARK_FLAT + markPct(level) * maxHp;
/** All Out bonus physical damage on attacks and abilities, as a fraction of target max health. */
export const allOutPct = (s: StatSheet) => AO_PCT + AO_PCT_PER_RESIST * bonusResists(s);
const eShield = (rank: number, s: StatSheet) => rankValue(E_SHIELD, rank) + E_SHIELD_HP * Math.max(0, bonus(s, 'health'));
const rDamage = (rank: number, s: StatSheet, wall: boolean) =>
  rankValue(R_BASE, rank) * (wall ? 2 : 1) + (wall ? R_WALL_HP * Math.max(0, bonus(s, 'health')) : 0);

/** Charge time chosen for Path Maker. */
const wCharge = (sim?: SimApi) => (sim && sim.opt<string>(ID, 'wCharge') === 'full' ? W_FULL_CHARGE : W_MIN_CHARGE);
const chargeFrac = (t: number) => (t - W_MIN_CHARGE) / (W_FULL_CHARGE - W_MIN_CHARGE);

const st = simState(() => ({ qStacks: 0, qStacksUntil: -1 }));

const allOut = (sim: SimApi) => sim.hasBuff(R_BUFF);

/** All Out's bonus physical damage for an ability hit (added to that instance). */
const aoBonus = (sim: SimApi) => (allOut(sim) ? allOutPct(sim.sheet) * sim.target.maxHp : 0);

/** An ability hit: marks the target for the passive. */
function mark(sim: SimApi) {
  sim.target.setStacks(MARK, 1, MARK_DURATION);
}

/** All Out's uptime (15 s per ultimate); before the window is known, from its cooldown. */
const aoUp = (ctx: AnalyticContext, w?: AnalyticWindow) => {
  const r = ctx.rank('R');
  if (r <= 0) return 0;
  // In a combo, the hits during it (from the landing).
  if (w) return hitShare(w, w.castTimes?.R?.map((t) => t + R_CAST + R_PULL), R_DURATION, w.castsBySlot.R ?? 0);
  return Math.min(1, (R_DURATION * (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.ultimateHaste)) / (100 * rankValue(R_CD, r)));
};
const aoHit = (ctx: AnalyticContext, w: AnalyticWindow) => aoUp(ctx, w) * allOutPct(ctx.sheet) * ctx.target.maxHealth;
const wChargeOf = (ctx: AnalyticContext) => (ctx.opt<string>('wCharge') === 'full' ? W_FULL_CHARGE : W_MIN_CHARGE);
const marks = (w: AnalyticWindow) => (w.castsBySlot.Q ?? 0) + (w.castsBySlot.W ?? 0) + (w.castsBySlot.R ?? 0);

const effect: Effect = {
  id: ID,
  name: "K'Sante",
  kind: 'kit',
  analytic: {
    // Marks from Q/W/R, spent by the next attack; during All Out, attacks deal a share of max health more.
    damage: (ctx, w) => [
      { source: 'Passive · Dauntless Instinct', physical: nextAttacks(marks(w), w) * (markDamage(ctx.level, ctx.target.maxHealth) + aoHit(ctx, w)), onHit: true },
      { source: 'R · All Out', physical: w.autos * aoHit(ctx, w), basic: true },
    ],
    stats: (ctx, w) => {
      const up = aoUp(ctx, w);
      if (!(up > 0)) return [];
      const p = ctx.target;
      const pen = p.armor > 0 ? (100 * R_BONUS_ARMOR_PEN * Math.max(0, p.bonusArmor)) / p.armor : 0;
      return [
        { stat: 'attackSpeed', op: 'add', value: up * rankValue(R_AS, ctx.rank('R')), kind: 'buff', source: 'All Out' },
        { stat: 'armorPenPct', op: 'add', value: up * pen, kind: 'buff', source: 'All Out' },
        { stat: 'omnivamp', op: 'add', value: up * R_OMNIVAMP, kind: 'buff', source: 'All Out' },
      ];
    },
  },
  options: [
    {
      id: 'wCharge',
      label: 'Path Maker charge',
      type: 'select',
      default: 'quick',
      choices: [
        { value: 'quick', label: 'Quick release (0.4 s)' },
        { value: 'full', label: 'Full charge (1 s)' },
      ],
      affects: ['damage'],
      help: 'Longer charge: longer stun, and in All Out more bonus true damage (10% → 75%).',
    },
    {
      id: 'rWall',
      label: 'All Out knocks the target through a wall',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'Through terrain the strike hits twice (+5% bonus health).',
    },
    {
      id: 'eShield',
      label: 'Footwork shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
    {
      id: 'allOutEhp',
      label: 'eHP while All Out',
      type: 'boolean',
      default: false,
      affects: ['ehp'],
      help: 'All Out: health capped at 65%, base armor and MR reduced by 85% of bonus armor and MR.',
    },
  ],
  notes: [
    'All Out’s bonus damage on abilities is added to each ability hit on the target.',
    'All Out’s bonus-armor penetration is converted into % armor penetration against the target’s armor at cast.',
  ],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      if (allOut(sim)) h.basic.flat += allOutPct(sim.sheet) * sim.target.maxHp;
      if (sim.target.getStacks(MARK) > 0) {
        sim.target.clearStacks(MARK);
        const raw = markDamage(sim.level, sim.target.maxHp) + aoBonus(sim);
        h.addOnHit(hit(ID, 'P', 'Passive · Dauntless Instinct', 'physical', raw, ['onHit']));
      }
    },
  },
  defense(ctx) {
    const lines: string[] = [];
    const out: { shield?: number; armor?: number; mr?: number; healthPoolMultiplier?: number } = {};
    const eRank = ctx.rank('E');
    if (ctx.opt<boolean>('eShield') && eRank > 0) {
      out.shield = eShield(eRank, ctx.sheet);
      lines.push(`Footwork shield: ${fmt(out.shield)}`);
    }
    if (ctx.opt<boolean>('allOutEhp') && ctx.rank('R') > 0) {
      out.armor = -R_RESIST_LOSS * Math.max(0, bonus(ctx.sheet, 'armor'));
      out.mr = -R_RESIST_LOSS * Math.max(0, bonus(ctx.sheet, 'mr'));
      out.healthPoolMultiplier = R_HEALTH_CAP - 1;
      lines.push(`All Out: ${fmt(out.armor)} armor, ${fmt(out.mr)} MR, health capped at 65%`);
    }
    if (!lines.length) return undefined;
    return { ...out, describe: () => lines };
  },
};

export const kSante: ChampionKit = {
  key: 'KSante',
  effect,
  passive: {
    name: 'Dauntless Instinct',
    icon: kitIcon('KSante', 'P'),
    describe(sheet, level) {
      return [
        `Abilities mark for 4 s; an attack consumes it for 12 + ${fmt(markPct(level) * 100, 2)}% max health physical`,
        `All Out: attacks and abilities +${fmt(allOutPct(sheet) * 100, 2)}% max health physical`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['Q', 'AA', 'Q', 'AA', 'W', 'AA', 'R', 'Q', 'AA', 'W', 'AA', 'Q', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'AA', 'E'],
  abilities: {
    // "Slams his ntofo, dealing 70–190 (+40% bonus armor) (+40% bonus MR) physical damage and
    // slowing. On hit, a stack for 6 s; at 2 stacks the next cast is a shockwave that pulls
    // enemies over 0.65 s and stuns for 0.8 s. Resets the attack timer. Cooldown 3.5–2 s and
    // cast time 0.45–0.35 s by bonus resists (cap 120); All Out: cooldown −33%."
    Q: {
      slot: 'Q',
      name: 'Ntofo Strikes',
      icon: kitIcon('KSante', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      noHaste: true, // wiki: static cooldown (3.5 → 2 s from bonus resists), not reduced by ability haste
      cooldown: (_rank, sheet, sim) => qCooldown(sheet, !!sim && allOut(sim)),
      lockout: (_rank, sheet) => qCastTime(sheet),
      analytic: {
        damage: (rank, ctx, w) => ({ physical: qDamage(rank, ctx.sheet) + aoHit(ctx, w) }),
        aoe: true,
        cc: 1,
        immobilize: 1 / 3,
        resets: 1,
        lockout: (_rank, ctx) => qCastTime(ctx.sheet),
        // Static cooldown, two thirds during All Out.
        period: (_rank, ctx) => qCooldown(ctx.sheet) * (1 - aoUp(ctx) / 3),
        comboCooldown: (_rank, ctx, _use, t, casts) =>
          qCooldown(ctx.sheet, (casts.R ?? []).some((r) => t >= r + R_CAST + R_PULL - 1e-6 && t < r + R_CAST + R_PULL + R_DURATION)),
      },
      cast(sim, rank) {
        const s = sim.state(st);
        if (sim.t > s.qStacksUntil) s.qStacks = 0;
        const empowered = s.qStacks >= 2;
        if (empowered) s.qStacks = 0;
        sim.resetAttack();
        sim.schedule(qCastTime(sim.sheet), () => {
          if (!sim.target.targetable) return;
          const raw = qDamage(rank, sim.sheet) + aoBonus(sim);
          sim.deal(hit(ID, 'Q', empowered ? 'Q · Ntofo Strikes (shockwave)' : 'Q · Ntofo Strikes', 'physical', raw, ['ability', 'aoe']));
          mark(sim);
          if (empowered) {
            sim.applyCC('knockup', Q3_PULL); // the pull is a displacement (KnockupDuration 0.65)
            sim.schedule(Q3_PULL, () => sim.applyCC('stun', Q3_STUN));
          } else {
            sim.applyCC('slow', 0.5);
            const now = sim.state(st);
            now.qStacks = Math.min(2, now.qStacks + 1);
            now.qStacksUntil = sim.t + Q_STACK_DURATION;
          }
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(qDamage(rank, sheet))}; cooldown ${fmt(qCooldown(sheet), 2)} s (${fmt(qCooldown(sheet, true), 2)} s All Out)`,
          'Every 3rd cast: pull and 0.8 s stun',
        ];
      },
    },
    // "Charges for 0.4–1 s (25% damage reduction), then dashes, dealing 45–205 (+8% target max
    // health) (+2% per 100 bonus armor and per 100 bonus MR) physical damage and stunning for
    // 0.5–1.75 s by charge time. All Out: no stun; +10–75% of the damage as true damage."
    W: {
      slot: 'W',
      name: 'Path Maker',
      icon: kitIcon('KSante', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: (_rank, _sheet, sim) => wCharge(sim) + W_DASH,
      analytic: {
        damage: (rank, ctx, w) => {
          const base = wDamage(rank, ctx.sheet, ctx.target.maxHealth);
          const frac = W_AO_TRUE_MIN + (W_AO_TRUE_MAX - W_AO_TRUE_MIN) * chargeFrac(wChargeOf(ctx));
          return [
            { source: 'W · Path Maker', physical: base + aoHit(ctx, w), aoe: true },
            { source: 'W · Path Maker (All Out)', true: aoUp(ctx, w) * frac * base, aoe: true },
          ];
        },
        cc: 1,
        immobilize: 1,
        dash: 1,
        lockout: (_rank, ctx) => wChargeOf(ctx) + W_DASH,
        cycleExtra: (_rank, ctx) => wChargeOf(ctx),
      },
      cast(sim, rank) {
        const charge = wCharge(sim);
        const ao = allOut(sim);
        sim.setCooldownRemaining('W', sim.cooldownRemaining('W') + charge); // cooldown starts on release
        sim.schedule(charge, () => sim.dash());
        sim.schedule(charge + W_DASH, () => {
          if (!sim.target.targetable) return;
          const base = wDamage(rank, sim.sheet, sim.target.maxHp);
          sim.deal(hit(ID, 'W', 'W · Path Maker', 'physical', base + aoBonus(sim), ['ability', 'aoe']));
          if (ao) {
            const frac = W_AO_TRUE_MIN + (W_AO_TRUE_MAX - W_AO_TRUE_MIN) * chargeFrac(charge);
            sim.deal(hit(ID, 'W', 'W · Path Maker (All Out)', 'true', frac * base, ['ability', 'aoe']));
          } else {
            sim.applyCC('stun', W_STUN_MIN + (W_STUN_MAX - W_STUN_MIN) * chargeFrac(charge));
          }
          mark(sim);
        });
      },
      describe(rank, sheet, target) {
        const d = wDamage(rank, sheet, target.maxHealth);
        return [
          `Physical damage: ${fmt(d)} (${fmt(rankValue(W_BASE, rank))} + ${fmt(wPct(sheet) * 100, 1)}% max health)`,
          `All Out: +${fmt(W_AO_TRUE_MIN * d)}–${fmt(W_AO_TRUE_MAX * d)} true damage by charge time`,
        ];
      },
    },
    // "Dashes and gains a 70–240 (+13.5% bonus health) shield for 2 s. All Out: cooldown −50%."
    // No damage: the dash still counts for dash effects; the shield is in eHP.
    E: {
      slot: 'E',
      name: 'Footwork',
      icon: kitIcon('KSante', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank, _sheet, sim) => rankValue(E_CD, rank) * (sim && allOut(sim) ? E_AO_CD : 1),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        dash: 1,
        restore: (rank, ctx) => [{ type: 'shield', amount: eShield(rank, ctx.sheet), inEhp: ctx.opt<boolean>('eShield') }],
        period: (_rank, ctx, cd) => cd * (1 - aoUp(ctx) * (1 - E_AO_CD)),
      },
      cast(sim, rank) {
        shield(sim, 'KSante', 'E', 'E · Footwork', eShield(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'eShield') });
        sim.dash();
      },
      describe(rank, sheet) {
        return [`Shield: ${fmt(eShield(rank, sheet))} for 2 s`];
      },
    },
    // "Roots the target for 0.5 s, then knocks it back, dealing 80/115/150 physical damage
    // (through a wall: again 80/115/150 (+5% bonus health)). K'Sante goes All Out for 15 s:
    // 40/60/80% attack speed, 50% bonus armor penetration, attacks and abilities deal +1%
    // (+1% per 100 bonus armor and per 100 bonus MR) max health; Path Maker's cooldown resets."
    R: {
      slot: 'R',
      name: 'All Out',
      icon: kitIcon('KSante', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST + R_PULL,
      analytic: {
        // Entering All Out ends Path Maker's cooldown (and Ntofo Strikes' with two stacks, as a combo's has).
        resetsCooldowns: ['W', 'Q'],
        damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet, ctx.opt<boolean>('rWall')) }),
        cc: 2,
        immobilize: 2,
        dash: 1,
      },
      cast(sim, rank) {
        const wall = sim.opt<boolean>(ID, 'rWall');
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.applyCC('root', R_ROOT);
          sim.schedule(R_PULL, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'R', 'R · All Out', 'physical', rDamage(rank, sim.sheet, wall)));
            mark(sim);
            sim.applyCC('stun', wall ? 0.5 : 0.3);
            sim.dash();
            // Enter All Out.
            const p = sim.target.profile;
            const pen = p.armor > 0 ? (100 * R_BONUS_ARMOR_PEN * Math.max(0, p.bonusArmor)) / p.armor : 0;
            sim.setBuff(
              R_BUFF,
              [
                { stat: 'attackSpeed', op: 'add', value: rankValue(R_AS, rank), kind: 'buff', source: 'All Out' },
                { stat: 'armorPenPct', op: 'add', value: pen, kind: 'buff', source: 'All Out' },
                { stat: 'omnivamp', op: 'add', value: R_OMNIVAMP, kind: 'buff', source: 'All Out' },
              ],
              R_DURATION,
            );
            const s = sim.state(st);
            if (s.qStacks >= 2 && sim.t <= s.qStacksUntil) sim.setCooldownRemaining('Q', 0);
            s.qStacks = 0;
            sim.setCooldownRemaining('W', 0);
          });
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(rDamage(rank, sheet, false))} (${fmt(rDamage(rank, sheet, true))} through a wall)`,
          `All Out 15 s: +${fmt(rankValue(R_AS, rank))}% attack speed, 50% bonus armor pen, 20% omnivamp, +${fmt(allOutPct(sheet) * 100, 2)}% max health per hit`,
        ];
      },
    },
  },
};
