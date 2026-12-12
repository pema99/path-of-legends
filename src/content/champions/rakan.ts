/**
 * Rakan — numbers from CommunityDragon game data (reference/kits/Rakan.json, 16.24),
 * mechanics from the League Wiki.
 */
import type { AnalyticWindow, ChampionKit, Effect, StatSheet } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon, shield } from './shared';

const ID = 'kit:Rakan';

const P_AP = 0.95;

const Q_BASE = [70, 115, 160, 205, 250];
const Q_AP = 0.7;
const Q_CD = [11, 10, 9, 8, 7];
const Q_CAST = 0.25;
const Q_HIT = 0.55; // cast + travel at 1850 speed

const W_BASE = [70, 120, 170, 220, 270];
const W_AP = 0.8;
const W_CD = [14, 13, 12, 11, 10];
const W_HIT = 0.7; // dash (650 units at 1700) + 0.35 s delay on arrival
const W_LOCKOUT = 0.75;
const W_KNOCKUP = 1;

// Battle Dance: Data Dragon lists 0; the game data's Cooldown value is 20–12 (matches the wiki).
const E_CD = [20, 18, 16, 14, 12];
const E_SHIELD = [50, 75, 100, 125, 150];
const E_AP = 0.7;

const R_BASE = [100, 200, 300];
const R_AP = 0.5;
const R_CD = [130, 110, 90];
const R_CAST = 0.5; // time to reach and touch the target (R itself has no cast time)
const R_CHARM = [1, 1.25, 1.5];

/** Fey Feathers shield: 30 → 225 by level (linear), + 95% AP. */
export const featherShield = (sheet: StatSheet) => byLevel(30, 225, sheet.level) + P_AP * sheet.total.ap;

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + W_AP * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AP * sheet.total.ap;

/** Fey Feathers: a shield at the start of the fight and then every 40 s (less with levels). */
const feathers = (level: number, w: AnalyticWindow) => {
  const cd = 40 - 1.5 * (Math.min(18, level) - 1);
  return w.fresh ? 1 + Math.floor(w.duration / cd) : w.duration / cd;
};

const effect: Effect = {
  id: ID,
  name: 'Rakan',
  kind: 'kit',
  analytic: {
    restore: (ctx, w) => [{ type: 'shield', source: 'P · Fey Feathers', amount: feathers(ctx.level, w) * featherShield(ctx.sheet) }],
  },
  hooks: {
    init(sim) {
      const cd = 40 - 1.5 * (Math.min(18, sim.level) - 1);
      const tick = () => {
        shield(sim, 'Rakan', 'P', 'P · Fey Feathers', featherShield(sim.sheet));
        sim.schedule(cd, tick, 'periodic');
      };
      tick();
    },
  },
  options: [
    {
      id: 'feathers',
      label: 'Fey Feathers shield up',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  defense(ctx) {
    if (!ctx.opt<boolean>('feathers')) return undefined;
    const shield = featherShield(ctx.sheet);
    return { shield, describe: () => [`Fey Feathers: ${fmt(shield)} shield`] };
  },
};

export const rakan: ChampionKit = {
  key: 'Rakan',
  effect,
  passive: {
    name: 'Fey Feathers',
    icon: kitIcon('Rakan', 'P'),
    describe(sheet) {
      return [`Periodic shield: ${fmt(featherShield(sheet))} (30–225 by level + 95% AP)`];
    },
  },
  defaultMaxOrder: ['W', 'E', 'Q'],
  defaultCombo: ['R', 'W', 'Q', 'AA', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'AA'],
  abilities: {
    // "Flings a feather dealing 70–250 (+70% AP) magic damage to the first enemy hit."
    Q: {
      slot: 'Q',
      name: 'Gleaming Quill',
      icon: kitIcon('Rakan', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }),
        restore: (_rank, ctx) => {
          const amount = byLevel(40, 210, ctx.level) + 0.55 * ctx.sheet.total.ap;
          return [
            { type: 'heal', amount },
            { type: 'heal', amount, ally: true },
          ];
        },
      },
      cast(sim, rank) {
        sim.schedule(Q_HIT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Gleaming Quill', 'magic', qDamage(rank, sim.sheet)));
          sim.schedule(3, () => {
            const amount = byLevel(40, 210, sim.level) + 0.55 * sim.sheet.total.ap;
            heal(sim, 'Rakan', 'Q', 'Q · Gleaming Quill', amount);
            heal(sim, 'Rakan', 'Q', 'Q · Gleaming Quill', amount, { ally: true });
          });
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // "Dashes to a location; after 0.35 s deals 70–270 (+80% AP) magic damage to nearby enemies and
    // knocks them up for 1 s."
    W: {
      slot: 'W',
      name: 'Grand Entrance',
      icon: kitIcon('Rakan', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_LOCKOUT,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1, dash: 1 },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(W_HIT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Grand Entrance', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('knockup', W_KNOCKUP);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}; knocks up for 1 s`];
      },
    },
    // "Shields an allied champion for 50–150 (+70% AP) and dashes to them; recastable within 5 s."
    E: {
      slot: 'E',
      name: 'Battle Dance',
      icon: kitIcon('Rakan', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [{ type: 'shield', amount: rankValue(E_SHIELD, rank) + E_AP * ctx.sheet.total.ap, ally: true }],
      },
      cast(sim, rank) {
        shield(sim, 'Rakan', 'E', 'E · Battle Dance', rankValue(E_SHIELD, rank) + E_AP * sim.sheet.total.ap, { ally: true });
      },
      describe(rank, sheet) {
        return [`Ally shield: ${fmt(rankValue(E_SHIELD, rank) + E_AP * sheet.total.ap)} (allies only)`];
      },
    },
    // "Rakan gains movement speed for 4 s; enemies he touches take 100/200/300 (+50% AP) magic
    // damage and are charmed for 1/1.25/1.5 s, once per enemy."
    R: {
      slot: 'R',
      name: 'The Quickness',
      icon: kitIcon('Rakan', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0, // no cast time: W and E can follow at once
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · The Quickness', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('charm', rankValue(R_CHARM, rank));
        });
      },
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1, dash: 1 },
      describe(rank, sheet) {
        return [`Magic damage on touch: ${fmt(rDamage(rank, sheet))}; charms for ${rankValue(R_CHARM, rank)} s`];
      },
    },
  },
};
