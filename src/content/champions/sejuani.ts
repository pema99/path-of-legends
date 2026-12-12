/**
 * Sejuani — numbers from CommunityDragon game data (reference/kits/Sejuani.json, 16.24),
 * mechanics from the League Wiki.
 */
import { bonus, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Sejuani';

const FROST = 'sejuani.frost';
const FROST_MAX = 4;
const FROST_DURATION = 5;
const FROST_LOCK = 'sejuani.frostLock'; // no Frost for 8 s after it is consumed
const FROST_LOCK_DURATION = 8;
const FROZEN = 'sejuani.frozen'; // stunned by Sejuani: the next attack or ability shatters

const P_ARMOR = 10;
const P_RATIO = 0.75;
const P_SHATTER = 0.1;

const Q_BASE = [90, 140, 190, 240, 290];
const Q_AP = 0.75;
const Q_CD = [18, 16.5, 15, 13.5, 12];
const Q_DASH = 0.4; // ~400 units at 1000 speed before reaching the target (up to 0.625 s)

const W_BASE_1 = [5, 15, 25, 35, 45];
const W_BASE_2 = [5, 25, 45, 65, 85];
const W_AP_1 = 0.3;
const W_AP_2 = 0.6;
const W_HP_1 = 0.04;
const W_HP_2 = 0.08;
const W_CD = [9, 8, 7, 6, 5];
const W_CAST = 1;
const W_FIRST = 0.25;

const E_BASE = [55, 105, 155, 205, 255];
const E_AP = 0.7;
const E_CD = 1.5;
const E_CAST = 0.25;
const E_STUN = 1;

const R_BASE = [125, 150, 175];
const R_AP = 0.4;
// Empowered (past 425 units): "dealing increased magic damage ... instead": 200/300/400 (+80% AP)
// (wiki leveling2; game data EmpoweredBaseDamage and TotalDamageTooltip).
const R_BASE_EMPOWERED = [200, 300, 400];
const R_AP_EMPOWERED = 0.8;
const R_CD = [120, 105, 90];
const R_CAST = 0.25;
const R_TRAVEL = 0.4; // ~650 units at 1600 speed
const R_STUN = 1;
const R_STUN_EMPOWERED = 1.5;

export const shatterDamage = (sim: SimApi) => P_SHATTER * sim.target.maxHp;
const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * s.total.ap;
const w1 = (rank: number, s: StatSheet) => rankValue(W_BASE_1, rank) + W_AP_1 * s.total.ap + W_HP_1 * s.total.health;
const w2 = (rank: number, s: StatSheet) => rankValue(W_BASE_2, rank) + W_AP_2 * s.total.ap + W_HP_2 * s.total.health;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_AP * s.total.ap;
const rDamage = (rank: number, s: StatSheet, empowered: boolean) =>
  empowered ? rankValue(R_BASE_EMPOWERED, rank) + R_AP_EMPOWERED * s.total.ap : rankValue(R_BASE, rank) + R_AP * s.total.ap;

/** Fury of the North shatter: consumes the Frozen mark. */
function takeFrozen(sim: SimApi) {
  if (sim.target.getStacks(FROZEN) <= 0) return false;
  sim.target.clearStacks(FROZEN);
  return true;
}

function shatterOnAbility(sim: SimApi, slot: string) {
  if (takeFrozen(sim)) sim.deal(hit(ID, slot, 'P · Fury of the North', 'magic', shatterDamage(sim)));
}

function addFrost(sim: SimApi) {
  if (sim.target.getStacks(FROST_LOCK) > 0 || sim.target.getStacks(FROZEN) > 0) return;
  sim.target.addStacks(FROST, 1, FROST_MAX, FROST_DURATION);
}

/** Permafrost and Glacial Prison consume all Frost; the target can't gain Frost for 8 s. */
function consumeFrost(sim: SimApi) {
  if (sim.target.getStacks(FROST) <= 0) return;
  sim.target.clearStacks(FROST);
  sim.target.setStacks(FROST_LOCK, 1, FROST_LOCK_DURATION);
}

function stun(sim: SimApi, duration: number) {
  sim.applyCC('stun', duration);
  sim.target.setStacks(FROZEN, 1, duration);
}

/**
 * Frost along a combo: attacks and each Winter's Wrath swing add 1 (up to 4, 5 s); Permafrost
 * needs 4 and consumes them, as does Glacial Prison; consuming locks Frost for 8 s. Returns the
 * share of Permafrost casts with 4 Frost and the shatters (stuns followed by a hit).
 */
function frost(w: AnalyticWindow) {
  if (!w.castTimes) return { e: 1, shatters: (w.castsBySlot.E ?? 0) + (w.castsBySlot.R ?? 0) };
  // Ties: earlier casts land first.
  const ev: { t: number; s: string }[] = [];
  for (const t of w.castTimes.R ?? []) ev.push({ t: t + R_CAST + R_TRAVEL, s: 'R' });
  for (const t of w.castTimes.Q ?? []) ev.push({ t: t + Q_DASH, s: 'Q' });
  for (const t of w.castTimes.E ?? []) ev.push({ t: t + E_CAST, s: 'E' });
  for (const t of w.castTimes.W ?? []) ev.push({ t: t + W_FIRST, s: 'W' }, { t: t + W_CAST, s: 'W' });
  for (const t of w.autoTimes ?? []) ev.push({ t, s: 'AA' });
  ev.sort((a, b) => a.t - b.t);
  let stacks = 0;
  let until = -1;
  let lock = -1;
  let frozen = false;
  let ok = 0;
  let shatters = 0;
  const consume = (t: number) => {
    if (stacks > 0 && t <= until) lock = t + FROST_LOCK_DURATION;
    stacks = 0;
  };
  for (const e of ev) {
    if (e.t > until) stacks = 0;
    if (frozen && e.s !== 'E') {
      shatters++;
      frozen = false;
    }
    if (e.s === 'AA' || e.s === 'W') {
      if (e.t >= lock && !frozen) {
        stacks = Math.min(FROST_MAX, stacks + 1);
        until = e.t + FROST_DURATION;
      }
    } else if (e.s === 'E') {
      if (stacks >= FROST_MAX) {
        if (frozen) shatters++;
        ok++;
        consume(e.t);
        frozen = true;
      }
    } else if (e.s === 'R') {
      consume(e.t);
      frozen = true;
    }
  }
  return { e: ok / Math.max(1, w.castTimes.E?.length ?? 0), shatters };
}

const effect: Effect = {
  id: ID,
  name: 'Sejuani',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'P · Fury of the North', magic: frost(w).shatters * P_SHATTER * ctx.target.maxHealth }],
  },
  options: [
    {
      id: 'frostArmor',
      label: 'Frost Armor active (fight starts out of combat)',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: '10 + 75% bonus armor and MR; lasts 3 s after Sejuani starts taking damage.',
    },
    {
      id: 'rEmpowered',
      label: 'Glacial Prison thrown from 425+ units (1.5 s stun)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
  ],
  notes: [
    'Frost stacks come only from Sejuani (allied melee champions also apply them in game).',
    'Each Winter\'s Wrath swing and each attack applies 1 Frost.',
    'Glacial Prison\'s storm shatter skips the stunned target, so it is not counted.',
  ],
  hooks: {
    onAttack(sim, h) {
      if (takeFrozen(sim)) h.addOnHit(hit(ID, 'P', 'P · Fury of the North', 'magic', shatterDamage(sim), ['proc']));
      if (h.basic) addFrost(sim);
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('frostArmor')) return undefined;
    const armor = P_ARMOR + P_RATIO * bonus(ctx.sheet, 'armor');
    const mr = P_ARMOR + P_RATIO * bonus(ctx.sheet, 'mr');
    return { armor, mr, describe: () => [`Frost Armor: +${fmt(armor)} armor, +${fmt(mr)} MR`] };
  },
};

export const sejuani: ChampionKit = {
  key: 'Sejuani',
  effect,
  passive: {
    name: 'Fury of the North',
    icon: kitIcon('Sejuani', 'P'),
    describe(sheet) {
      return [
        `Frost Armor: +${fmt(P_ARMOR + P_RATIO * bonus(sheet, 'armor'))} armor, +${fmt(P_ARMOR + P_RATIO * bonus(sheet, 'mr'))} MR`,
        'Stunned enemies: the next attack or ability deals 10% of their max health as magic damage.',
      ];
    },
  },
  defaultMaxOrder: ['W', 'Q', 'E'],
  // R stuns (shattered by Q), then attacks and W build 4 Frost for E, whose stun the last attack shatters.
  defaultCombo: ['R', 'Q', 'AA', 'W', 'AA', 'E', 'AA'],
  defaultPriority: ['R', 'E', 'W', 'Q', 'AA'],
  abilities: {
    // "Sejuani charges forward, dealing 90–290 (+75% AP) magic damage and knocking enemies up."
    Q: {
      slot: 'Q',
      name: 'Arctic Assault',
      icon: kitIcon('Sejuani', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_DASH,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1, dash: 1 },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(Q_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Arctic Assault', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          shatterOnAbility(sim, 'Q');
          sim.applyCC('knockup', 0.5);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // "Sejuani swings twice over 1 s: 5–45 (+30% AP) (+4% max health), then 5–85 (+60% AP)
    // (+8% max health) physical damage. Applies Frost."
    W: {
      slot: 'W',
      name: "Winter's Wrath",
      icon: kitIcon('Sejuani', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: w1(rank, ctx.sheet) + w2(rank, ctx.sheet) }), aoe: true, hits: 2 },
      cast(sim, rank) {
        sim.schedule(W_FIRST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', "W · Winter's Wrath", 'physical', w1(rank, sim.sheet), ['ability', 'aoe']));
          shatterOnAbility(sim, 'W');
          addFrost(sim);
        });
        sim.schedule(W_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', "W · Winter's Wrath", 'physical', w2(rank, sim.sheet), ['ability', 'aoe']));
          shatterOnAbility(sim, 'W');
          addFrost(sim);
          sim.applyCC('slow', 0.25);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(w1(rank, sheet))} + ${fmt(w2(rank, sheet))} = ${fmt(w1(rank, sheet) + w2(rank, sheet))}`];
      },
    },
    // "Against an enemy with 4 Frost stacks: 55–255 (+70% AP) magic damage and a 1 s stun.
    // Consumes Frost; resets the attack timer."
    E: {
      slot: 'E',
      name: 'Permafrost',
      icon: kitIcon('Sejuani', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx, w) => ({ magic: frost(w).e * eDamage(rank, ctx.sheet) }),
        cc: 1,
        immobilize: 1,
        resets: 1,
        // Frost is locked for 8 s after it is consumed, then 4 hits (attacks, two per Winter's Wrath).
        period: (_rank, ctx, cd, w) => {
          const hits = (w ? w.autos / Math.max(1e-9, w.duration) : 1) + 2 / (rankValue(W_CD, Math.max(1, ctx.rank('W'))) * (100 / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste)));
          return Math.max(cd, FROST_LOCK_DURATION + E_CAST + FROST_MAX / hits);
        },
      },
      canCast: (sim) => sim.target.getStacks(FROST) >= FROST_MAX,
      cast(sim, rank) {
        sim.resetAttack();
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          consumeFrost(sim);
          sim.deal(hit(ID, 'E', 'E · Permafrost', 'magic', eDamage(rank, sim.sheet)));
          shatterOnAbility(sim, 'E');
          stun(sim, E_STUN);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}, 1 s stun`, 'Requires 4 Frost stacks.'];
      },
    },
    // "Bola: 125/150/175 (+40% AP) magic damage and a 1 s stun to the first champion hit
    // (1.5 s if it traveled 425+ units)." The storm (200–400 + 80% AP) excludes that champion.
    R: {
      slot: 'R',
      name: 'Glacial Prison',
      icon: kitIcon('Sejuani', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet, ctx.opt<boolean>('rEmpowered')) }),
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        sim.schedule(R_CAST + R_TRAVEL, () => {
          if (!sim.target.targetable) return;
          consumeFrost(sim);
          sim.deal(hit(ID, 'R', 'R · Glacial Prison', 'magic', rDamage(rank, sim.sheet, sim.opt<boolean>(ID, 'rEmpowered'))));
          shatterOnAbility(sim, 'R');
          stun(sim, sim.opt<boolean>(ID, 'rEmpowered') ? R_STUN_EMPOWERED : R_STUN);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet, false))} (empowered: ${fmt(rDamage(rank, sheet, true))}), 1–1.5 s stun`];
      },
    },
  },
};
