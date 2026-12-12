/**
 * Orianna — numbers from CommunityDragon game data (reference/kits/Orianna.json, 16.24),
 * mechanics from the League Wiki.
 */
import { stacksOf } from '../../engine/analytic';
import type { AnalyticWindow, ChampionKit, Effect, StatSheet } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Orianna';

const P_AP = 0.15;
const P_STACK = 0.15; // +15% per Clockwork Winding stack
const P_MAX = 2;
const P_DURATION = 4;
const P_STACKS = 'orianna.windup';

const Q_BASE = [60, 90, 120, 150, 180];
const Q_AP = 0.6;
const Q_CD = [7, 6, 5, 4, 3];
const Q_TRAVEL = 0.4; // ~550 units at 1400 speed

const W_BASE = [70, 110, 150, 190, 230];
const W_AP = 0.85;
const W_CD = 7;

const E_DMG = [60, 90, 120, 150, 180];
const E_DMG_AP = 0.3;
const E_SHIELD = [55, 90, 125, 160, 195];
const E_SHIELD_AP = 0.45;
const E_RESISTS = [6, 12, 18, 24, 30];
const E_CD = 9;
const E_TRAVEL = 0.3;

const R_BASE = [225, 350, 475];
const R_AP = 1.1;
const R_CD = [110, 95, 80];
const R_CAST = 0.5;
const R_STUN = 0.75;

/** Clockwork Windup on-hit at 0 stacks: 10 → 50 (linear by level) + 15% AP. */
export const windup = (sheet: StatSheet, level: number) => byLevel(10, 50, level) + P_AP * sheet.total.ap;

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + W_AP * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_DMG, rank) + E_DMG_AP * sheet.total.ap;
const eShield = (rank: number, sheet: StatSheet) => rankValue(E_SHIELD, rank) + E_SHIELD_AP * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AP * sheet.total.ap;

/** Clockwork Windup: consecutive attacks on the target deal 15% more each (up to 2 stacks, 4 s). */
const windupStacks = (w: AnalyticWindow) => stacksOf(w.autos, w, P_DURATION, P_MAX);

const effect: Effect = {
  id: ID,
  name: 'Orianna',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · Clockwork Windup', magic: w.autos * windup(ctx.sheet, ctx.level) * (1 + P_STACK * windupStacks(w)), onHit: true }],
  },
  options: [
    {
      id: 'eHits',
      label: 'Command: Protect’s ball passes through the target',
      type: 'boolean',
      default: false,
      affects: ['damage'],
    },
    {
      id: 'ballOnSelf',
      label: 'Ball on Orianna in eHP',
      type: 'select',
      default: 'shield',
      choices: [
        { value: 'off', label: 'Not counted' },
        { value: 'resists', label: 'Ball resists only' },
        { value: 'shield', label: 'Command: Protect on self (shield + resists)' },
      ],
      affects: ['ehp'],
      help: 'The ball grants 6–30 armor and MR to the champion it is attached to.',
    },
  ],
  notes: ['The ball is assumed to be on the target for Dissonance and Shockwave.'],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      const stacks = sim.target.getStacks(P_STACKS);
      h.addOnHit(
        hit(ID, 'P', 'Passive · Clockwork Windup', 'magic', windup(sim.sheet, sim.level) * (1 + P_STACK * stacks), ['onHit']),
      );
      sim.target.addStacks(P_STACKS, 1, P_MAX, P_DURATION);
    },
  },
  defense(ctx) {
    const mode = ctx.opt<string>('ballOnSelf');
    const rank = ctx.rank('E');
    if (mode === 'off' || rank <= 0) return undefined;
    const res = rankValue(E_RESISTS, rank);
    const shield = mode === 'shield' ? eShield(rank, ctx.sheet) : 0;
    return {
      armor: res,
      mr: res,
      shield,
      describe: () => [`The Ball: +${fmt(res)} armor and MR` + (shield ? `, Command: Protect shield ${fmt(shield)}` : '')],
    };
  },
};

export const orianna: ChampionKit = {
  key: 'Orianna',
  effect,
  passive: {
    name: 'Clockwork Windup',
    icon: kitIcon('Orianna', 'P'),
    describe(sheet, level) {
      const d = windup(sheet, level);
      return [
        `On-hit magic damage: ${fmt(d)}, +15% per consecutive attack on the same target (max ${fmt(d * (1 + P_STACK * P_MAX))})`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['Q', 'W', 'AA', 'R', 'AA', 'Q', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'AA'],
  abilities: {
    // "The Ball flies to a location, dealing 60–180 (+60% AP) magic damage to enemies it passes
    // through (70% to subsequent targets), then stays there."
    Q: {
      slot: 'Q',
      name: 'Command: Attack',
      icon: kitIcon('Orianna', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Command: Attack', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // "The Ball pulses, dealing 70–230 (+85% AP) magic damage around it and leaving a field that
    // slows enemies for 3 s."
    W: {
      slot: 'W',
      name: 'Command: Dissonance',
      icon: kitIcon('Orianna', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.deal(hit(ID, 'W', 'W · Command: Dissonance', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe']));
        sim.applyCC('slow', 2);
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}`];
      },
    },
    // "The Ball attaches to an ally (or Orianna), shielding them for 55–195 (+45% AP) for 2.5 s and
    // dealing 60–180 (+30% AP) magic damage to enemies it passes through. Passive: the holder gains
    // 6–30 armor and MR."
    E: {
      slot: 'E',
      name: 'Command: Protect',
      icon: kitIcon('Orianna', 'E'),
      maxRank: 5,
      targetsEnemy: false, // damages only if the ball passes through (option)
      cooldown: () => E_CD,
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: ctx.opt<boolean>('eHits') ? eDamage(rank, ctx.sheet) : 0 }),
        aoe: true,
        restore: (rank, ctx) => [{ type: 'shield', amount: eShield(rank, ctx.sheet), ally: true }],
      },
      cast(sim, rank) {
        shield(sim, 'Orianna', 'E', 'E · Command: Protect', eShield(rank, sim.sheet), { ally: true });
        if (!sim.opt<boolean>(ID, 'eHits')) {
          sim.note('Command: Protect: the ball does not pass through the target (option).');
          return;
        }
        sim.schedule(E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Command: Protect', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [
          `Shield: ${fmt(eShield(rank, sheet))}; +${fmt(rankValue(E_RESISTS, rank))} armor and MR to the ball holder`,
          `Magic damage to enemies passed through: ${fmt(eDamage(rank, sheet))}`,
        ];
      },
    },
    // "After 0.5 s, the Ball deals 225/350/475 (+110% AP) magic damage around it and pulls enemies
    // toward it, stunning them for 0.75 s."
    R: {
      slot: 'R',
      name: 'Command: Shockwave',
      icon: kitIcon('Orianna', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Command: Shockwave', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('stun', R_STUN);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}; stuns for 0.75 s`];
      },
    },
  },
};
