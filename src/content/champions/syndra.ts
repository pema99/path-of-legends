/**
 * Syndra — values from CommunityDragon syndra.bin.json (reference/kits/Syndra.json, 16.24),
 * mechanics from the League Wiki.
 */
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Syndra';

// Transcendent: Splinter thresholds for each upgrade.
const UP_Q = 40;
const UP_W = 60;
const UP_E = 80;
const UP_R = 100;
const MAX_SPLINTERS = 120;
const SPLINTERS_PER_LEVEL = 5;
const CAPSTONE_AP = 0.15;

const Q_BASE = [90, 125, 160, 195, 230];
const Q_AP = 0.7;
const Q_CD = 7;
const Q_LAND = 0.6; // the sphere lands 0.6 s after the cast
const Q_CHARGES = 2; // upgraded
const Q_STATIC = 1.25; // between casts, upgraded
const SPHERE_LIFE = 6;
const W_BASE = [70, 100, 130, 160, 190];
const W_AP = 0.65;
const W_CD = [13, 12, 11, 10, 9]; // Data Dragon (game data lists 12–8)
const W_LOCKOUT = 0.25; // grab, then throw
const W_LAND = 0.5;
const W_TRUE = 0.12; // upgraded: +12% (+2% per 100 AP) of the throw damage as true damage
const W_TRUE_AP = 0.02;
const E_BASE = [60, 95, 130, 165, 200];
const E_AP = 0.6;
const E_CD = [17, 16.5, 16, 15.5, 15];
const E_CAST = 0.25;
const E_TRAVEL = 0.15;
const E_STUN = 1.25;
const R_PER_SPHERE = [80, 120, 160];
const R_AP = 0.2;
const R_CD = [120, 100, 80];
const R_CAST = 0.25;
const R_TRAVEL = 0.4;
const R_SPACING = 0.08;
const R_MIN_SPHERES = 3;
const R_MAX_EXTRA = 4;
const R_EXECUTE = 0.15;
const R_Q_HASTE = 10; // per R rank, for Dark Sphere

/** Splinters: 5 per level after the first, plus those from damaging champions (option). */
export const splinters = (level: number, fromChampions: number) =>
  Math.min(MAX_SPLINTERS, SPLINTERS_PER_LEVEL * (level - 1) + Math.max(0, fromChampions));
const simSplinters = (sim: SimApi) => splinters(sim.level, sim.opt<number>(ID, 'champSplinters'));

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * s.total.ap;
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + W_AP * s.total.ap;
export const wTrue = (rank: number, s: StatSheet) => wDamage(rank, s) * (W_TRUE + (W_TRUE_AP * s.total.ap) / 100);
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_AP * s.total.ap;
const rSphere = (rank: number, s: StatSheet) => rankValue(R_PER_SPHERE, rank) + R_AP * s.total.ap;

/** Basic ability haste plus Unleashed Power's Dark Sphere haste. */
const qHaste = (s: StatSheet, rRank: number) => s.total.abilityHaste + s.total.basicAbilityHaste + R_Q_HASTE * rRank;
const qFactor = (sim: SimApi) => 100 / (100 + qHaste(sim.sheet, sim.rank('R')));

/**
 * Dark Spheres on the field (expiry times) and upgraded Dark Sphere charges.
 * ENGINE-GAP: no ammo system; charges are tracked here and the slot's cooldown set by hand. A
 * simulation that starts mid-combat (analytical DPS) starts with one charge.
 */
const st = simState((sim) => ({ spheres: [] as number[], charges: sim.t > 0 ? 1 : Q_CHARGES, rechargeAt: Infinity }));

function spheres(sim: SimApi) {
  const s = sim.state(st);
  s.spheres = s.spheres.filter((e) => e > sim.t + 1e-9);
  return s.spheres;
}

function updateCharges(sim: SimApi) {
  const s = sim.state(st);
  while (s.charges < Q_CHARGES && s.rechargeAt <= sim.t + 1e-9) {
    s.charges++;
    s.rechargeAt = s.charges < Q_CHARGES ? s.rechargeAt + Q_CD * qFactor(sim) : Infinity;
  }
  return s;
}

const splintersOf = (ctx: AnalyticContext) => splinters(ctx.level, ctx.opt<number>('champSplinters'));
/** Dark Spheres on the field at t: those cast in the last 6.6 s (Force of Will moves one, keeping the count). */
function spheresAt(w: AnalyticWindow, t?: number) {
  const qs = w.castTimes?.Q;
  if (!qs || t === undefined) return Math.min(R_MAX_EXTRA, (w.castsBySlot.Q ?? 0) * (Q_LAND + SPHERE_LIFE));
  return Math.min(R_MAX_EXTRA, qs.filter((q) => q + Q_LAND <= t && t < q + Q_LAND + SPHERE_LIFE).length);
}

const effect: Effect = {
  id: ID,
  name: 'Syndra',
  kind: 'kit',
  analytic: {},
  options: [
    {
      id: 'champSplinters',
      label: 'Splinters from damaging champions',
      type: 'number',
      default: 25,
      min: 0,
      max: 120,
      step: 1,
      affects: ['damage'],
      help: 'Added to 5 per level after the first (85 at 18). Upgrades at 40 (Q), 60 (W), 80 (E), 100 (R); +15% AP at 120.',
    },
  ],
  notes: [
    'Splinters gained during the fight are not added.',
    'Force of Will is one press: it grabs the oldest Dark Sphere (or a minion) and throws it.',
  ],
  hooks: {
    init(sim) {
      sim.state(st); // create the charge state at the simulation's start time
    },
  },
  modifiers(ctx) {
    if (splinters(ctx.level, ctx.opt<number>('champSplinters')) < MAX_SPLINTERS) return [];
    // "Increases her ability power by 15%". ENGINE-GAP: in game it adds to other AP multipliers
    // (Rabadon's: 1.45×), but kit modifiers can't see the items, so it multiplies (1.495×).
    return [{ stat: 'ap', op: 'mul', stage: 4, kind: 'kit', source: 'Transcendent', value: 1 + CAPSTONE_AP }];
  },
};

export const syndra: ChampionKit = {
  key: 'Syndra',
  effect,
  passive: {
    name: 'Transcendent',
    icon: kitIcon('Syndra', 'P'),
    describe(_sheet, level) {
      return [
        `Splinters from levels: ${fmt(SPLINTERS_PER_LEVEL * (level - 1))} (+ from damaging champions)`,
        'Upgrades: 40 Dark Sphere charge, 60 Force of Will true damage, 80 Scatter the Weak, 100 Unleashed Power execute, 120 +15% AP',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['Q', 'E', 'W', 'R', 'Q', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // Dark Sphere: "conjures a Dark Sphere that lands after 0.6 s, dealing 90–230 (+70% AP) magic
    // damage, and remains for 6 s. Transcendent (40): 2 charges." Unleashed Power gives Dark
    // Sphere 10/20/30 ability haste.
    Q: {
      slot: 'Q',
      name: 'Dark Sphere',
      icon: kitIcon('Syndra', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      // Base 7 s (the charge recharge when upgraded); with Unleashed Power's haste folded in.
      cooldown(_rank, sheet, sim) {
        if (!sheet || !sim) return Q_CD;
        const h = sheet.total.abilityHaste + sheet.total.basicAbilityHaste;
        return (Q_CD * (100 + h)) / (100 + qHaste(sheet, sim.rank('R')));
      },
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }),
        aoe: true,
        // Unleashed Power's ranks give Dark Sphere haste.
        cooldown: (_rank, ctx) => {
          const h = ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste;
          return (Q_CD * (100 + h)) / (100 + qHaste(ctx.sheet, ctx.rank('R')));
        },
        charges: Q_CHARGES,
      },
      canCast: (sim) => simSplinters(sim) < UP_Q || updateCharges(sim).charges > 0,
      cast(sim, rank) {
        if (simSplinters(sim) >= UP_Q) {
          const s = updateCharges(sim);
          s.charges = Math.max(0, s.charges - 1);
          if (s.rechargeAt === Infinity) s.rechargeAt = sim.t + Q_CD * qFactor(sim);
          const wait = s.charges > 0 ? Q_STATIC * qFactor(sim) : Math.max(Q_STATIC * qFactor(sim), s.rechargeAt - sim.t);
          sim.setCooldownRemaining('Q', wait);
        }
        // The sphere counts as on the field from the cast (R and E can use it while it forms).
        spheres(sim).push(sim.t + Q_LAND + SPHERE_LIFE);
        sim.schedule(Q_LAND, () => {
          if (sim.target.targetable) sim.deal(hit(ID, 'Q', 'Q · Dark Sphere', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}; the sphere stays ${SPHERE_LIFE} s`, 'Transcendent (40): 2 charges'];
      },
    },
    // Force of Will: "grabs a Dark Sphere or minion and throws it for 70–190 (+65% AP) magic
    // damage, slowing by 25%. Transcendent (60): +12% (+2% per 100 AP) of it as true damage."
    W: {
      slot: 'W',
      name: 'Force of Will',
      icon: kitIcon('Syndra', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_LOCKOUT,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'W · Force of Will', magic: wDamage(rank, ctx.sheet), aoe: true },
          { source: 'W · Force of Will (true)', true: splintersOf(ctx) >= UP_W ? wTrue(rank, ctx.sheet) : 0, aoe: true },
        ],
        cc: 1,
      },
      cast(sim, rank) {
        const field = spheres(sim);
        const grabbed = field.length > 0;
        if (grabbed) field.splice(field.indexOf(Math.min(...field)), 1);
        sim.schedule(W_LAND, () => {
          if (grabbed) spheres(sim).push(sim.t + SPHERE_LIFE);
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Force of Will', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe']));
          if (simSplinters(sim) >= UP_W) sim.deal(hit(ID, 'W', 'W · Force of Will (true)', 'true', wTrue(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 1.5);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}`, `Transcendent (60): +${fmt(wTrue(rank, sheet))} true damage`];
      },
    },
    // Scatter the Weak: "knocks back enemies and Dark Spheres, dealing 60–200 (+60% AP) magic
    // damage. Enemies hit by a sphere are stunned for 1.25 s."
    E: {
      slot: 'E',
      name: 'Scatter the Weak',
      icon: kitIcon('Syndra', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 2,
        immobilize: 2,
      },
      cast(sim, rank) {
        sim.schedule(E_CAST + E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Scatter the Weak', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('knockup', 0.25);
          if (spheres(sim).length > 0) sim.applyCC('stun', E_STUN);
          if (simSplinters(sim) >= UP_E) sim.applyCC('slow', 1.25);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}; ${E_STUN} s stun with a Dark Sphere`];
      },
    },
    // Unleashed Power: "conjures 3 spheres and grabs up to 4 more on the field, hurling them for
    // 80–160 (+20% AP) magic damage each. Transcendent (100): executes below 15% max health."
    R: {
      slot: 'R',
      name: 'Unleashed Power',
      icon: kitIcon('Syndra', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        // Three spheres plus those on the field; at 100 splinters it executes below 15%.
        damage: (rank, ctx, w) => {
          const t = w.castTimes?.R?.[0];
          const n = R_MIN_SPHERES + spheresAt(w, t);
          const exec = splintersOf(ctx) >= UP_R;
          let execute = 0;
          if (exec && t !== undefined) {
            const hp = ctx.targetHpAt(t + R_CAST + R_TRAVEL + n * R_SPACING);
            execute = hp <= R_EXECUTE ? hp * ctx.target.maxHealth : 0;
          } else if (exec) execute = (ctx.targetBelow(R_EXECUTE) * R_EXECUTE * ctx.target.maxHealth) / 2;
          return [
            { source: 'R · Unleashed Power', magic: n * rSphere(rank, ctx.sheet) },
            { source: 'R · Execute', true: execute },
          ];
        },
        hits: R_MIN_SPHERES + 1,
      },
      cast(sim, rank) {
        const field = spheres(sim);
        const n = R_MIN_SPHERES + Math.min(R_MAX_EXTRA, field.length);
        const execute = simSplinters(sim) >= UP_R;
        for (let i = 0; i < n; i++)
          sim.schedule(R_CAST + R_TRAVEL + i * R_SPACING, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'R', 'R · Unleashed Power', 'magic', rSphere(rank, sim.sheet)));
            if (i < n - 1) return;
            const t = sim.target;
            if (execute && t.hp > 0 && t.hp <= R_EXECUTE * t.maxHp) sim.deal(hit(ID, 'R', 'R · Execute', 'true', t.hp));
          });
        // The spheres stay on the field afterwards.
        const landed = sim.t + R_CAST + R_TRAVEL;
        sim.state(st).spheres = Array.from({ length: n }, () => landed + SPHERE_LIFE);
      },
      describe(rank, sheet) {
        const s = rSphere(rank, sheet);
        return [
          `Magic damage per sphere: ${fmt(s)}; ${fmt(R_MIN_SPHERES * s)} (3) to ${fmt((R_MIN_SPHERES + R_MAX_EXTRA) * s)} (7)`,
          `Dark Sphere ability haste: +${R_Q_HASTE * rank}. Transcendent (100): executes below 15% health.`,
        ];
      },
    },
  },
};
