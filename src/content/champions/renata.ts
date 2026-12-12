/**
 * Renata Glasc — numbers from CommunityDragon game data (reference/kits/Renata.json, 16.24),
 * mechanics from the League Wiki.
 *
 * Bailout (W) and Hostile Takeover (R) only affect allies and enemies' behaviour (attack speed
 * for an ally, Berserk on enemies): no damage or eHP of Renata's own, so they are never cast.
 */
import { type ChampionKit, type Effect, type StatSheet } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Renata';

const MARK = 'renata.leverage';
const MARK_DURATION = 6;

const Q_BASE = [80, 125, 170, 215, 260];
const Q_CAST = 0.25;
const Q_ROOT = 1;
const E_BASE = [65, 95, 125, 155, 185];
const E_CD = [14, 13, 12, 11, 10];
const E_CAST = 0.25;
const E_CONVERGE = 0.429; // the rockets converge into the missile after 0.429 s
const E_SHIELD = [50, 65, 80, 95, 110];
const W_CD = [28, 27, 26, 25, 24];
const R_CD = [150, 130, 110];

/**
 * Leverage's % max health: 1% at level 1, +0.12%/level to 5, +0.13%/level to 9 (2% from level
 * 9). Game data levelBreakpoints (L1 0.01, +0.0012/lvl; L6 +0.0013/lvl; L9 +0.0013, then flat).
 */
export function leveragePct(level: number) {
  const l = Math.min(Math.max(level, 1), 18);
  if (l >= 9) return 0.02;
  if (l <= 5) return 0.01 + 0.0012 * (l - 1);
  return 0.0148 + 0.0013 * (l - 5);
}
const leverage = (s: StatSheet) => leveragePct(s.level) + 0.0002 * s.total.ap;
const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.8 * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + 0.55 * s.total.ap;
const eShield = (rank: number, s: StatSheet) => rankValue(E_SHIELD, rank) + 0.5 * s.total.ap;

const effect: Effect = {
  id: ID,
  name: 'Renata Glasc',
  kind: 'kit',
  analytic: {
    // Leverage: only an unmarked target (6 s, refreshed by each attack): the first attack of a fight.
    damage: (ctx, w) => [{ source: 'Passive · Leverage', magic: (w.fresh && w.autos > 0 ? 1 : 0) * leverage(ctx.sheet) * ctx.target.maxHealth, onHit: true }],
  },
  options: [
    {
      id: 'eShield',
      label: 'Loyalty Program shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Leverage only procs on an unmarked target: allies consuming the mark (their damage) is ignored.',
    'Handshake hits at the end of its cast; its recast throw deals no damage to the thrown target.',
  ],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      if (!sim.target.hasDebuff(MARK))
        h.addOnHit(hit(ID, 'P', 'Passive · Leverage', 'magic', leverage(sim.sheet) * sim.target.maxHp, ['onHit']));
      sim.target.setDebuff(MARK, MARK_DURATION);
    },
  },
  defense(ctx) {
    const rank = ctx.rank('E');
    if (!ctx.opt<boolean>('eShield') || rank <= 0) return undefined;
    const shield = eShield(rank, ctx.sheet);
    return { shield, describe: () => [`Loyalty Program shield: ${fmt(shield)}`] };
  },
};

export const renata: ChampionKit = {
  key: 'Renata',
  effect,
  passive: {
    name: 'Leverage',
    icon: kitIcon('Renata', 'P'),
    describe(sheet) {
      return [
        `Attacks against an unmarked enemy deal ${fmt(leverage(sheet) * 100, 2)}% of its max health as bonus magic damage and mark it for ${MARK_DURATION} s.`,
        'Allies consume the mark for the same damage.',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['Q', 'AA', 'E', 'AA'],
  defaultPriority: ['Q', 'E', 'AA'],
  abilities: {
    // "Renata sends out a missile that deals 80–260 (+80% AP) magic damage to the first enemy hit
    // and roots it for 1 s. Recast: throws the target, damaging enemies it collides with."
    Q: {
      slot: 'Q',
      name: 'Handshake',
      icon: kitIcon('Renata', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => 16,
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Handshake', 'magic', qDamage(rank, sim.sheet)));
          sim.applyCC('root', Q_ROOT);
        });
      },
      describe: (rank, sheet) => [`Magic damage: ${fmt(qDamage(rank, sheet))}, root ${Q_ROOT} s`],
    },
    // "Buffs an allied champion with 10–30% (+1% per 100 AP) attack speed..." Ally only.
    W: {
      slot: 'W',
      name: 'Bailout',
      icon: kitIcon('Renata', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe: () => ['Ally buff (attack speed, movement speed, delayed death): not part of any metric.'],
    },
    // "Two rockets converge into a missile dealing 65–185 (+55% AP) magic damage and slowing 30%;
    // allies and Renata hit are shielded for 50–110 (+50% AP) for 3 s."
    E: {
      slot: 'E',
      name: 'Loyalty Program',
      icon: kitIcon('Renata', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
        restore: (rank, ctx) => [
          { type: 'shield', amount: eShield(rank, ctx.sheet), inEhp: ctx.opt<boolean>('eShield') },
          { type: 'shield', amount: eShield(rank, ctx.sheet), ally: true },
        ],
      },
      cast(sim, rank) {
        sim.schedule(E_CAST + E_CONVERGE, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Loyalty Program', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 2);
        });
        shield(sim, 'Renata', 'E', 'E · Loyalty Program', eShield(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'eShield') });
        shield(sim, 'Renata', 'E', 'E · Loyalty Program', eShield(rank, sim.sheet), { ally: true });
      },
      describe: (rank, sheet) => [`Magic damage: ${fmt(eDamage(rank, sheet))}; shield ${fmt(eShield(rank, sheet))} for 3 s`],
    },
    // "Enemies hit go Berserk for 1.25/1.75/2.25 s, attacking the nearest unit." No damage.
    R: {
      slot: 'R',
      name: 'Hostile Takeover',
      icon: kitIcon('Renata', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0.75,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe: (rank) => [`Berserk: ${[1.25, 1.75, 2.25][rank - 1]} s (no damage)`],
    },
  },
};
