/**
 * Xerath — numbers from CommunityDragon game data (reference/kits/Xerath.json, 16.24),
 * mechanics from the League Wiki.
 */
import type { AnalyticContext, ChampionKit, Effect, StatSheet } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Xerath';

const Q_BASE = [70, 110, 150, 190, 230];
const Q_AP = 0.9;
const Q_CD = [9, 8, 7, 6, 5];
const Q_FIRE_DELAY = 0.5; // recast lockout before the beam fires

const W_BASE = [50, 85, 120, 155, 190];
const W_AP = 0.65;
const W_CENTER = 1.667;
const W_CD = [14, 13, 12, 11, 10];
const W_CAST = 0.25;
const W_DELAY = 0.5;

const E_BASE = [70, 100, 130, 160, 190];
const E_AP = 0.45;
const E_CD = [13, 12.5, 12, 11.5, 11];
const E_CAST = 0.25;
const E_DISTANCE = 700; // assumed travel distance: 0.5 s at 1400 speed
const E_SPEED = 1400;
const E_STUN = 0.75 + (0.15 * E_DISTANCE) / 105; // 0.75 s + 0.15 s per 105 units

const R_BASE = [170, 220, 270];
const R_AP = 0.45;
const R_SHOTS = [4, 5, 6];
const R_STACK_BASE = [20, 25, 30];
const R_STACK_AP = 0.05;
const R_MAX_STACKS = [3, 4, 5]; // wiki
const R_CD = [130, 115, 100];
const R_FIRST = 0.5; // recasts open 0.5 s into the channel
const R_INTERVAL = 0.6; // static cooldown between missiles
const R_IMPACT = 0.6; // missile strike delay

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + W_AP * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap;
/** Arcane Barrage missile with `stacks` stacks of Arcane Perfection. */
export const rMissile = (rank: number, sheet: StatSheet, stacks: number) =>
  rankValue(R_BASE, rank) + R_AP * sheet.total.ap + Math.min(stacks, rankValue(R_MAX_STACKS, rank)) * (rankValue(R_STACK_BASE, rank) + R_STACK_AP * sheet.total.ap);

/** Missiles fired and hitting: all shots fired, the misses taken last. */
const rHits = (rank: number, missed: number) => Math.max(0, rankValue(R_SHOTS, rank) - Math.max(0, Math.round(missed)));
const rChannel = (rank: number) => R_FIRST + (rankValue(R_SHOTS, rank) - 1) * R_INTERVAL;

const qFireOf = (ctx: AnalyticContext) => Math.max(0, ctx.opt<number>('qCharge')) + Q_FIRE_DELAY;

const effect: Effect = {
  id: ID,
  name: 'Xerath',
  kind: 'kit',
  options: [
    {
      id: 'qCharge',
      label: 'Arcanopulse charge time (s)',
      type: 'number',
      default: 0.75,
      min: 0,
      max: 3,
      step: 0.25,
      affects: ['damage'],
      help: 'Range grows from 735 to 1450 over about 1.5 s of charging; the beam fires 0.5 s after release.',
    },
    {
      id: 'wCenter',
      label: 'Eye of Destruction hits with its center (+66.7% damage)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'rMissed',
      label: 'Rite of the Arcane missiles that miss',
      type: 'number',
      default: 0,
      min: 0,
      max: 6,
      step: 1,
      affects: ['damage'],
      help: 'Each hit grants a stack that increases the damage of the following missiles.',
    },
  ],
  notes: [
    'Rite of the Arcane fires all its missiles as one action (one ability cast for on-cast effects).',
    `Shocking Orb assumes ${E_DISTANCE} units of travel (stun ${fmt(E_STUN, 2)} s).`,
  ],
};

export const xerath: ChampionKit = {
  key: 'Xerath',
  effect,
  passive: {
    name: 'Mana Surge',
    icon: kitIcon('Xerath', 'P'),
    describe() {
      return ['Periodically, the next attack restores mana (mana is not modelled).'];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['E', 'W', 'Q', 'R'],
  defaultPriority: ['R', 'E', 'W', 'Q', 'AA'],
  abilities: {
    // "Xerath charges for up to 3 s to increase the range, then fires after 0.5 s a beam dealing
    // 70–230 (+90% AP) magic damage." Cooldown 9–5 s, post-effect.
    Q: {
      slot: 'Q',
      name: 'Arcanopulse',
      icon: kitIcon('Xerath', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: (_rank, _sheet, sim) => (sim ? Math.max(0, sim.opt<number>(ID, 'qCharge')) : 0.75) + Q_FIRE_DELAY,
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }),
        aoe: true,
        lockout: (_rank, ctx) => qFireOf(ctx),
        cycleExtra: (_rank, ctx) => qFireOf(ctx),
      },
      cast(sim, rank) {
        const fire = Math.max(0, sim.opt<number>(ID, 'qCharge')) + Q_FIRE_DELAY;
        sim.blockAttacks(fire);
        // Post-effect cooldown: it starts when the beam fires.
        sim.setCooldownRemaining('Q', sim.cooldownRemaining('Q') + fire);
        sim.schedule(fire, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Arcanopulse', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))} (${fmt(rankValue(Q_BASE, rank))} + 90% AP)`];
      },
    },
    // "After 0.5 s, deals 50–190 (+65% AP) magic damage and slows; enemies in the center take
    // 66.7% increased damage."
    W: {
      slot: 'W',
      name: 'Eye of Destruction',
      icon: kitIcon('Xerath', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) * (ctx.opt<boolean>('wCenter') ? W_CENTER : 1) }),
        aoe: true,
        cc: 1,
      },
      cast(sim, rank) {
        const center = sim.opt<boolean>(ID, 'wCenter');
        sim.schedule(W_CAST + W_DELAY, () => {
          if (!sim.target.targetable) return;
          const raw = wDamage(rank, sim.sheet) * (center ? W_CENTER : 1);
          sim.deal(hit(ID, 'W', 'W · Eye of Destruction', 'magic', raw, ['ability', 'aoe']));
          sim.applyCC('slow', 2.5);
        });
      },
      describe(rank, sheet) {
        const d = wDamage(rank, sheet);
        return [`Magic damage: ${fmt(d)}, center ${fmt(d * W_CENTER)}`];
      },
    },
    // "Fires an orb dealing 70–190 (+45% AP) magic damage to the first enemy hit, stunning for
    // 0.75–2.25 s based on distance travelled."
    E: {
      slot: 'E',
      name: 'Shocking Orb',
      icon: kitIcon('Xerath', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST + E_DISTANCE / E_SPEED, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Shocking Orb', 'magic', eDamage(rank, sim.sheet)));
          sim.applyCC('stun', E_STUN);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))} (${fmt(rankValue(E_BASE, rank))} + 45% AP)`];
      },
    },
    // "Xerath channels for up to 10 s and fires 4/5/6 missiles (0.6 s apart), each striking after
    // 0.6 s for 170/220/270 (+45% AP) magic damage. Each champion hit grants a stack (max 3/4/5)
    // adding 20/25/30 (+5% AP) to the following missiles." Cooldown post-effect.
    R: {
      slot: 'R',
      name: 'Rite of the Arcane',
      icon: kitIcon('Xerath', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: (rank) => rChannel(rank),
      analytic: {
        // Each missile hit adds to the next.
        damage: (rank, ctx) => {
          let raw = 0;
          for (let i = 0; i < rHits(rank, ctx.opt<number>('rMissed')); i++) raw += rMissile(rank, ctx.sheet, i);
          return { magic: raw };
        },
        aoe: true,
        hits: (rank, ctx) => rHits(rank, ctx.opt<number>('rMissed')),
        lockout: (rank) => rChannel(rank),
        cycleExtra: (rank) => rChannel(rank),
      },
      cast(sim, rank) {
        const channel = rChannel(rank);
        sim.blockAttacks(channel);
        sim.setCooldownRemaining('R', sim.cooldownRemaining('R') + channel);
        const hits = rHits(rank, sim.opt<number>(ID, 'rMissed'));
        let stacks = 0;
        for (let i = 0; i < hits; i++)
          sim.schedule(R_FIRST + i * R_INTERVAL + R_IMPACT, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'R', 'R · Arcane Barrage', 'magic', rMissile(rank, sim.sheet, stacks), ['ability', 'aoe']));
            stacks++;
          });
      },
      describe(rank, sheet) {
        const n = rankValue(R_SHOTS, rank);
        let total = 0;
        for (let i = 0; i < n; i++) total += rMissile(rank, sheet, i);
        return [
          `${n} missiles of ${fmt(rMissile(rank, sheet, 0))} magic damage, +${fmt(rankValue(R_STACK_BASE, rank) + R_STACK_AP * sheet.total.ap)} per previous hit (max ${rankValue(R_MAX_STACKS, rank)})`,
          `All hitting: ${fmt(total)}`,
        ];
      },
    },
  },
};
