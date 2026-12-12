/**
 * Zeri — values from CommunityDragon zeri.bin.json (reference/kits/Zeri.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Zeri/*).
 *
 * Burst Fire (Q) is Zeri's real "attack": its cooldown is 1 / attack speed and it applies
 * on-hits. Her basic attack (Living Battery) is a weak magic zap, or a strong one at full charge;
 * the kit weaves the charged zap in automatically whenever the Sparkpack is full.
 */
import { critFactor, uptime } from '../../engine/analytic';
import {
  ATTACK_SPEED_CAP,
  attacksPerSecond,
  simState,
  totalCritDamage,
  type ChampionKit,
  type Effect,
  type SimApi,
  type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, byLevelGrowth, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Zeri';

// Living Battery
const MAX_CHARGE = 100;
const CHARGE_PER_Q = 10;
const ZAP_AP = 0.03;
const EXECUTE_AP = 0.2;
const CHARGED_AP = 1.1;

// Burst Fire
const Q_BASE = [22, 26, 30, 34, 38];
const Q_AD = [1.02, 1.04, 1.06, 1.08, 1.1];
const AS_CAP = 1.5;
const EXCESS_AS_TO_AD = 0.6;
/** Zeri's attack windup at base attack speed (0.237 s cast time at 0.658 AS); 80% while Overcharged. */
const Q_WINDUP = 0.156;

// Ultrashock Laser
const W_BASE = [30, 70, 110, 150, 190];
const W_CD = [12, 11, 10, 9, 8];
const W_AP = 0.5;
const W_CRIT_EFFECTIVENESS = 0.5;
const W_LASER_DELAY = 0.85;
const W_TRAVEL = 0.3;

// Spark Surge
const E_CD = [24, 22.5, 21, 19.5, 18];
const E_BONUS = [22, 24, 26, 28, 30];
const E_AP = 0.2;
const E_DURATION = 5;
const E_DASH = 0.3;
const E_CDR = 0.5;
const E_CDR_CRIT = 1.5;

// Lightning Crash
const R_BASE = [150, 250, 350];
const R_CD = [80, 75, 70];
const R_AP = 1.1;
const R_BONUS_AD = 0.6;
const R_AS = 30;
const R_DURATION = 5;
const R_EXTEND = 2.5;
const R_AS_CAP_BONUS = 0.625 * 0.3; // cap 1.5 + AS ratio × 30% = 1.6875
const OVERCHARGED = 'zeri.overcharged';

const st = simState(() => ({
  charge: MAX_CHARGE, // full charge on entering a fight (walking fills it)
  eUntil: -1,
  rStart: -1,
  rUntil: -1,
  inQ: false,
}));

const bonusAd = (s: StatSheet) => s.total.ad - s.base.ad;

/** Uncharged zap: 10–25 by level (statistic growth, wiki) + 3% AP. */
export const zapDamage = (s: StatSheet) => byLevelGrowth(10, 25, s.level) + ZAP_AP * s.total.ap;
const executeThreshold = (s: StatSheet) => byLevel(70, 160, s.level) + EXECUTE_AP * s.total.ap;
/** Charged zap: 75–160 (+110% AP) + 1–11% (by level) of the target's max health. */
export const chargedDamage = (s: StatSheet, maxHp: number) =>
  byLevel(75, 160, s.level) + CHARGED_AP * s.total.ap + (byLevel(1, 11, s.level) / 100) * maxHp;

/** Bonus attack speed (%) at which Zeri reaches the 1.5 cap. */
const bonusAsAtCap = (s: StatSheet) => ((AS_CAP - s.baseAttackSpeed) / s.attackSpeedRatio) * 100;
/** 60% of bonus attack speed past the cap becomes bonus AD (Overcharged's attack speed excluded). */
export const excessAsAd = (s: StatSheet) =>
  EXCESS_AS_TO_AD * Math.max(0, s.total.attackSpeed - (s.flatByKind.kit?.attackSpeed ?? 0) - bonusAsAtCap(s));

const qRaw = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + rankValue(Q_AD, rank) * s.total.ad;
const wRaw = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + s.total.ad + W_AP * s.total.ap;
const eBonus = (rank: number, s: StatSheet) => rankValue(E_BONUS, rank) + E_AP * s.total.ap;
const rRaw = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_BONUS_AD * bonusAd(s) + R_AP * s.total.ap;
const wCastTime = (s?: StatSheet) => {
  const bonusAs = s ? s.total.attackSpeed : 0;
  return Math.max(0.3, 0.55 - 0.09 * (bonusAs / 100));
};

const overcharged = (sim: SimApi) => sim.hasBuff(OVERCHARGED);

/** Enter Overcharged, or extend it on a champion hit (2.5 s, never past 5 s remaining). */
function overcharge(sim: SimApi, start: boolean) {
  const s = sim.state(st);
  if (start) {
    s.rStart = sim.t;
    s.rUntil = sim.t + R_DURATION;
  } else {
    if (!overcharged(sim)) return;
    s.rUntil = Math.min(sim.t + R_DURATION, s.rUntil + R_EXTEND);
  }
  s.rUntil = Math.min(s.rUntil, s.rStart + sim.opt<number>(ID, 'overchargeMax'));
  const left = s.rUntil - sim.t;
  if (left <= 0) return;
  sim.setBuff(
    OVERCHARGED,
    [
      { stat: 'attackSpeed', op: 'add', value: R_AS, kind: 'kit', source: 'Overcharged' },
      { stat: 'attackSpeedCap', op: 'add', value: R_AS_CAP_BONUS, kind: 'kit', source: 'Overcharged' },
    ],
    left,
  );
}

/** Spark Surge's current cooldown shrinks on Burst Fire / charged hits (more on a crit). */
function eRefund(sim: SimApi, crit: boolean) {
  const left = sim.cooldownRemaining('E');
  if (left <= 0) return;
  const chance = crit ? Math.min(1, sim.sheet.total.critChance / 100) : 0;
  const cut = E_CDR + chance * (E_CDR_CRIT - E_CDR);
  sim.setCooldownRemaining('E', Math.max(0, left - cut));
}

function chargedZap(sim: SimApi) {
  if (!sim.target.targetable) return;
  sim.deal(hit(ID, 'P', 'P · Living Battery (charged)', 'magic', chargedDamage(sim.sheet, sim.target.maxHp)));
  eRefund(sim, false);
  overcharge(sim, false);
}

const chargePerQOf = (ctx: AnalyticContext) => Math.max(1, ctx.opt<number>('chargePerQ'));
/** Charged zaps: full charge to start, then one every 100 / charge-per-Burst-Fire casts. */
function chargedZaps(ctx: AnalyticContext, w: AnalyticWindow) {
  const per = Math.ceil(MAX_CHARGE / chargePerQOf(ctx));
  const q = w.castsBySlot.Q ?? 0;
  return w.fresh ? (q > 0 ? 1 + Math.floor((q - 1) / per) : 0) : q / per;
}
/** Burst Fires during Lightning Rounds (5.3 s after each Spark Surge). */
function roundsShare(w: AnalyticWindow) {
  const qs = w.castTimes?.Q;
  if (!qs) return Math.min(1, ((w.castsBySlot.E ?? 0) * (E_DASH + E_DURATION)) / Math.max(1e-9, w.duration));
  const es = w.castTimes?.E ?? [];
  return qs.length ? qs.filter((t) => es.some((e) => t >= e && t <= e + E_DASH + E_DURATION)).length / qs.length : 0;
}

const effect: Effect = {
  id: ID,
  name: 'Zeri',
  kind: 'kit',
  analytic: {
    // Attacks only zap.
    autoAttack: (ctx) => ({ magic: zapDamage(ctx.sheet) }),
    damage: (ctx, w) => [{ source: 'P · Living Battery (charged)', magic: chargedZaps(ctx, w) * chargedDamage(ctx.sheet, ctx.target.maxHealth) }],
    // Overcharged: attack speed for 5 s, extended by hits up to the option's cap.
    stats: (ctx, w) => {
      const up = ctx.rank('R') > 0 ? uptime(w.castsBySlot.R ?? 0, w, Math.min(ctx.opt<number>('overchargeMax'), R_DURATION + R_EXTEND * 2)) : 0;
      return up > 0
        ? [
            { stat: 'attackSpeed', op: 'add', value: up * R_AS, kind: 'kit', source: 'Overcharged' },
            { stat: 'attackSpeedCap', op: 'add', value: up * R_AS_CAP_BONUS, kind: 'kit', source: 'Overcharged' },
          ]
        : [];
    },
    // Burst Fire takes 0.5 s off Spark Surge (1.5 s on a crit).
    cooldownRate: (ctx, slot) => {
      if (slot !== 'E') return 1;
      const c = Math.min(1, ctx.sheet.total.critChance / 100);
      return 1 + (E_CDR + c * (E_CDR_CRIT - E_CDR)) * attacksPerSecond(ctx.sheet);
    },
  },
  options: [
    {
      id: 'chargePerQ',
      label: 'Living Battery charge per Burst Fire (10 + kiting)',
      type: 'number',
      default: 15,
      min: CHARGE_PER_Q,
      max: 50,
      step: 5,
      affects: ['damage'],
      help: 'Each Burst Fire gives 10 charge; moving gives 1 per 40 units. At 100 the next attack is a charged zap.',
    },
    {
      id: 'wLaser',
      label: 'Ultrashock Laser fired through terrain (laser, can crit)',
      type: 'boolean',
      default: false,
      affects: ['damage'],
    },
    {
      id: 'overchargeMax',
      label: 'Overcharged lasts at most (s)',
      type: 'number',
      default: 10,
      min: 5,
      max: 60,
      step: 1,
      affects: ['damage'],
      help: 'Hits extend Overcharged (2.5 s each, up to 5 s left), so in game it lasts as long as the fight.',
    },
  ],
  notes: [
    'Charged zaps are woven in between Burst Fires as soon as charge is full, at no time cost.',
    'Lightning Crash chain lightning only hits other enemies (single target: no damage).',
    'Excess attack speed converts to AD with the 1.5 cap; Overcharged attack speed never converts.',
  ],
  modifiers: () => [
    // Zeri's attack speed is capped at 1.5 (only Overcharged raises it).
    { stat: 'attackSpeedCap', op: 'add', value: AS_CAP - ATTACK_SPEED_CAP, kind: 'kit', source: 'Burst Fire cap' },
    { stat: 'ad', op: 'add', value: excessAsAd, stage: 2.2, kind: 'kit', source: 'Burst Fire: excess attack speed' },
  ],
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(st);
      if (h.basic) {
        // Living Battery: Zeri's own basic attack is a magic zap (spell damage, can't crit) in
        // place of the physical attack. ENGINE-GAP: item/rune on-hits still apply to it (in game
        // the zap applies none).
        h.basic.multiplier = 0;
        h.basic.flat = 0;
        if (s.charge >= MAX_CHARGE) {
          s.charge = 0;
          chargedZap(sim);
        } else {
          sim.deal(hit(ID, 'P', 'P · Living Battery', 'magic', zapDamage(sim.sheet)));
          const threshold = executeThreshold(sim.sheet);
          sim.schedule(0, () => {
            if (sim.target.targetable && sim.target.hp > 0 && sim.target.hp < threshold)
              sim.deal(hit(ID, 'P', 'P · Living Battery execute', 'true', sim.target.hp, ['proc']));
          });
        }
        return;
      }
      // Lightning Rounds: bonus magic damage on Burst Fire's first target, scaled by crit chance.
      if (s.inQ && sim.t <= s.eUntil)
        h.addOnHit(hit(ID, 'E', 'E · Lightning Rounds', 'magic', eBonus(sim.rank('E'), sim.sheet) * sim.critMultiplier(), ['onHit']));
    },
  },
};

export const zeri: ChampionKit = {
  key: 'Zeri',
  effect,
  passive: {
    name: 'Living Battery',
    icon: kitIcon('Zeri', 'P'),
    describe(sheet) {
      return [
        `Zap: ${fmt(zapDamage(sheet))} magic, executes below ${fmt(executeThreshold(sheet))} health`,
        `Charged zap: ${fmt(byLevel(75, 160, sheet.level) + CHARGED_AP * sheet.total.ap)} + ${fmt(byLevel(1, 11, sheet.level), 1)}% max health magic`,
        `Bonus AD from attack speed over 1.5: ${fmt(excessAsAd(sheet), 1)}`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'R', 'Q', 'Q', 'W', 'Q', 'Q', 'Q'],
  defaultPriority: ['R', 'E', 'W', 'Q'],
  abilities: {
    // Burst Fire: "fires 7 rounds dealing 22–38 (+102–110% AD) total physical damage to the first
    // enemy hit. Treated as a basic attack: can crit, applies on-hit and on-attack effects.
    // Static cooldown 1 / attack speed (cap 1.5); 60% of excess bonus attack speed becomes bonus AD."
    Q: {
      slot: 'Q',
      name: 'Burst Fire',
      icon: kitIcon('Zeri', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      noHaste: true,
      isCast: false, // no Spellblade (wiki)
      cooldown: (_rank, sheet) => (sheet ? 1 / attacksPerSecond(sheet) : 0),
      lockout: (_rank, sheet, sim) => {
        if (!sheet) return 0;
        return (Q_WINDUP / attacksPerSecond(sheet)) * (sim && overcharged(sim) ? 0.8 : 1);
      },
      analytic: {
        // Burst Fire is Zeri's attack: a strike with on-hit, Lightning Rounds during Spark Surge.
        damage: (rank, ctx, w) => [
          { source: 'Q · Burst Fire', physical: qRaw(rank, ctx.sheet) * critFactor(ctx.sheet), basic: true },
          { source: 'E · Lightning Rounds', magic: ctx.rank('E') > 0 ? roundsShare(w) * eBonus(ctx.rank('E'), ctx.sheet) * critFactor(ctx.sheet) : 0, onHit: true },
        ],
        hits: 0,
        attacks: 1,
        lockout: (_rank, ctx) => Q_WINDUP / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        const s = sim.state(st);
        if (s.charge >= MAX_CHARGE) {
          s.charge = 0;
          sim.schedule(Q_WINDUP / attacksPerSecond(sim.sheet), () => chargedZap(sim));
        }
        s.charge = Math.min(MAX_CHARGE, s.charge + sim.opt<number>(ID, 'chargePerQ'));
        if (!sim.target.targetable) return;
        s.inQ = true;
        sim.strike(hit(ID, 'Q', 'Q · Burst Fire', 'physical', qRaw(rank, sim.sheet) * sim.critMultiplier(), ['basic']));
        s.inQ = false;
        eRefund(sim, true);
        overcharge(sim, false);
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(qRaw(rank, sheet))} (can crit, applies on-hit)`,
          `Cooldown: ${fmt(1 / attacksPerSecond(sheet), 2)} s (1 / attack speed, cap ${AS_CAP})`,
        ];
      },
    },
    // Ultrashock Laser: "fires a pulse dealing 30–190 (+100% AD) (+50% AP) physical damage to the
    // first enemy hit. Through terrain it becomes a laser (after 0.85 s) that crits for 150%."
    // Cast time 0.55 − 0.09 per 100% bonus attack speed (min 0.3).
    W: {
      slot: 'W',
      name: 'Ultrashock Laser',
      icon: kitIcon('Zeri', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: (_rank, sheet) => wCastTime(sheet),
      analytic: {
        damage: (rank, ctx) => {
          const laser = ctx.opt<boolean>('wLaser');
          const c = Math.min(1, ctx.sheet.total.critChance / 100);
          return { physical: wRaw(rank, ctx.sheet) * (laser ? 1 + c * W_CRIT_EFFECTIVENESS * (totalCritDamage(ctx.sheet) - 1) : 1) };
        },
        cc: 1,
        lockout: (_rank, ctx) => wCastTime(ctx.sheet),
      },
      cast(sim, rank) {
        const laser = sim.opt<boolean>(ID, 'wLaser');
        sim.schedule(wCastTime(sim.sheet) + (laser ? W_LASER_DELAY : W_TRAVEL), () => {
          if (!sim.target.targetable) return;
          const crit = laser ? sim.critMultiplier(1 + W_CRIT_EFFECTIVENESS * (totalCritDamage(sim.sheet) - 1)) : 1;
          sim.deal(hit(ID, 'W', laser ? 'W · Ultrashock Laser (laser)' : 'W · Ultrashock Laser', 'physical', wRaw(rank, sim.sheet) * crit));
          sim.applyCC('slow', 2);
          overcharge(sim, false);
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(wRaw(rank, sheet))}; laser crits for ${fmt(wRaw(rank, sheet) * (1 + W_CRIT_EFFECTIVENESS * (totalCritDamage(sheet) - 1)))}`,
          `Cast time: ${fmt(wCastTime(sheet), 2)} s`,
        ];
      },
    },
    // Spark Surge: "dashes; for 5 s Burst Fire deals 22–30 (+20% AP) bonus magic damage to the first
    // enemy hit, increased by 0–100% with crit chance. Resets the attack timer and Burst Fire's
    // cooldown. Cooldown reduced by 0.5 s per Burst Fire / charged hit (1.5 s on a crit)."
    E: {
      slot: 'E',
      name: 'Spark Surge',
      icon: kitIcon('Zeri', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DASH,
      analytic: { damage: () => ({}), hits: 0, dash: 1 },
      cast(sim) {
        sim.dash();
        sim.resetAttack();
        sim.setCooldownRemaining('Q', 0);
        sim.state(st).eUntil = sim.t + E_DASH + E_DURATION;
      },
      describe(rank, sheet) {
        return [`Lightning Rounds: +${fmt(eBonus(rank, sheet))} magic on Burst Fire (× expected crit) for ${E_DURATION} s`];
      },
    },
    // Lightning Crash: "deals 150/250/350 (+60% bonus AD) (+110% AP) magic damage nearby. On a
    // champion hit, Overcharged for 5 s: 30% bonus attack speed, attack speed cap 1.6875, Burst Fire
    // 20% faster. Ability or charged hits extend it by 2.5 s, up to its original duration."
    R: {
      slot: 'R',
      name: 'Lightning Crash',
      icon: kitIcon('Zeri', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0.25,
      analytic: { damage: (rank, ctx) => ({ magic: rRaw(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(0.25, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Lightning Crash', 'magic', rRaw(rank, sim.sheet), ['ability', 'aoe']));
          overcharge(sim, true);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rRaw(rank, sheet))}`, `Overcharged: +${R_AS}% attack speed, cap ${fmt(AS_CAP + R_AS_CAP_BONUS, 4)}`];
      },
    },
  },
};
