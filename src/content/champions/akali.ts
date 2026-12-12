/**
 * Akali — numbers from CommunityDragon game data (reference/kits/Akali.json, 16.24), mechanics
 * from the League Wiki (Akali page, Template:Data_Akali/*).
 */
import { nextAttacks } from '../../engine/analytic';
import { bonus, simState, type AnalyticContext, type AnalyticWindow, type ChampionKit, type Effect, type SimApi, type StatSheet } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Akali';

// Energy (Five Point Strike's real limit)
const ENERGY_MAX = 200;
const ENERGY_REGEN = 10; // per second

// Assassin's Mark
const P_AD = 0.6; // PassiveBADRatio: bonus AD
const P_AP = 0.55; // PassiveAPRatio
const P_EMPOWER = 4; // Swinging Kama lasts 4 s after leaving the ring

// Five Point Strike
const Q_BASE = [45, 70, 95, 120, 145];
const Q_AD = 0.65; // tADRatio: total AD
const Q_AP = 0.6;
const Q_CD = 1.5;
const Q_COST = [110, 100, 90, 80, 70];
const Q_CAST_LEVELS = [1, 6, 11, 16];
const Q_CAST = [0.25, 0.225, 0.2, 0.175];

// Twilight Shroud
const W_CD = [20, 19, 18, 17, 16];
const W_ENERGY = 100;

// Shuriken Flip
const E_BASE = [70, 140, 210, 280, 350];
const E_AD = 1; // total AD
const E_AP = 1.1;
const E1_SHARE = 0.3;
const E2_SHARE = 0.7;
const E_CD = [16, 14.5, 13, 11.5, 10];
const E_COST = 30;
const E_CAST = 0.25;
const E_MARK = 3;
const E2_TIME = 0.4; // 0.1 s cast + dash

// Perfect Execution
const R1_BASE = [110, 220, 330];
const R1_BONUS_AD = 0.5;
const R1_AP = 0.3;
const R2_BASE = [70, 140, 210];
const R2_AP = 0.3;
const R2_MAX_MISSING = 0.7; // up to +200% damage, reached at 70% missing health
const R_CD = [120, 90, 60]; // post-effect: starts on the recast
const R_WINDOW = 10;
const R_GAP = 2.5; // static cooldown before the recast
const R1_CAST = 0.25;
const R1_DASH = 0.5;
const R1_HIT = 0.3; // into the dash
const R2_HIT = 0.15;
const R2_DASH = 0.27;

/** Swinging Kama: 35–182 by level (+3/level to 7, +9/level to 13, +15/level after). */
export function passiveBase(level: number) {
  const l = Math.min(18, Math.max(1, level));
  return 35 + 3 * Math.min(l - 1, 6) + 9 * Math.min(Math.max(l - 7, 0), 6) + 15 * Math.max(l - 13, 0);
}
const passiveDamage = (sheet: StatSheet) => passiveBase(sheet.level) + P_AD * bonus(sheet, 'ad') + P_AP * sheet.total.ap;
const passiveEnergy = (level: number) => (level >= 13 ? 20 : level >= 8 ? 15 : 10);

const qCastTime = (sheet?: StatSheet) => {
  const level = sheet?.level ?? 1;
  let i = 0;
  while (i + 1 < Q_CAST_LEVELS.length && level >= Q_CAST_LEVELS[i + 1]) i++;
  return Q_CAST[i];
};
const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AD * sheet.total.ad + Q_AP * sheet.total.ap;
const eTotal = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AD * sheet.total.ad + E_AP * sheet.total.ap;
const r1Damage = (rank: number, sheet: StatSheet) =>
  rankValue(R1_BASE, rank) + R1_BONUS_AD * bonus(sheet, 'ad') + R1_AP * sheet.total.ap;
const r2Min = (rank: number, sheet: StatSheet) => rankValue(R2_BASE, rank) + R2_AP * sheet.total.ap;
/** Perfect Execution recast: +0–200% by missing health (2.86% per 1%, max at 70% missing). */
export const r2Multiplier = (missingFraction: number) => 1 + 2 * Math.min(1, Math.max(0, missingFraction) / R2_MAX_MISSING);

/**
 * Energy (stored with the time it was last set; regenerates 10/s), Five Point Strike's
 * cooldown before energy, empowered attack window, Shuriken Flip mark, first R cast time.
 * Mid-combat (Analytical DPS) starts with just enough energy for one Q: the steady state.
 */
const st = simState((sim) => ({
  energy: sim.combatTime > 1 ? rankValue(Q_COST, sim.rank('Q')) : ENERGY_MAX,
  energyAt: sim.t,
  qNaturalAt: -Infinity,
  empoweredUntil: -1,
  eMarkedUntil: -1,
  rAt: -Infinity,
}));

const energyNow = (sim: SimApi) => {
  const s = sim.state(st);
  return Math.min(ENERGY_MAX, s.energy + ENERGY_REGEN * (sim.t - s.energyAt));
};

/** Five Point Strike waits for its cooldown and for the energy to cast it. */
function syncQ(sim: SimApi) {
  if (sim.rank('Q') <= 0) return;
  const wait = Math.max(0, (rankValue(Q_COST, sim.rank('Q')) - energyNow(sim)) / ENERGY_REGEN);
  sim.setCooldownRemaining('Q', Math.max(sim.state(st).qNaturalAt - sim.t, wait));
}

function changeEnergy(sim: SimApi, delta: number) {
  if (!sim.opt<boolean>(ID, 'energy')) return;
  const s = sim.state(st);
  s.energy = Math.min(ENERGY_MAX, energyNow(sim) + delta);
  s.energyAt = sim.t;
  syncQ(sim);
}

/** Ability damage on a champion creates the ring; leaving it empowers the next attack. */
function mark(sim: SimApi) {
  const s = sim.state(st);
  if (!sim.opt<boolean>(ID, 'passiveExit') || s.empoweredUntil >= sim.t) return;
  s.empoweredUntil = sim.t + P_EMPOWER;
}

/** Abilities hits that arm the empowered attack (one stored at a time). */
const armings = (w: AnalyticWindow) =>
  (w.castsBySlot.Q ?? 0) + 2 * (w.castsBySlot.E ?? 0) + 2 * (w.castsBySlot.R ?? 0);
const empoweredAttacks = (ctx: AnalyticContext, w: AnalyticWindow) =>
  ctx.opt<boolean>('passiveExit') ? nextAttacks(armings(w), w) : 0;

/**
 * Five Point Strike's time between casts under energy: 10/s, +100 per Twilight Shroud, minus
 * Shuriken Flip's 30 per use; about one empowered attack (+10–20) per Q.
 */
function qPeriod(rank: number, ctx: AnalyticContext, cd: number) {
  if (!ctx.opt<boolean>('energy')) return cd;
  const haste = (base: number) => (base * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);
  const wRate = ctx.rank('W') > 0 ? 1 / haste(rankValue(W_CD, ctx.rank('W'))) : 0;
  const eRate = ctx.rank('E') > 0 ? 1 / haste(rankValue(E_CD, ctx.rank('E'))) : 0;
  const income = ENERGY_REGEN + W_ENERGY * wRate - E_COST * eRate;
  const cost = rankValue(Q_COST, rank) - (ctx.opt<boolean>('passiveExit') ? passiveEnergy(ctx.level) : 0);
  return income > 0 ? Math.max(cd, cost / income) : Infinity;
}

const rGapLeft = (sim: SimApi) => Math.max(0, sim.state(st).rAt + R_GAP - sim.t);

const effect: Effect = {
  id: ID,
  name: 'Akali',
  kind: 'kit',
  options: [
    {
      id: 'passiveExit',
      label: 'Leave the Assassin’s Mark ring after abilities (empowered attack)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'energy',
      label: 'Five Point Strike limited by energy',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: '200 energy, +10/s; Q costs 110–70, Shuriken Flip 30. Twilight Shroud and the empowered attack restore energy.',
    },
  ],
  notes: [
    'Leaving the passive ring takes no time: the empowered attack is ready right after the ability hits.',
    'Energy is the only resource tracked (Q’s real cooldown); other costs are ignored.',
  ],
  analytic: {
    onHit: true,
    damage: (ctx, w) => [{ source: 'P · Assassin’s Mark', magic: empoweredAttacks(ctx, w) * passiveDamage(ctx.sheet) }],
  },
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(st);
      if (!h.basic || s.empoweredUntil < sim.t) return;
      s.empoweredUntil = -1;
      h.addOnHit(hit(ID, 'P', 'P · Assassin’s Mark', 'magic', passiveDamage(sim.sheet), ['onHit']));
      changeEnergy(sim, passiveEnergy(sim.level));
    },
  },
};

export const akali: ChampionKit = {
  key: 'Akali',
  effect,
  passive: {
    name: 'Assassin’s Mark',
    icon: kitIcon('Akali', 'P'),
    describe(sheet) {
      return [
        `After an ability hits a champion, leaving the ring empowers the next attack: +${fmt(passiveDamage(sheet))} magic damage`,
        `= ${fmt(passiveBase(sheet.level))} + 60% bonus AD + 55% AP; restores ${passiveEnergy(sheet.level)} energy`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['R', 'Q', 'AA', 'E', 'E', 'Q', 'AA', 'R'],
  defaultPriority: ['R', 'E', 'Q', 'W', 'AA'],
  abilities: {
    /** "Akali throws five kunai, dealing 45–145 (+65% AD) (+60% AP) magic damage." Costs 110–70 energy. */
    Q: {
      slot: 'Q',
      name: 'Five Point Strike',
      icon: kitIcon('Akali', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: (_rank, sheet) => qCastTime(sheet),
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
        period: (rank, ctx, cd) => qPeriod(rank, ctx, cd),
      },
      cast(sim, rank) {
        const s = sim.state(st);
        s.qNaturalAt = sim.t + sim.cooldownRemaining('Q');
        changeEnergy(sim, -rankValue(Q_COST, rank));
        sim.schedule(qCastTime(sim.sheet), () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Five Point Strike', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 0.5);
          mark(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}; costs ${rankValue(Q_COST, rank)} energy`];
      },
    },
    /** "Akali drops a smoke shroud, becoming invisible inside it, and restores 100 energy." */
    W: {
      slot: 'W',
      name: 'Twilight Shroud',
      icon: kitIcon('Akali', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: (sim) => sim.opt<boolean>(ID, 'energy'),
      cast(sim) {
        changeEnergy(sim, W_ENERGY);
      },
      describe() {
        return [`Restores ${W_ENERGY} energy; invisibility in the shroud.`];
      },
    },
    /**
     * "Akali flips backward and throws a shuriken, dealing 21–105 (+30% AD) (+33% AP) magic
     * damage and marking the first enemy hit for 3 s. Recast: dash to the marked enemy,
     * dealing 49–245 (+70% AD) (+77% AP) magic damage." Cooldown starts on the first cast.
     */
    E: {
      slot: 'E',
      name: 'Shuriken Flip',
      icon: kitIcon('Akali', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'E · Shuriken Flip', magic: E1_SHARE * eTotal(rank, ctx.sheet) },
          { source: 'E · Shuriken Flip (recast)', magic: E2_SHARE * eTotal(rank, ctx.sheet) },
        ],
        hits: 2,
        dash: 2,
        lockout: () => E_CAST + E2_TIME,
      },
      cast(sim, rank) {
        sim.state(st).eMarkedUntil = -1;
        changeEnergy(sim, -E_COST);
        sim.dash();
        // Shuriken travel is ignored: it hits at the end of the cast.
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Shuriken Flip', 'magic', E1_SHARE * eTotal(rank, sim.sheet)));
          sim.state(st).eMarkedUntil = sim.t + E_MARK;
          mark(sim);
        });
      },
      recast: {
        window: E_CAST + E_MARK,
        canRecast: (sim) => sim.state(st).eMarkedUntil >= sim.t,
        lockout: () => E2_TIME,
        cast(sim, rank) {
          sim.state(st).eMarkedUntil = -1;
          sim.dash();
          sim.schedule(E2_TIME, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'E', 'E · Shuriken Flip (recast)', 'magic', E2_SHARE * eTotal(rank, sim.sheet)));
            mark(sim);
          });
        },
      },
      describe(rank, sheet) {
        const d = eTotal(rank, sheet);
        return [`Magic damage: ${fmt(E1_SHARE * d)} (shuriken) + ${fmt(E2_SHARE * d)} (recast dash) = ${fmt(d)}`];
      },
    },
    /**
     * "Akali dashes through the target enemy champion, dealing 110–330 (+50% bonus AD) (+30% AP)
     * magic damage. Recast after 2.5 s, within 10 s: dash, dealing 70–210 (+30% AP) magic
     * damage, increased by 0–200% based on missing health (max at 70% missing)."
     * Cooldown starts after the recast.
     */
    R: {
      slot: 'R',
      name: 'Perfect Execution',
      icon: kitIcon('Akali', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R1_CAST + R1_DASH,
      analytic: {
        // The recast scales with the target's missing health when it lands (the end of a combo).
        damage: (rank, ctx) => [
          { source: 'R · Perfect Execution', magic: r1Damage(rank, ctx.sheet) },
          { source: 'R · Perfect Execution (recast)', magic: r2Min(rank, ctx.sheet) * r2Multiplier(1 - ctx.targetHpEnd) },
        ],
        hits: 2,
        dash: 2,
        lockout: () => R1_CAST + R1_DASH + R2_DASH,
        cycleExtra: () => R_GAP,
      },
      cast(sim, rank) {
        sim.state(st).rAt = sim.t;
        sim.schedule(R1_CAST, () => sim.dash());
        sim.schedule(R1_CAST + R1_HIT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Perfect Execution', 'magic', r1Damage(rank, sim.sheet)));
          mark(sim);
        });
      },
      recast: {
        window: R_WINDOW,
        cooldownOnRecast: true,
        lockout: (_rank, _sheet, sim) => (sim ? rGapLeft(sim) : 0) + R2_DASH,
        cast(sim, rank) {
          const wait = rGapLeft(sim);
          // The recast waits for the 2.5 s static cooldown; so does the cooldown start.
          sim.setCooldownRemaining('R', sim.cooldownRemaining('R') + wait);
          sim.schedule(wait, () => sim.dash());
          sim.schedule(wait + R2_HIT, () => {
            if (!sim.target.targetable) return;
            const missing = 1 - sim.target.hp / sim.target.maxHp;
            sim.deal(hit(ID, 'R', 'R · Perfect Execution (recast)', 'magic', r2Min(rank, sim.sheet) * r2Multiplier(missing)));
            mark(sim);
          });
        },
      },
      describe(rank, sheet) {
        const min = r2Min(rank, sheet);
        return [
          `First dash: ${fmt(r1Damage(rank, sheet))} magic`,
          `Recast: ${fmt(min)}–${fmt(3 * min)} magic (max at 30% health or less)`,
        ];
      },
    },
  },
};
