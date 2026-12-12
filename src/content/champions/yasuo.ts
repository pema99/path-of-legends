/**
 * Yasuo — values from CommunityDragon game data (reference/kits/Yasuo.json, patch 16.24),
 * mechanics from the League Wiki (Template:Data_Yasuo/*).
 */
import { uptime } from '../../engine/analytic';
import { effectiveResistOf, resistMultiplier } from '../../engine/damage';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, totalCritDamage, BASE_CRIT_DAMAGE, type AnalyticContext } from '../../engine/types';
import { byLevelGrowth, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Yasuo';

// Way of the Wanderer
const CRIT_DAMAGE_MOD = 0.95; // CritDamageMod: crits deal 95% of the usual crit damage
const EXCESS_CRIT_TO_AD = 0.5; // YasuoCritToAD 50: 0.5 bonus AD per 1% crit chance over 100%

// Steel Tempest
const Q_BASE = [20, 45, 70, 95, 120];
const Q_CD = 4;
const Q_CAST = 0.35;
const Q_STACK_DURATION = 6; // GatheringStormDuration
// Wiki: 0.9 s. Game data's KnockUpDurationTOOLTIPONLY (1) is a tooltip-only value.
const Q3_KNOCKUP = 0.9;

// Wind Wall
const W_CD = [25, 23, 21, 19, 17];

// Sweeping Blade
const E_BASE = [70, 85, 100, 115, 130];
const E_PER_TARGET_CD = [10, 9, 8, 7, 6]; // the only cooldown that matters against one target
const E_DASH_DISTANCE = 475;

// Last Breath
const R_BASE = [200, 350, 500];
const R_CD = [70, 50, 30];
const R_DURATION = 1; // knock-up and Yasuo's lockout; the damage lands when it ends
const R_BUFF = 15;
const R_BONUS_ARMOR_IGNORED = 0.6;

const AIRBORNE = 'knockup'; // sim.applyCC sets a target debuff named after the CC kind

/**
 * Steel Tempest cooldown: 4 s reduced by 1% per 1.67% bonus attack speed, at most ~66.5%
 * (reached at 111.1% bonus attack speed). Not affected by ability haste (wiki: static).
 */
export function qCooldown(sheet: StatSheet) {
  const bas = Math.max(0, sheet.total.attackSpeed);
  return Q_CD * (1 - Math.min(bas, 1000 / 9) / 167);
}

/**
 * Cast time: 0.35 s, −10% per 24% bonus attack speed, at most −50% (at 120%) for the thrust
 * and −20% (at 48%) for the whirlwind.
 */
export function qCastTime(sheet: StatSheet, whirlwind = false) {
  const bas = Math.max(0, sheet.total.attackSpeed);
  return Q_CAST * (1 - Math.min(bas, whirlwind ? 48 : 120) / 240);
}

/** Flow shield: 125–600 by level on the champion stat growth curve (CDragon mScaleByStatProgressionMultiplier). */
export const flowShield = (level: number) => byLevelGrowth(125, 600, level);

/** Sweeping Blade dash time: 475 units at 750 + 60% movement speed. */
const eDashTime = (sheet?: StatSheet) =>
  E_DASH_DISTANCE / (750 + 0.6 * (sheet ? sheet.total.moveSpeed * (1 + sheet.total.moveSpeedPct / 100) : 345));

const eDamage = (rank: number, sheet: StatSheet) =>
  rankValue(E_BASE, rank) + 0.2 * bonus(sheet, 'ad') + 0.6 * sheet.total.ap;

const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + 1.5 * bonus(sheet, 'ad');

/** Expected Q damage (its AD part can crit, with Yasuo's reduced crit damage). */
const qDamage = (rank: number, sim: SimApi) => rankValue(Q_BASE, rank) + sim.sheet.total.ad * sim.critMultiplier();

/** Gathering Storm stacks live on Yasuo; R's armor-pen window. */
const st = simState((sim) => ({
  qStacks: Number(sim.opt<number>(ID, 'qStartStacks')),
  qStacksUntil: Infinity,
  rUntil: -1,
}));

/** Is the next Steel Tempest the whirlwind (2 unexpired Gathering Storm stacks)? */
const whirlwindReady = (sim: SimApi) => {
  const s = sim.state(st);
  return s.qStacks >= 2 && sim.t <= s.qStacksUntil;
};

/**
 * Last Breath: crits ignore 60% of the target's bonus armor (additive with % armor pen,
 * wiki). As an amplification of the expected-crit share of the instance's damage.
 * ENGINE-GAP: no per-instance penetration, and other effects' resist reductions (Black
 * Cleaver...) are not seen here; the amp is a ratio of mitigations, so the error is small.
 */
function rArmorPenAmp(sim: SimApi, critShare: number) {
  const p = sim.target.profile;
  if (p.armor <= 0 || p.bonusArmor <= 0 || critShare <= 0) return 0;
  const s = sim.sheet.total;
  const pen = s.armorPenPct / 100;
  const normal = resistMultiplier(effectiveResistOf(p.armor, 0, 0, pen, s.lethality));
  const withR = resistMultiplier(
    effectiveResistOf(p.armor, 0, 0, Math.min(1, pen + (R_BONUS_ARMOR_IGNORED * p.bonusArmor) / p.armor), s.lethality),
  );
  return critShare * (withR / normal - 1);
}

/** Last Breath: crits ignore 60% bonus armor for 15 s: the extra damage on attacks, as an amp. */
function rCritAmp(ctx: AnalyticContext) {
  const p = ctx.target;
  if (p.armor <= 0 || p.bonusArmor <= 0) return 0;
  const s = ctx.sheet.total;
  const c = Math.min(1, s.critChance / 100);
  const critDmg = BASE_CRIT_DAMAGE + s.critDamage / 100;
  const share = (c * critDmg) / (1 - c + c * critDmg);
  const pen = s.armorPenPct / 100;
  const normal = resistMultiplier(effectiveResistOf(p.armor, 0, 0, pen, s.lethality));
  const withR = resistMultiplier(effectiveResistOf(p.armor, 0, 0, Math.min(1, pen + (R_BONUS_ARMOR_IGNORED * p.bonusArmor) / p.armor), s.lethality));
  return share * (withR / normal - 1);
}
const eStacksOf = (ctx: AnalyticContext) => Math.min(4, Math.max(0, Number(ctx.opt<number>('eStacks'))));

const effect: Effect = {
  id: ID,
  name: 'Yasuo',
  kind: 'kit',
  analytic: {
    restore: (ctx, w) => (ctx.opt<boolean>('flowShield') && w.fresh ? [{ type: 'shield', source: 'P · Way of the Wanderer', amount: flowShield(ctx.level), inEhp: true }] : []),
    amp: (ctx, w) => {
      const up = ctx.rank('R') > 0 ? uptime(w.castsBySlot.R ?? 0, w, R_BUFF) : 0;
      return up > 0 ? { basic: up * rCritAmp(ctx) } : {};
    },
  },
  options: [
    {
      id: 'flowShield',
      label: 'Flow shield full at fight start',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: 'Way of the Wanderer: walking fills Flow; the shield triggers on the first champion damage.',
    },
    {
      id: 'qStartStacks',
      label: 'Steel Tempest stacks at fight start',
      type: 'number',
      default: 0,
      min: 0,
      max: 2,
      step: 1,
      affects: ['damage'],
      help: 'Gathering Storm stacks built on minions beforehand (2 = the whirlwind is ready).',
    },
    {
      id: 'eStacks',
      label: 'Sweeping Blade stacks when dashing to the champion',
      type: 'number',
      default: 0,
      min: 0,
      max: 4,
      step: 1,
      affects: ['damage'],
      help: 'Ride the Wind stacks from dashing through minions first: +25% damage each.',
    },
  ],
  notes: [
    'Steel Tempest during Sweeping Blade (E-Q) is not modelled: Q always has its cast time.',
    'Sweeping Blade hits the champion once per per-target cooldown (10–6 s).',
    'Last Breath’s armor penetration on crits counts as its expected value.',
  ],
  modifiers: () => [
    // Crit chance doubled (all sources); after that, crit over 100% becomes bonus AD and
    // crit damage is scaled to 95%. Stage 2.2: after the doubling (stage 2), before adaptive.
    { stat: 'critChance', op: 'mul', value: 2, stage: 2, kind: 'kit', source: 'Way of the Wanderer' },
    {
      stat: 'ad',
      op: 'add',
      value: (s) => EXCESS_CRIT_TO_AD * Math.max(0, s.total.critChance - 100),
      stage: 2.2,
      kind: 'kit',
      source: 'Way of the Wanderer',
    },
    {
      stat: 'critChance',
      op: 'add',
      value: (s) => -Math.max(0, s.total.critChance - 100),
      stage: 2.2,
      kind: 'kit',
      source: 'Way of the Wanderer',
    },
    {
      // critDamage is bonus crit damage over the 200% base: total' = (200 + cd) × 0.95.
      stat: 'critDamage',
      op: 'add',
      value: (s) => -(1 - CRIT_DAMAGE_MOD) * (100 * BASE_CRIT_DAMAGE + s.total.critDamage),
      stage: 2.2,
      kind: 'kit',
      source: 'Way of the Wanderer',
    },
  ],
  hooks: {
    init(sim) {
      if (sim.opt<boolean>(ID, 'flowShield')) shield(sim, 'Yasuo', 'P', 'P · Way of the Wanderer', flowShield(sim.level), { inEhp: true });
    },
    amp(sim, inst) {
      if (inst.type !== 'physical') return 0;
      const s = sim.state(st);
      if (sim.t > s.rUntil) return 0;
      const t = sim.sheet.total;
      const c = Math.min(1, t.critChance / 100);
      const critDmg = BASE_CRIT_DAMAGE + t.critDamage / 100;
      if (inst.effectId === 'basic') {
        // Basic attack: (1 − c) normal + c × crit damage.
        return rArmorPenAmp(sim, (c * critDmg) / (1 - c + c * critDmg));
      }
      if (inst.effectId === ID && inst.slot === 'Q') {
        return rArmorPenAmp(sim, (t.ad * c * critDmg) / inst.raw);
      }
      return 0;
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('flowShield')) return undefined;
    const shield = flowShield(ctx.sheet.level);
    return { shield, describe: () => [`Flow shield: ${fmt(shield)}`] };
  },
};

export const yasuo: ChampionKit = {
  key: 'Yasuo',
  effect,
  passive: {
    name: 'Way of the Wanderer',
    icon: kitIcon('Yasuo', 'P'),
    describe(sheet, level) {
      return [
        `Crit chance doubled: ${fmt(sheet.total.critChance)}% (over 100% → 0.5 bonus AD per 1%)`,
        `Crit damage ×${CRIT_DAMAGE_MOD}: ${fmt(100 * BASE_CRIT_DAMAGE + sheet.total.critDamage, 2)}% of AD`,
        `Flow shield at full Flow: ${fmt(flowShield(level))}`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'Q', 'AA', 'Q', 'AA', 'Q', 'R', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'AA'],
  abilities: {
    /**
     * Steel Tempest: thrust dealing 20–120 (+100% AD) physical damage; the AD part can crit;
     * applies on-hit and on-attack effects to the first enemy hit. On hit, gain a Gathering
     * Storm stack for 6 s (max 2); at 2 stacks the next cast is a whirlwind that also knocks
     * up for 0.9 s. Cooldown and cast time scale with bonus attack speed.
     */
    Q: {
      slot: 'Q',
      name: 'Steel Tempest',
      icon: kitIcon('Yasuo', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      noHaste: true, // wiki: static cooldown (only bonus attack speed shortens it)
      cooldown: (_rank, sheet) => (sheet ? qCooldown(sheet) : Q_CD),
      // Called before cast(): the stacks still show whether this cast is the whirlwind.
      lockout: (_rank, sheet, sim) => (sheet ? qCastTime(sheet, !!sim && whirlwindReady(sim)) : Q_CAST),
      analytic: {
        // A strike with on-hit; every third cast is the whirlwind (knock-up).
        damage: (rank, ctx) => ({ physical: rankValue(Q_BASE, rank) + ctx.sheet.total.ad * (1 + Math.min(1, ctx.sheet.total.critChance / 100) * (totalCritDamage(ctx.sheet) - 1)) }),
        attacks: 1,
        cc: 1 / 3,
        immobilize: 1 / 3,
        lockout: (_rank, ctx) => (2 * qCastTime(ctx.sheet) + qCastTime(ctx.sheet, true)) / 3,
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const whirlwind = whirlwindReady(sim);
        if (whirlwind || sim.t > s.qStacksUntil) s.qStacks = 0;
        sim.schedule(qCastTime(sim.sheet, whirlwind), () => {
          if (!sim.target.targetable) return;
          // Wiki: the first target takes basic damage (no spell effects), so tag it as basic.
          sim.strike(hit(ID, 'Q', whirlwind ? 'Q · Whirlwind' : 'Q · Steel Tempest', 'physical', qDamage(rank, sim), ['basic']), {
            isAttack: false, // applies on-hit, not a basic attack
          });
          if (whirlwind) sim.applyCC('knockup', Q3_KNOCKUP);
          else {
            const now = sim.state(st);
            if (sim.t > now.qStacksUntil) now.qStacks = 0;
            now.qStacks = Math.min(2, now.qStacks + 1);
            now.qStacksUntil = sim.t + Q_STACK_DURATION;
          }
        });
      },
      describe(rank, sheet) {
        const ad = sheet.total.ad;
        const crit = totalCritDamage(sheet);
        return [
          `Physical damage: ${fmt(rankValue(Q_BASE, rank) + ad)} (crit ${fmt(rankValue(Q_BASE, rank) + ad * crit)}), applies on-hit`,
          `Cooldown ${fmt(qCooldown(sheet), 2)} s, cast time ${fmt(qCastTime(sheet), 3)} s (whirlwind ${fmt(qCastTime(sheet, true), 3)} s)`,
          'Third cast: whirlwind that knocks up for 0.9 s.',
        ];
      },
    },
    /** Wind Wall: blocks enemy projectiles for 4 s. No damage and no eHP model. */
    W: {
      slot: 'W',
      name: 'Wind Wall',
      icon: kitIcon('Yasuo', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Blocks enemy projectiles for 4 s.'];
      },
    },
    /**
     * Sweeping Blade: dash through the target, dealing 70–130 (+20% bonus AD) (+60% AP) magic
     * damage, +25% per Ride the Wind stack (max 4, 5 s). Can't target the same enemy again
     * for 10–6 s (static), which is the cooldown that matters against one champion.
     */
    E: {
      slot: 'E',
      name: 'Sweeping Blade',
      icon: kitIcon('Yasuo', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      noHaste: true, // the per-target cooldown is static (wiki)
      cooldown: (rank) => rankValue(E_PER_TARGET_CD, rank),
      lockout: (_rank, sheet) => eDashTime(sheet),
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) * (1 + 0.25 * eStacksOf(ctx)) }),
        dash: 1,
        lockout: (_rank, ctx) => eDashTime(ctx.sheet),
      },
      cast(sim, rank) {
        sim.dash();
        const stacks = Math.min(4, Math.max(0, Number(sim.opt<number>(ID, 'eStacks'))));
        sim.schedule(eDashTime(sim.sheet), () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Sweeping Blade', 'magic', eDamage(rank, sim.sheet) * (1 + 0.25 * stacks)));
        });
      },
      describe(rank, sheet) {
        const d = eDamage(rank, sheet);
        return [
          `Magic damage: ${fmt(d)} (+${fmt(0.25 * d)} per stack, ${fmt(2 * d)} at 4 stacks)`,
          `Same-target cooldown: ${fmt(rankValue(E_PER_TARGET_CD, rank))} s`,
        ];
      },
    },
    /**
     * Last Breath: blink to an airborne enemy champion, keep it airborne for 1 s and deal
     * 200/350/500 (+150% bonus AD) physical damage when it ends. For 15 s, crits ignore 60%
     * of the target's bonus armor. Needs an airborne target (e.g. from the whirlwind).
     */
    R: {
      slot: 'R',
      name: 'Last Breath',
      icon: kitIcon('Yasuo', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_DURATION,
      analytic: { damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1, dash: 1 },
      canCast: (sim) => sim.target.hasDebuff(AIRBORNE),
      cast(sim, rank) {
        const s = sim.state(st);
        s.qStacks = 0; // resets Gathering Storm
        s.rUntil = sim.t + R_BUFF;
        sim.dash(); // blink
        sim.applyCC('knockup', R_DURATION);
        sim.schedule(R_DURATION, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Last Breath', 'physical', rDamage(rank, sim.sheet)));
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(rDamage(rank, sheet))}`,
          'Requires an airborne target. Crits ignore 60% bonus armor for 15 s.',
        ];
      },
    },
  },
};
