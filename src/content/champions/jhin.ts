/**
 * Jhin — numbers from CommunityDragon game data (reference/kits/Jhin.json, 16.24), mechanics
 * from the League Wiki.
 */
import { critFactor } from '../../engine/analytic';
import { growthFactor } from '../../engine/stats';
import { ATTACK_SPEED_CAP, attacksPerSecond, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, totalCritDamage, BASE_CRIT_DAMAGE, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Jhin';

// Whisper
const BASE_AS = 0.625;
const AS_PER_LEVEL = 3; // as_lvl: the only attack speed Jhin can gain
const CRIT_MOD = 0.75; // crit_mod / CritReductionPercent 0.25: crits deal 25% less
const MAX_AMMO = 4;
const RELOAD = 2.5;
const EMM_CRIT = 0.35; // +0.35% AD per 1% crit chance
const EMM_AS = 0.3; // +0.3% AD per 1% bonus attack speed

// Dancing Grenade
const Q_BASE = [44, 69, 94, 119, 144];
const Q_AD = [0.44, 0.515, 0.59, 0.665, 0.74];
const Q_AP = 0.6;
const Q_KILL_AMP = 0.35;
const Q_CD = [7, 6.5, 6, 5.5, 5];
const Q_CAST = 0.25;
const Q_TRAVEL = 0.25; // missile at 1800 units/s over ~450 units

// Deadly Flourish
const W_BASE = [70, 105, 140, 175, 210];
const W_AD = 0.5;
const W_ROOT = [1.25, 1.5, 1.75, 2, 2.25];
const W_CAST = 0.75;
const W_CD = 12;
const W_RECENT = 4; // SpottingDuration: roots if Jhin damaged the target in the last 4 s

// Captive Audience
const E_BASE = [20, 80, 140, 200, 260];
const E_AD = 1.2;
const E_RECHARGE = [24, 21.5, 19, 16.5, 14];
const E_CHARGES = 2;
const E_STATIC = 2;
const E_CAST = 0.25;
const E_ARM = 0.75; // game data TrapArmTime (wiki: 1 s)
const E_FUSE = 2; // TrapDetonationTime
const E_REDUCED = 0.65; // a second trap within 1 s deals 65%
const E_REDUCED_DEBUFF = 'jhin.trap';

// Curtain Call
const R_BASE = [64, 128, 192];
const R_AD = 0.25;
const R_MISSING_AMP = 3; // +3% per 1% missing health
const R_FOURTH = 2; // the 4th shot crits for 200% (+ bonus crit damage)
const R_CD = [120, 105, 90];
const R_CAST = 1;
const R_RECAST = 0.25;
const R_GAP = 1; // static 1 s between shots

/** Every Moment Matters level part: 4% +1%/level to 9, +2%/level to 11, +4%/level from 12 (44% at 18). */
export function emmLevelPct(level: number) {
  const l = Math.min(18, Math.max(1, level));
  if (l <= 9) return 3 + l;
  if (l <= 11) return 12 + 2 * (l - 9);
  return 16 + 4 * (l - 11);
}

/** Jhin's fixed attack rate: 0.625 plus level growth only. */
export const jhinAttackSpeed = (level: number) => BASE_AS * (1 + (AS_PER_LEVEL * growthFactor(Math.min(level, 18))) / 100);

/** Execute part of the 4th shot: 15/20/25% missing health at levels 1/6/11. */
export const fourthShotExecute = (level: number) => (level >= 11 ? 0.25 : level >= 6 ? 0.2 : 0.15);

/** Jhin's total crit damage (after the 25% reduction applied by the kit's modifiers). */
const critDamage = (s: StatSheet) => totalCritDamage(s);
/** Bonus crit damage from items before Jhin's reduction (Curtain Call's 4th shot ignores it). */
const rawBonusCrit = (s: StatSheet) => critDamage(s) / CRIT_MOD - BASE_CRIT_DAMAGE;

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + rankValue(Q_AD, rank) * s.total.ad + Q_AP * s.total.ap;
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + W_AD * s.total.ad;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_AD * s.total.ad + s.total.ap;
const rShot = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_AD * s.total.ad;

const st = simState(() => ({ shots: 0, lastDamage: -Infinity }));

/**
 * Lotus Trap charges. ENGINE-GAP: no ammo system; charges are tracked here and the slot's
 * cooldown is set to the 2 s static cooldown or the time until the next charge. A simulation
 * that starts mid-combat (analytical DPS) starts with one charge, a fight from the start with both.
 */
const eState = simState((sim) => ({ charges: sim.t > 0 ? 1 : E_CHARGES, rechargeAt: Infinity }));
const hasteFactor = (sim: SimApi) => 100 / (100 + sim.sheet.total.abilityHaste + sim.sheet.total.basicAbilityHaste);

function updateCharges(sim: SimApi, rank: number) {
  const s = sim.state(eState);
  while (s.charges < E_CHARGES && s.rechargeAt <= sim.t + 1e-9) {
    s.charges++;
    s.rechargeAt = s.charges < E_CHARGES ? s.rechargeAt + rankValue(E_RECHARGE, rank) * hasteFactor(sim) : Infinity;
  }
  return s;
}

const rShotsOf = (ctx: AnalyticContext) => Math.min(4, Math.max(0, Number(ctx.opt<number>('rShots'))));
const missingAt = (ctx: AnalyticContext, w: AnalyticWindow) => {
  const t = w.castTimes?.R?.[0];
  return Math.max(0, 1 - (t !== undefined ? ctx.targetHpAt(t + R_CAST) : ctx.targetHp));
};

const effect: Effect = {
  id: ID,
  name: 'Jhin',
  kind: 'kit',
  analytic: {
    // Four shots, then a 2.5 s reload; the 4th always crits and executes a share of missing health.
    autoAttack: (ctx) => {
      const s = ctx.sheet;
      const fourth = s.total.ad * critDamage(s) + fourthShotExecute(ctx.level) * Math.max(0, 1 - ctx.targetHp) * ctx.target.maxHealth;
      return (3 * s.total.ad * critFactor(s) + fourth) / MAX_AMMO;
    },
    adjust: (ctx, w) => {
      if (w.fresh || !(w.autos > 0)) return;
      const I = 1 / attacksPerSecond(ctx.sheet);
      const k = (MAX_AMMO / (3 * I + Math.max(I, RELOAD))) * I - 1;
      w.attacks += k * w.autos;
      w.autos += k * w.autos;
    },
  },
  options: [
    {
      id: 'qKills',
      label: 'Dancing Grenade kills before reaching the champion',
      type: 'number',
      default: 0,
      min: 0,
      max: 3,
      step: 1,
      affects: ['damage'],
      help: '+35% damage per unit it killed while bouncing (e.g. bouncing off low minions).',
    },
    {
      id: 'eTriggers',
      label: 'Lotus Traps are triggered by the target',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Placed under a rooted or immobile target. Explodes 2 s after it is triggered.',
    },
    {
      id: 'rShots',
      label: 'Curtain Call shots that hit',
      type: 'number',
      default: 4,
      min: 0,
      max: 4,
      step: 1,
      affects: ['damage'],
      help: 'Counted from the first; only a 4th hit gets the guaranteed crit.',
    },
  ],
  notes: [
    'Attack speed from items and runes is converted into AD by the passive (Jhin attacks at a fixed rate).',
    'Whisper always reloads after the 4th shot (2.5 s); the out-of-combat reload is not modelled.',
    'Lotus Traps are placed under the target and arm instantly on it (cast 0.25 s + arm 0.75 s + 2 s fuse).',
  ],
  modifiers: () => [
    // Every Moment Matters: AD increased by a % of total AD. Stage 2.6: after crit / attack
    // speed are final (stage ≤ 2) and after adaptive force (2.5).
    {
      stat: 'ad',
      op: 'mul',
      value: (s) =>
        1 + (emmLevelPct(s.level) + EMM_CRIT * Math.max(0, s.total.critChance) + EMM_AS * Math.max(0, s.total.attackSpeed)) / 100,
      stage: 2.6,
      kind: 'kit',
      source: 'Every Moment Matters',
    },
    // Crits deal 25% less damage: total crit damage (the engine's 200% base + bonus) × 0.75.
    {
      stat: 'critDamage',
      op: 'add',
      value: (s) => -(1 - CRIT_MOD) * (100 * BASE_CRIT_DAMAGE + s.total.critDamage),
      stage: 2.2,
      kind: 'kit',
      source: 'Whisper',
    },
    // Fixed attack speed: cap attacks per second at 0.625 + level growth (bonus attack speed
    // stays on the sheet, where Every Moment Matters reads it).
    {
      stat: 'attackSpeedCap',
      op: 'add',
      value: (s) => jhinAttackSpeed(s.level) - ATTACK_SPEED_CAP,
      kind: 'kit',
      source: 'Whisper',
    },
  ],
  hooks: {
    init(sim) {
      sim.state(eState); // create the charge state at the simulation's start time
    },
    onAttack(sim, h) {
      if (!h.basic) return;
      const s = sim.state(st);
      s.shots++;
      if (s.shots < MAX_AMMO) return;
      // The 4th shot: always crits, plus missing-health damage; then a 2.5 s reload.
      s.shots = 0;
      h.basic.canCrit = false;
      h.basic.multiplier *= critDamage(sim.sheet);
      h.basic.flat += fourthShotExecute(sim.level) * Math.max(0, sim.target.maxHp - sim.target.hp);
      h.basic.source = 'Passive · Fourth shot';
      sim.blockAttacks(RELOAD);
    },
    onDamage(sim, d) {
      if (d.effectId === ID || d.effectId === 'basic') sim.state(st).lastDamage = sim.t;
    },
  },
};

export const jhin: ChampionKit = {
  key: 'Jhin',
  effect,
  passive: {
    name: 'Whisper',
    icon: kitIcon('Jhin', 'P'),
    describe(sheet, level) {
      const pct = emmLevelPct(level) + EMM_CRIT * sheet.total.critChance + EMM_AS * Math.max(0, sheet.total.attackSpeed);
      return [
        `Fixed ${fmt(jhinAttackSpeed(level), 3)} attacks/s; AD +${fmt(pct, 1)}% (${fmt(emmLevelPct(level))}% + 0.35%/crit + 0.3%/bonus AS)`,
        `Crits deal ${fmt(critDamage(sheet) * 100, 1)}%. 4th shot: always crits, +${fmt(fourthShotExecute(level) * 100)}% missing health; then 2.5 s reload`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['AA', 'Q', 'AA', 'W', 'E', 'AA', 'AA', 'R'],
  defaultPriority: ['R', 'W', 'Q', 'E', 'AA'],
  abilities: {
    // "Throws a grenade dealing 44–144 (+44–74% AD) (+60% AP) physical damage; bounces to up
    // to 3 more enemies, +35% damage per kill." Only one hit lands on a single champion.
    Q: {
      slot: 'Q',
      name: 'Dancing Grenade',
      icon: kitIcon('Jhin', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) * (1 + Q_KILL_AMP * Math.min(3, Math.max(0, Number(ctx.opt<number>('qKills'))))) }) },
      cast(sim, rank) {
        const kills = Math.min(3, Math.max(0, Number(sim.opt<number>(ID, 'qKills'))));
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Dancing Grenade', 'physical', qDamage(rank, sim.sheet) * (1 + Q_KILL_AMP * kills)));
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet))} (+35% per kill, up to ${fmt(qDamage(rank, sheet) * 2.05)})`];
      },
    },
    // "After 0.75 s, fires a shot dealing 70–210 (+50% AD) physical damage to the first champion
    // hit; roots for 1.25–2.25 s if Jhin (or an ally / trap) damaged it in the last 4 s."
    W: {
      slot: 'W',
      name: 'Deadly Flourish',
      icon: kitIcon('Jhin', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: () => W_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: wDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(W_CAST, () => {
          if (!sim.target.targetable) return;
          const marked = sim.t - sim.state(st).lastDamage <= W_RECENT;
          sim.deal(hit(ID, 'W', 'W · Deadly Flourish', 'physical', wDamage(rank, sim.sheet)));
          if (marked) sim.applyCC('root', rankValue(W_ROOT, rank));
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(wDamage(rank, sheet))}; ${fmt(rankValue(W_ROOT, rank), 2)} s root if recently damaged`];
      },
    },
    // "Places a Lotus Trap that, when triggered, slows for 2 s then explodes for 20–260
    // (+120% AD) (+100% AP) magic damage (65% to enemies hit by another trap in the last 1 s).
    // 2 charges, recharge 24–14 s."
    E: {
      slot: 'E',
      name: 'Captive Audience',
      icon: kitIcon('Jhin', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      // Base: the 2 s static cooldown (Data Dragon). The cast sets the real cooldown: 2 s with a
      // charge left, else the time until the next charge (analytical DPS sees the recharge).
      cooldown: () => E_STATIC,
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: ctx.opt<boolean>('eTriggers') ? eDamage(rank, ctx.sheet) : 0 }),
        aoe: true,
        charges: E_CHARGES,
        period: (rank, ctx) => (rankValue(E_RECHARGE, rank) * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste),
      },
      canCast: (sim, rank) => updateCharges(sim, rank).charges > 0,
      cast(sim, rank) {
        const s = updateCharges(sim, rank);
        s.charges = Math.max(0, s.charges - 1);
        if (s.rechargeAt === Infinity) s.rechargeAt = sim.t + rankValue(E_RECHARGE, rank) * hasteFactor(sim);
        if (s.charges > 0) sim.setCooldown('E', E_STATIC);
        else sim.setCooldownRemaining('E', Math.max(E_STATIC * hasteFactor(sim), s.rechargeAt - sim.t));
        if (!sim.opt<boolean>(ID, 'eTriggers')) return;
        sim.schedule(E_CAST + E_ARM + E_FUSE, () => {
          if (!sim.target.targetable) return;
          const mult = sim.target.hasDebuff(E_REDUCED_DEBUFF) ? E_REDUCED : 1;
          sim.deal(hit(ID, 'E', 'E · Captive Audience', 'magic', eDamage(rank, sim.sheet) * mult, ['ability', 'aoe']));
          sim.target.setDebuff(E_REDUCED_DEBUFF, 1);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}; 2 charges, ${fmt(rankValue(E_RECHARGE, rank), 1)} s recharge`];
      },
    },
    // "Channels for up to 10 s, firing 4 shots (1 s apart) of 64/128/192 (+25% AD) physical
    // damage, +3% per 1% of the target's missing health. The 4th shot crits for 200%."
    R: {
      slot: 'R',
      name: 'Curtain Call',
      icon: kitIcon('Jhin', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST + R_RECAST + 3 * R_GAP,
      analytic: {
        // Each shot scales with the missing health the earlier ones left.
        damage: (rank, ctx, w) => {
          let missing = missingAt(ctx, w);
          let raw = 0;
          for (let i = 0; i < rShotsOf(ctx); i++) {
            const d = rShot(rank, ctx.sheet) * (i === 3 ? R_FOURTH + rawBonusCrit(ctx.sheet) : 1) * (1 + R_MISSING_AMP * missing);
            raw += d;
            if (w.fresh) missing = Math.min(1, missing + (d * ctx.mult('physical')) / ctx.target.maxHealth);
          }
          return { physical: raw };
        },
        hits: (_rank, ctx) => rShotsOf(ctx),
        cycleExtra: () => R_CAST + R_RECAST + 3 * R_GAP,
      },
      cast(sim, rank) {
        const shots = Math.min(4, Math.max(0, Number(sim.opt<number>(ID, 'rShots'))));
        // The cooldown starts when the channel ends.
        sim.setCooldownRemaining('R', sim.cooldownRemaining('R') + R_CAST + R_RECAST + 3 * R_GAP);
        for (let i = 0; i < shots; i++)
          sim.schedule(R_CAST + R_RECAST + i * R_GAP, () => {
            if (!sim.target.targetable) return;
            const missing = Math.max(0, 1 - sim.target.hp / sim.target.maxHp);
            const fourth = i === 3 ? R_FOURTH + rawBonusCrit(sim.sheet) : 1;
            sim.deal(
              hit(ID, 'R', i === 3 ? 'R · Curtain Call (4th shot)' : 'R · Curtain Call', 'physical', rShot(rank, sim.sheet) * fourth * (1 + R_MISSING_AMP * missing)),
            );
          });
      },
      describe(rank, sheet) {
        const d = rShot(rank, sheet);
        return [
          `Per shot: ${fmt(d)}–${fmt(d * 4)} physical (by missing health); 4th shot ×${fmt(R_FOURTH + rawBonusCrit(sheet), 2)}`,
        ];
      },
    },
  },
};
