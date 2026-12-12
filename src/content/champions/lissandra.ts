/**
 * Lissandra — numbers from CommunityDragon game data (reference/kits/Lissandra.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Lissandra/*).
 */
import type { AnalyticContext, ChampionKit, Effect, StatSheet } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Lissandra';

const Q_BASE = [80, 115, 150, 185, 220];
const Q_CD = [7, 6, 5, 4, 3];
const Q_CAST = 0.25;
const Q_SLOW = 1.5;

const W_BASE = [70, 105, 140, 175, 210];
const W_CD = [10, 9.5, 9, 8.5, 8];
const W_ROOT = [1.25, 1.35, 1.45, 1.55, 1.65];

const E_BASE = [70, 105, 140, 175, 210];
const E_CD = [24, 21, 18, 15, 12];
const E_CAST = 0.25;
const E_TRAVEL = 0.4; // claw reaching a target ~500 units away (1200 → 640 speed)
const E_CLAW = 1.25; // claw lifetime: the recast window

const R_BASE = [150, 250, 350];
const R_CD = [120, 100, 80];
const R_CAST = 0.375; // enemy cast
const R_STUN = 1.5;

/** Frozen Thrall shatter: 120 at level 1, +20 per level to 12, then +30 per level (+50% AP). */
export const thrallDamage = (sheet: StatSheet) => {
  const l = Math.min(18, sheet.level);
  return 120 + 20 * (Math.min(l, 12) - 1) + 30 * Math.max(0, l - 12) + 0.5 * sheet.total.ap;
};
const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + 0.75 * sheet.total.ap;
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + 0.7 * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + 0.6 * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + 0.75 * sheet.total.ap;

const selfTomb = (ctx: AnalyticContext) => ctx.opt<boolean>('rSelf');

const effect: Effect = {
  id: ID,
  name: 'Lissandra',
  kind: 'kit',
  options: [{ id: 'rSelf', label: 'Frozen Tomb on herself (heals, no damage)', type: 'boolean', default: false, affects: ['damage'] }],
  notes: ['Glacial Path’s claw always passes through the target (0.4 s after the cast), even if recast early.'],
};

export const lissandra: ChampionKit = {
  key: 'Lissandra',
  effect,
  passive: {
    name: 'Iceborn Subjugation',
    icon: kitIcon('Lissandra', 'P'),
    describe(sheet) {
      return [
        `Enemy champions dying nearby become Frozen Thralls that shatter for ${fmt(thrallDamage(sheet))} magic damage to other enemies.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['E', 'E', 'W', 'R', 'Q', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Launches a shard of ice dealing 80–220 (+75% AP) magic damage and slowing for 1.5 s."
    Q: {
      slot: 'Q',
      name: 'Ice Shard',
      icon: kitIcon('Lissandra', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Ice Shard', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', Q_SLOW);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // "Freezes nearby enemies, dealing 70–210 (+70% AP) magic damage and rooting them for
    // 1.25–1.65 s." No cast time.
    W: {
      slot: 'W',
      name: 'Ring of Frost',
      icon: kitIcon('Lissandra', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.deal(hit(ID, 'W', 'W · Ring of Frost', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe']));
        sim.applyCC('root', rankValue(W_ROOT, rank));
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}, root ${fmt(rankValue(W_ROOT, rank), 2)} s`];
      },
    },
    // "Sends a claw of ice dealing 70–210 (+60% AP) magic damage to enemies it passes through.
    // Recast: Lissandra blinks to the claw's location."
    E: {
      slot: 'E',
      name: 'Glacial Path',
      icon: kitIcon('Lissandra', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, dash: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST + E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Glacial Path', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      recast: {
        window: E_CAST + E_CLAW,
        cast(sim) {
          sim.dash();
        },
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}; recast to blink to the claw`];
      },
    },
    // "Enemy cast: stuns the target for 1.5 s. Dark ice then spreads from the target, dealing
    // 150/250/350 (+75% AP) magic damage." Self cast (stasis, healing) isn't modelled for damage.
    R: {
      slot: 'R',
      name: 'Frozen Tomb',
      icon: kitIcon('Lissandra', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: selfTomb(ctx) ? 0 : rDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
        lockout: (_rank, ctx) => (selfTomb(ctx) ? 2.5 : R_CAST),
        restore: (rank, ctx) =>
          selfTomb(ctx)
            ? [{ type: 'heal', amount: ([100, 150, 200][rank - 1] + 0.55 * ctx.sheet.total.ap) * (2 - ctx.setting<number>('selfHealthPct') / 100) }]
            : [],
      },
      cast(sim, rank) {
        if (sim.opt<boolean>(ID, 'rSelf')) {
          sim.blockAttacks(2.5);
          const missing = 1 - sim.setting<number>('selfHealthPct') / 100;
          heal(sim, 'Lissandra', 'R', 'R · Frozen Tomb', ([100, 150, 200][rank - 1] + 0.55 * sim.sheet.total.ap) * (1 + missing));
          return;
        }
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.applyCC('stun', R_STUN);
          sim.deal(hit(ID, 'R', 'R · Frozen Tomb', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}, stun ${R_STUN} s`];
      },
    },
  },
};
