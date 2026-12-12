/**
 * Aurora — values from CommunityDragon game data (reference/kits/Aurora.json, 16.24), mechanics
 * from the League Wiki (V26.x).
 */
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Aurora';

// Spirit Abjuration
const ABJ = 'aurora.abjuration'; // stacks on the target
const ABJ_MAX = 3;
const ABJ_DURATION = 4;
const ABJ_HP = 0.01;
const ABJ_HP_PER_AP = 0.00027; // 2.7% max health per 100 AP

// Twofold Hex
const Q_BASE = [45, 70, 95, 120, 145];
const Q_AP = 0.4;
const Q_CD = [9, 8.5, 8, 7.5, 7];
const Q_CAST = 0.25;
const Q_TRAVEL = 0.45; // 1600 speed over ~700 units
const Q_MARK = 3.5;
const Q2_CAST = 0.25;
const Q2_TRAVEL = 0.35; // 2000 speed back to Aurora
const Q2_MISSING_HEALTH = 0.5; // +0.5% per 1% missing health (up to +50%)
const CURSE = 'aurora.curse';

// Across the Veil
const W_CD = [22, 21, 20, 19, 18];
const W_DASH = 0.4;

// The Weirding
const E_BASE = [80, 120, 160, 200, 240];
const E_AP = 0.7;
const E_CD = [15, 14, 13, 12, 11];
const E_CAST = 0.35;
const E_TRAVEL = 0.25;

// Between Worlds
const R_BASE = [175, 275, 375];
const R_AP = 0.7;
const R_CD = [140, 120, 100];
const R_LEAP = 0.25;
const R_SHOCKWAVE = 0.5; // released 425 units ahead, expanding over 0.75 s

/** Spirit Abjuration: 1% (+2.7% per 100 AP) of the target's max health. */
export const abjurationDamage = (sheet: StatSheet, maxHp: number) => (ABJ_HP + ABJ_HP_PER_AP * sheet.total.ap) * maxHp;
const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
/** Recast: Q damage, +0.5% per 1% of the target's missing health. */
export const q2Multiplier = (hp: number, maxHp: number) => 1 + Q2_MISSING_HEALTH * Math.min(1, Math.max(0, 1 - hp / maxHp));
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AP * sheet.total.ap;

/** Twofold Hex: has the current cast's return bolt already fired (recast or automatic)? */
const st = simState(() => ({ qGen: 0, returned: true }));

/** A hit applies a Spirit Abjuration stack; returns true when it is the third (detonation). */
function abjure(sim: SimApi): boolean {
  if (sim.target.addStacks(ABJ, 1, ABJ_MAX, ABJ_DURATION) < ABJ_MAX) return false;
  sim.target.clearStacks(ABJ);
  return true;
}

const abjurationHit = (sim: SimApi) =>
  hit(ID, 'P', 'Passive · Spirit Abjuration', 'magic', abjurationDamage(sim.sheet, sim.target.maxHp), ['proc']);

function returnBolt(sim: SimApi, rank: number) {
  if (!sim.target.targetable) return;
  const mult = q2Multiplier(sim.target.hp, sim.target.maxHp);
  sim.deal(hit(ID, 'Q', 'Q · Twofold Hex (return)', 'magic', qDamage(rank, sim.sheet) * mult));
}

/** Spirit Abjuration: every 3rd attack or ability hit. */
const abjProcs = (w: AnalyticWindow) => {
  const hits = w.autos + w.abilityHits;
  return w.fresh ? Math.floor(hits / ABJ_MAX) : hits / ABJ_MAX;
};

const effect: Effect = {
  id: ID,
  name: 'Aurora',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · Spirit Abjuration', magic: abjProcs(w) * abjurationDamage(ctx.sheet, ctx.target.maxHealth) }],
    restore: (ctx, w) => [{ type: 'heal', source: 'Passive · Spirit Abjuration', amount: abjProcs(w) * 4 * (2 + ctx.level + 0.02 * ctx.sheet.total.ap) }],
  },
  notes: ['Twofold Hex’s return bolt hits the target once (no extra bolts from other marked enemies).'],
  hooks: {
    onAttack(sim, h) {
      if (abjure(sim)) h.addOnHit(abjurationHit(sim));
    },
    onDamage(sim, dealt) {
      if (dealt.source === 'Passive · Spirit Abjuration')
        for (let i = 1; i <= 4; i++)
          sim.schedule(i, () => heal(sim, 'Aurora', 'P', 'Passive · Spirit Abjuration', 2 + sim.level + 0.02 * sim.sheet.total.ap), 'dot');
      // Each ability hit adds a stack (the detonation itself doesn't).
      if (dealt.effectId !== ID || dealt.slot === 'P' || !dealt.tags.includes('ability')) return;
      if (abjure(sim)) sim.deal(abjurationHit(sim));
    },
  },
};

export const aurora: ChampionKit = {
  key: 'Aurora',
  effect,
  passive: {
    name: 'Spirit Abjuration',
    icon: kitIcon('Aurora', 'P'),
    describe(sheet) {
      return [
        `Every 3rd attack or ability hit: ${fmt((ABJ_HP + ABJ_HP_PER_AP * sheet.total.ap) * 100, 2)}% of the target’s max health magic damage.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['Q', 'AA', 'R', 'E', 'Q', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'AA'],
  abilities: {
    /**
     * Twofold Hex: a bolt dealing 45–145 (+40% AP) magic damage and marking enemies for 3.5 s.
     * Recast (or automatically at the end of the mark): bolts return to Aurora, dealing 45–145
     * (+40% AP) magic damage, increased by 0.5% per 1% of the target's missing health.
     * Cooldown starts on cast.
     */
    Q: {
      slot: 'Q',
      name: 'Twofold Hex',
      icon: kitIcon('Aurora', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        // The bolt, and its return (stronger on a wounded target).
        damage: (rank, ctx) => [
          { source: 'Q · Twofold Hex', magic: qDamage(rank, ctx.sheet) },
          { source: 'Q · Twofold Hex (return)', magic: qDamage(rank, ctx.sheet) * (1 + Q2_MISSING_HEALTH * Math.min(1, 1 - ctx.targetHpEnd)) },
        ],
        hits: 2,
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const gen = ++s.qGen;
        s.returned = false;
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Twofold Hex', 'magic', qDamage(rank, sim.sheet)));
          sim.target.setDebuff(CURSE, Q_MARK);
          // Not recast: the bolts return on their own when the mark ends.
          sim.schedule(Q_MARK, () => {
            const now = sim.state(st);
            if (now.qGen !== gen || now.returned) return;
            now.returned = true;
            sim.schedule(Q2_TRAVEL, () => returnBolt(sim, rank));
          });
        });
      },
      recast: {
        window: Q_CAST + Q_TRAVEL + Q_MARK,
        canRecast: (sim) => sim.target.hasDebuff(CURSE) && !sim.state(st).returned,
        lockout: () => Q2_CAST,
        cast(sim, rank) {
          sim.state(st).returned = true;
          sim.schedule(Q2_CAST + Q2_TRAVEL, () => returnBolt(sim, rank));
        },
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet);
        return [
          `Bolt: ${fmt(d)} magic; return (recast): ${fmt(d)}–${fmt(d * (1 + Q2_MISSING_HEALTH))} by missing health`,
        ];
      },
    },
    /** Across the Veil: hop, become invisible and gain movement speed. No damage. */
    W: {
      slot: 'W',
      name: 'Across the Veil',
      icon: kitIcon('Aurora', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_DASH,
      analytic: { damage: () => ({}), hits: 0, dash: 1 },
      cast(sim) {
        sim.dash();
      },
      describe() {
        return ['Hop and turn invisible. No damage.'];
      },
    },
    /** The Weirding: a blast dealing 80–240 (+70% AP) magic damage and slowing 80%; Aurora hops back. */
    E: {
      slot: 'E',
      name: 'The Weirding',
      icon: kitIcon('Aurora', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, dash: 1, cc: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => sim.dash());
        sim.schedule(E_CAST + E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · The Weirding', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 1);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}`];
      },
    },
    /**
     * Between Worlds: Aurora leaps and releases a shockwave dealing 175/275/375 (+70% AP) magic
     * damage and slowing by 30%; the rift that follows only slows.
     * (Game data's ExitBaseDamage / StunDuration values are unused per the wiki.)
     */
    R: {
      slot: 'R',
      name: 'Between Worlds',
      icon: kitIcon('Aurora', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_LEAP,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true, dash: 1, cc: 1 },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(R_SHOCKWAVE, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Between Worlds', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 2);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}`];
      },
    },
  },
};
