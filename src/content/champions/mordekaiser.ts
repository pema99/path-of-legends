/**
 * Mordekaiser — values from CommunityDragon game data (reference/kits/Mordekaiser.json, 16.24),
 * mechanics from the League Wiki (V26.24).
 */
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Mordekaiser';

// Darkness Rise
const P_STACKS = 3;
const P_STACK_DURATION = 4;
const P_AURA_TICK = 0.25; // in game 0.125 s; same damage per second
const P_ONHIT_AP = 0.4;

const Q_BASE = [80, 115, 150, 185, 220];
const Q_CD = [8, 7, 6, 5, 4];
const Q_ISOLATED = [1.3, 1.35, 1.4, 1.45, 1.5];
const Q_CAST = 0.5;

const W_CD = [12, 11, 10, 9, 8];
const W_MIN = 5; // % max health while off cooldown
const W_MAX = 30;

const E_BASE = [60, 80, 100, 120, 140];
// Data Dragon / wiki; the game data spell still lists 18–10.
const E_CD = [16, 14, 12, 10, 8];
const E_PEN = [5, 7.5, 10, 12.5, 15];
const E_CAST = 0.25;
const E_DELAY = 0.5;

const R_CD = [120, 110, 100];
const R_CAST = 0.5;
const R_DURATION = 7;
const R_STEAL = 0.1;
const R_DEBUFF = 'morde.realm';

/** Darkness Rise aura per second: 5 (+30% AP) + 1–5% (by level) of the target's max health. */
export const auraPerSecond = (s: StatSheet, maxHp: number) => 5 + 0.3 * s.total.ap + (byLevel(1, 5, s.level) / 100) * maxHp;
/** Obliterate before the isolation bonus: + 7 per level from level 10 (CDragon levelBreakpoints). */
export const qDamage = (rank: number, s: StatSheet) =>
  rankValue(Q_BASE, rank) + 7 * Math.max(0, s.level - 9) + 1.2 * bonus(s, 'ad') + 0.7 * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + 0.45 * s.total.ap;

/** Darkness Rise stacks and when the last one was gained. */
const st = simState(() => ({ stacks: 0, lastHit: -Infinity }));

const darknessRise = (sim: SimApi) => {
  const s = sim.state(st);
  return s.stacks >= P_STACKS && sim.t - s.lastHit <= P_STACK_DURATION + 1e-9;
};

/** A basic attack or basic ability hit the target: one stack (refreshing all). */
function addStack(sim: SimApi) {
  const s = sim.state(st);
  if (sim.t - s.lastHit > P_STACK_DURATION + 1e-9) s.stacks = 0;
  s.stacks = Math.min(P_STACKS, s.stacks + 1);
  s.lastHit = sim.t;
}

/** Darkness Rise is up after 3 hits (attacks, Obliterate, Death's Grasp) within 4 s, while they keep coming. */
function auraTime(w: AnalyticWindow) {
  if (w.castTimes) {
    const hits = [...(w.autoTimes ?? []), ...(w.castTimes.Q ?? []).map((t) => t + Q_CAST), ...(w.castTimes.E ?? []).map((t) => t + E_CAST + E_DELAY)].sort((a, b) => a - b);
    if (hits.length < P_STACKS) return 0;
    // It ticks until the combo ends (as long as hits keep coming within 4 s).
    return Math.max(0, Math.min(w.duration, hits[hits.length - 1] + P_STACK_DURATION) - hits[P_STACKS - 1]);
  }
  const rate = (w.autos + (w.castsBySlot.Q ?? 0) + (w.castsBySlot.E ?? 0)) / w.duration;
  return w.duration * Math.min(1, (rate * P_STACK_DURATION) / P_STACKS);
}

const effect: Effect = {
  id: ID,
  name: 'Mordekaiser',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [
      { source: 'Passive · Darkness Rise on-hit', magic: w.autos * P_ONHIT_AP * ctx.sheet.total.ap, onHit: true },
      { source: 'Passive · Darkness Rise aura', magic: auraTime(w) * auraPerSecond(ctx.sheet, ctx.target.maxHealth), aoe: true },
    ],
    // Realm of Death: the target loses 10% of its resistances.
    shred: (_ctx, _type, w) => ({ pct: R_STEAL * Math.min(1, ((w.castsBySlot.R ?? 0) * R_DURATION) / Math.max(1e-9, w.duration)) }),
  },
  options: [
    {
      id: 'qIsolated',
      label: 'Obliterate hits only the target (isolation bonus)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'wShield',
      label: 'Indestructible shield in eHP (% max health)',
      type: 'number',
      default: 15,
      min: 0,
      max: W_MAX,
      step: 1,
      affects: ['ehp'],
      help: 'Stored from damage dealt and taken: at least 5% while W is ready, up to 30% of max health.',
    },
  ],
  notes: [
    'Realm of Death: only the target’s 10% armor and MR loss counts (stolen stats are ignored).',
    'Darkness Rise aura ticks every 0.25 s (0.125 s in game; same damage per second).',
  ],
  modifiers(ctx) {
    const r = ctx.rank('E');
    return r > 0 ? [{ stat: 'magicPenPct', op: 'add', value: rankValue(E_PEN, r), kind: 'kit', source: 'Death’s Grasp' }] : [];
  },
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      // The 40% AP on-hit is its own innate, always on (not only while Darkness Rise is active).
      h.addOnHit(hit(ID, 'P', 'Passive · Darkness Rise on-hit', 'magic', P_ONHIT_AP * sim.sheet.total.ap, ['onHit']));
      addStack(sim);
    },
    periodic: {
      interval: P_AURA_TICK,
      fn(sim) {
        if (!darknessRise(sim) || !sim.target.targetable) return;
        sim.deal(hit(ID, 'P', 'Passive · Darkness Rise aura', 'magic', P_AURA_TICK * auraPerSecond(sim.sheet, sim.target.maxHp), ['ability', 'dot', 'aoe']));
      },
    },
    resistReduction(sim) {
      return sim.target.hasDebuff(R_DEBUFF) ? { pct: R_STEAL } : undefined;
    },
  },
  defense(ctx) {
    if (ctx.rank('W') <= 0) return undefined;
    const pct = Math.max(0, Math.min(W_MAX, ctx.opt<number>('wShield')));
    if (!pct) return undefined;
    const shield = (pct / 100) * ctx.sheet.total.health;
    return { shield, describe: () => [`Indestructible: ${fmt(pct)}% max health shield = ${fmt(shield)}`] };
  },
};

export const mordekaiser: ChampionKit = {
  key: 'Mordekaiser',
  effect,
  passive: {
    name: 'Darkness Rise',
    icon: kitIcon('Mordekaiser', 'P'),
    describe(sheet) {
      return [
        `After 3 attacks or ability hits (4 s each): aura of 5 (+30% AP) + ${fmt(byLevel(1, 5, sheet.level), 2)}% max health magic damage per second`,
        `and +${fmt(P_ONHIT_AP * sheet.total.ap)} magic damage on-hit (40% AP)`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'Q', 'AA', 'R', 'AA', 'Q', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'AA', 'W'],
  abilities: {
    // Obliterate: "Mordekaiser smashes his mace after 0.5 s, dealing 80–220 (+0–63 by level)
    // (+120% bonus AD)(+70% AP) magic damage, increased by 30–50% if it hits only one enemy."
    // The wiki page text says 0–77 by level; its data template and the game data give +7 per
    // level from level 10 (63 at 18), used here.
    Q: {
      slot: 'Q',
      name: 'Obliterate',
      icon: kitIcon('Mordekaiser', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) * (ctx.opt<boolean>('qIsolated') ? rankValue(Q_ISOLATED, rank) : 1) }),
        aoe: true,
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          const iso = sim.opt<boolean>(ID, 'qIsolated') ? rankValue(Q_ISOLATED, rank) : 1;
          sim.deal(hit(ID, 'Q', 'Q · Obliterate', 'magic', qDamage(rank, sim.sheet) * iso, ['ability', 'aoe']));
          addStack(sim);
        });
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet);
        return [`Magic damage: ${fmt(d)} (${fmt(d * rankValue(Q_ISOLATED, rank))} on a single enemy)`];
      },
    },
    // Indestructible: "Stores 45% of damage dealt and 7.5% of damage taken as potential shield
    // (5–30% max health). Active: gain it as a shield for 4 s; recast to heal." eHP only.
    W: {
      slot: 'W',
      name: 'Indestructible',
      icon: kitIcon('Mordekaiser', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (_rank, ctx) => {
          const pct = Math.max(W_MIN, Math.min(W_MAX, ctx.opt<number>('wShield')));
          return [{ type: 'shield', amount: (pct / 100) * ctx.sheet.total.health, inEhp: ctx.opt<number>('wShield') > 0 }];
        },
      },
      cast(sim) {
        const pct = Math.max(W_MIN, Math.min(W_MAX, sim.opt<number>(ID, 'wShield')));
        shield(sim, 'Mordekaiser', 'W', 'W · Indestructible', (pct / 100) * sim.sheet.total.health, { inEhp: sim.opt<number>(ID, 'wShield') > 0 });
      },
      describe(_rank, sheet) {
        return [`Shield: ${fmt((W_MIN / 100) * sheet.total.health)}–${fmt((W_MAX / 100) * sheet.total.health)} (5–30% max health)`];
      },
    },
    // Death's Grasp: "Passive: 5–15% magic penetration. Active: after a 0.25 s cast and 0.5 s
    // delay, deals 60–140 (+45% AP) magic damage and pulls enemies hit."
    E: {
      slot: 'E',
      name: 'Death’s Grasp',
      icon: kitIcon('Mordekaiser', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST + E_DELAY, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Death’s Grasp', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('knockup', 0.25); // the pull is a displacement
          addStack(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}; passive ${fmt(rankValue(E_PEN, rank), 1)}% magic penetration`];
      },
    },
    // Realm of Death: "After 0.5 s, banishes Mordekaiser and the target to the Death Realm for 7 s
    // and steals 10% of its AP, attack speed, max health, armor, MR and AD."
    R: {
      slot: 'R',
      name: 'Realm of Death',
      icon: kitIcon('Mordekaiser', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim) {
        sim.schedule(R_CAST, () => sim.target.setDebuff(R_DEBUFF, R_DURATION));
      },
      describe() {
        return ['7 s duel: the target loses 10% armor and magic resist (stolen by Mordekaiser).'];
      },
    },
  },
};
