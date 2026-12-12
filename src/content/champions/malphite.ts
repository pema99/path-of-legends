/**
 * Malphite — values from CommunityDragon malphite.bin.json (reference/kits/Malphite.json, 16.24),
 * mechanics from the League Wiki.
 */
import { attacksPerSecond, simState, type ChampionKit, type Effect, type SimApi, type StatSheet } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Malphite';

const SHIELD_PCT = 0.1;
const Q_BASE = [70, 120, 170, 220, 270];
const Q_SLOW = [20, 25, 30, 35, 40];
const W_CD = [10, 9.5, 9, 8.5, 8];
const W_ARMOR = [0.1, 0.15, 0.2, 0.25, 0.3];
const W_SHIELD_MULT = 3;
const W_BASE = [30, 40, 50, 60, 70];
const W_WINDOW = 6;
const E_BASE = [60, 95, 130, 165, 200];
const E_CAST = 0.2419;
const R_BASE = [200, 300, 400];
const R_CD = [130, 115, 100];
const CAST = 0.25;
/** Seismic Shard missile (1200 speed, 625 range). */
const Q_TRAVEL = 0.3;
/** Unstoppable Force dash (1500 + movement speed) over ~800 units. */
const R_DASH = 0.4;

/** Granite Shield recharge: 8 / 7 / 6 s at levels 1 / 7 / 13. */
const shieldCooldown = (level: number) => 8 - (level >= 7 ? 1 : 0) - (level >= 13 ? 1 : 0);
const graniteShield = (s: StatSheet) => SHIELD_PCT * s.total.health;

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.6 * s.total.ap;
const wBonus = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + 0.2 * s.total.ap + 0.15 * s.total.armor;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + 0.4 * s.total.armor + 0.6 * s.total.ap;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + 0.9 * s.total.ap;

/** A Thunderclap empowerment waiting for the next basic attack (identified by its cast time). */
const wState = simState(() => ({ pending: false, castAt: -1 }));

function thunderclapHit(sim: SimApi) {
  sim.deal(hit(ID, 'W', 'W · Thunderclap', 'physical', wBonus(sim.rank('W'), sim.sheet), ['onHit']));
}

const effect: Effect = {
  id: ID,
  name: 'Malphite',
  kind: 'kit',
  analytic: {
    // Granite Shield: up at the start of a fight.
    restore: (ctx, w) => (ctx.opt<boolean>('graniteShield') && w.fresh ? [{ type: 'shield', source: 'P · Granite Shield', amount: graniteShield(ctx.sheet), inEhp: true }] : []),
  },
  options: [
    {
      id: 'graniteShield',
      label: 'Granite Shield up (shield in eHP, Thunderclap armor tripled)',
      type: 'boolean',
      default: true,
      affects: ['damage', 'ehp'],
      help: 'Granite Shield is up at the start of a fight. While it holds, Thunderclap’s passive armor is tripled.',
    },
  ],
  notes: [
    'Thunderclap’s armor stays tripled for the whole fight while Granite Shield is on (in game: until it breaks).',
    'Thunderclap’s cone never hits the attacked target itself, so it adds no single-target damage.',
  ],
  // Thunderclap passive: +10–30% armor, tripled while Granite Shield holds.
  modifiers(ctx) {
    const rank = ctx.rank('W');
    if (rank <= 0) return [];
    const pct = rankValue(W_ARMOR, rank) * (ctx.opt<boolean>('graniteShield') ? W_SHIELD_MULT : 1);
    return [{ stat: 'armor', op: 'mul', value: 1 + pct, stage: 2, kind: 'kit', source: 'Thunderclap' }];
  },
  hooks: {
    init(sim) {
      if (sim.opt<boolean>(ID, 'graniteShield')) shield(sim, 'Malphite', 'P', 'P · Granite Shield', graniteShield(sim.sheet), { inEhp: true });
    },
    onAttack(sim, h) {
      const st = sim.state(wState);
      if (!st.pending || !h.basic || sim.t > st.castAt + W_WINDOW) return;
      st.pending = false;
      h.addOnHit(hit(ID, 'W', 'W · Thunderclap', 'physical', wBonus(sim.rank('W'), sim.sheet), ['onHit']));
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('graniteShield')) return undefined;
    const shield = graniteShield(ctx.sheet);
    return { shield, describe: () => [`Granite Shield: ${fmt(shield)} shield (10% max health)`] };
  },
};

export const malphite: ChampionKit = {
  key: 'Malphite',
  effect,
  passive: {
    name: 'Granite Shield',
    icon: kitIcon('Malphite', 'P'),
    describe(sheet, level) {
      return [
        `Shield: ${fmt(graniteShield(sheet))} (10% max health)`,
        `Recharges after ${shieldCooldown(level)} s without taking damage.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['R', 'E', 'W', 'AA', 'Q', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'W', 'AA'],
  abilities: {
    // Seismic Shard: "deals 70–270 (+60% AP) magic damage and steals 20–40% movement speed for
    // 3 seconds." Targeted, 0.25 s cast, 1200 speed.
    Q: {
      slot: 'Q',
      name: 'Seismic Shard',
      icon: kitIcon('Malphite', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => 8,
      lockout: () => CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), cc: 1 },
      cast(sim, rank) {
        sim.schedule(CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Seismic Shard', 'magic', qDamage(rank, sim.sheet)));
          sim.applyCC('slow', 3);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))} · ${rankValue(Q_SLOW, rank)}% slow for 3 s`];
      },
    },
    // Thunderclap: "Passive: +10–30% armor, tripled while Granite Shield is active. Active: resets
    // the attack timer; the next attack within 6 s deals 30–70 (+20% AP) (+15% armor) bonus
    // physical damage. For 5 s attacks also send out a cone (15–55 (+30% AP) (+15% armor))
    // that doesn't damage the attacked target."
    W: {
      slot: 'W',
      name: 'Thunderclap',
      icon: kitIcon('Malphite', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: (rank, ctx) => ({ physical: wBonus(rank, ctx.sheet) }), resets: 1 },
      cast(sim) {
        const st = sim.state(wState);
        const castAt = sim.t;
        st.pending = true;
        st.castAt = castAt;
        sim.resetAttack();
        // If no attack consumes it within one attack period (combo without AA, analytical
        // mode), count the bonus damage anyway.
        sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
          if (!st.pending || st.castAt !== castAt) return;
          st.pending = false;
          if (sim.target.targetable) thunderclapHit(sim);
        });
      },
      describe(rank, sheet) {
        const armor = rankValue(W_ARMOR, rank) * 100;
        return [
          `Passive: +${fmt(armor)}% armor (${fmt(armor * W_SHIELD_MULT)}% with Granite Shield)`,
          `Next attack: +${fmt(wBonus(rank, sheet))} physical, resets the attack timer`,
        ];
      },
    },
    // Ground Slam: "deals 60–200 (+40% armor) (+60% AP) magic damage and cripples by 30–50% for
    // 3 seconds." Cast time 0.2419 s.
    E: {
      slot: 'E',
      name: 'Ground Slam',
      icon: kitIcon('Malphite', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => 7,
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Ground Slam', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))} (${fmt(rankValue(E_BASE, rank))} + 40% armor + 60% AP)`];
      },
    },
    // Unstoppable Force: "dashes to the location, dealing 200/300/400 (+90% AP) magic damage and
    // knocking enemies up for 1.5 seconds."
    R: {
      slot: 'R',
      name: 'Unstoppable Force',
      icon: kitIcon('Malphite', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_DASH,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1, dash: 1 },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(R_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Unstoppable Force', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('knockup', 1.5);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))} · knock-up 1.5 s`];
      },
    },
  },
};
