/**
 * Soraka — values from CommunityDragon soraka.bin.json (reference/kits/Soraka.json, 16.24),
 * mechanics from the League Wiki.
 */
import type { AnalyticContext, ChampionKit, Effect, StatSheet } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Soraka';

const Q_BASE = [85, 120, 155, 190, 225];
const Q_AP = 0.35;
const Q_CD = [8, 7, 6, 5, 4];
const Q_CAST = 0.25;
const Q_IMPACT = 0.5; // the star lands 0.25–1 s after the cast, by range: a mid-range cast
const W_CD = [6, 5, 4, 3, 2];
const W_HEAL = [90, 110, 130, 150, 170];
const E_BASE = [70, 95, 120, 145, 170];
const E_AP = 0.4;
const E_CD = [20, 19, 18, 17, 16];
const E_CAST = 0.25;
const E_DELAY = 1.5; // the zone erupts 1.5 s after it is created
const E_ROOT = [1, 1.25, 1.5, 1.75, 2];
const R_CD = [150, 135, 120];
const R_HEAL = [150, 250, 350];

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_AP * s.total.ap;

const eRootOf = (ctx: AnalyticContext) => ctx.opt<boolean>('eRoot');

const effect: Effect = {
  id: ID,
  name: 'Soraka',
  kind: 'kit',
  options: [
    {
      id: 'eRoot',
      label: 'Target still in Equinox when it erupts (second hit + root)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
  ],
  notes: ['Starcall lands 0.5 s after its cast time (0.25–1 s in game, by range).'],
};

export const soraka: ChampionKit = {
  key: 'Soraka',
  effect,
  passive: {
    name: 'Salvation',
    icon: kitIcon('Soraka', 'P'),
    describe() {
      return ['90% bonus movement speed towards nearby allies below 40% health.'];
    },
  },
  defaultMaxOrder: ['W', 'Q', 'E'],
  defaultCombo: ['Q', 'E', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'AA', 'W'],
  abilities: {
    // Starcall: "a star falls at the target location after 0.25–1 s, dealing 85–225 (+35% AP)
    // magic damage and slowing by 30% for 1.5 s."
    Q: {
      slot: 'Q',
      name: 'Starcall',
      icon: kitIcon('Soraka', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
        restore: (rank, ctx) => [{ type: 'heal', amount: [60, 75, 90, 105, 120][rank - 1] + 0.3 * ctx.sheet.total.ap }],
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_IMPACT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Starcall', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 1.5);
          const hot = [60, 75, 90, 105, 120][rank - 1] + 0.3 * sim.sheet.total.ap;
          for (let i = 1; i <= 5; i++) sim.schedule(i * 0.5, () => heal(sim, 'Soraka', 'Q', 'Q · Starcall', hot / 5), 'dot');
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}, 30% slow for 1.5 s`];
      },
    },
    // Astral Infusion: "sacrifices 10% max health to heal an ally for 90–170 (+50% AP)." Ally-only.
    W: {
      slot: 'W',
      name: 'Astral Infusion',
      icon: kitIcon('Soraka', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0.25,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [{ type: 'heal', amount: rankValue(W_HEAL, rank) + 0.5 * ctx.sheet.total.ap, ally: true }],
      },
      cast(sim, rank) {
        heal(sim, 'Soraka', 'W', 'W · Astral Infusion', rankValue(W_HEAL, rank) + 0.5 * sim.sheet.total.ap, { ally: true });
      },
      describe(rank, sheet) {
        return [`Heals an ally for ${fmt(rankValue(W_HEAL, rank) + 0.5 * sheet.total.ap)} (ally only)`];
      },
    },
    // Equinox: "deals 70–170 (+40% AP) magic damage to enemy champions in the zone on cast and
    // silences them; after 1.5 s it erupts, dealing the same damage again and rooting for 1–2 s."
    E: {
      slot: 'E',
      name: 'Equinox',
      icon: kitIcon('Soraka', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: (eRootOf(ctx) ? 2 : 1) * eDamage(rank, ctx.sheet) }),
        aoe: true,
        hits: (_rank, ctx) => (eRootOf(ctx) ? 2 : 1),
        cc: 2,
        immobilize: 1,
      },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Equinox', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('silence', E_DELAY);
          if (!sim.opt<boolean>(ID, 'eRoot')) return;
          sim.schedule(E_DELAY, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'E', 'E · Equinox eruption', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
            sim.applyCC('root', rankValue(E_ROOT, rank));
          });
        });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(eDamage(rank, sheet))} on cast + ${fmt(eDamage(rank, sheet))} on eruption`,
          `Silence 1.5 s, then root ${fmt(rankValue(E_ROOT, rank), 2)} s`,
        ];
      },
    },
    // Wish: "restores 150–350 (+50% AP) health to all allied champions." Healing only.
    R: {
      slot: 'R',
      name: 'Wish',
      icon: kitIcon('Soraka', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0.25,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => {
          const amount = rankValue(R_HEAL, rank) + 0.5 * ctx.sheet.total.ap;
          return [
            { type: 'heal', amount },
            { type: 'heal', amount, ally: true },
          ];
        },
      },
      cast(sim, rank) {
        const amount = rankValue(R_HEAL, rank) + 0.5 * sim.sheet.total.ap;
        heal(sim, 'Soraka', 'R', 'R · Wish', amount);
        heal(sim, 'Soraka', 'R', 'R · Wish', amount, { ally: true });
      },
      describe(rank, sheet) {
        return [`Heals all allies for ${fmt(rankValue(R_HEAL, rank) + 0.5 * sheet.total.ap)} (×1.5 below 40% health)`];
      },
    },
  },
};
