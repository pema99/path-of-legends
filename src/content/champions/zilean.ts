/**
 * Zilean — values from CommunityDragon zilean.bin.json (reference/kits/Zilean.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Zilean/*).
 */
import { simState, type ChampionKit, type Effect, type StatSheet, type AnalyticContext } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Zilean';

const Q_BASE = [75, 115, 165, 230, 300];
const Q_AP = 0.9;
const Q_CD = [10, 9.5, 9, 8.5, 8];
const Q_STUN = [1.1, 1.2, 1.3, 1.4, 1.5];
const Q_FUSE = 3;
const Q_LAND = 0.7; // 0.25 s cast + the lob to the target
const W_CD = [14, 12, 10, 8, 6];
const W_REWIND = 10;
const E_CD = 15;
const E_DURATION = 2.5;
const R_CD = [120, 90, 60];
const R_HEAL = [600, 850, 1100];
const R_AP = 2;
const CAST = 0.25;

export const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * s.total.ap;
const rHeal = (rank: number, s: StatSheet) => rankValue(R_HEAL, rank) + R_AP * s.total.ap;

/** The Time Bomb stuck to the target: an id (0 = none) so a stale fuse doesn't detonate a newer bomb. */
const bombState = simState(() => ({ bomb: 0, next: 1 }));

/** Rewind's cast rate (its cooldown after haste). */
const rewindRate = (ctx: AnalyticContext) =>
  ctx.rank('W') > 0 ? (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste) / (100 * rankValue(W_CD, ctx.rank('W'))) : 0;

const effect: Effect = {
  id: ID,
  name: 'Zilean',
  kind: 'kit',
  options: [
    {
      id: 'chronoshiftSelf',
      label: 'Chronoshift on himself (eHP)',
      type: 'boolean',
      default: false,
      affects: ['ehp'],
      help: 'Revive heal counted as extra health. Usually Chronoshift goes on an ally.',
    },
  ],
  notes: ['Every Time Bomb sticks to the target.'],
  defense(ctx) {
    const rank = ctx.rank('R');
    if (rank <= 0 || !ctx.opt<boolean>('chronoshiftSelf')) return undefined;
    const heal = rHeal(rank, ctx.sheet);
    return { shield: heal, describe: () => [`Chronoshift revive: +${fmt(heal)} health`] };
  },
};

export const zilean: ChampionKit = {
  key: 'Zilean',
  effect,
  passive: {
    name: 'Time In A Bottle',
    icon: kitIcon('Zilean', 'P'),
    describe() {
      return ['Stores experience to grant to allies (no combat effect).'];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['Q', 'W', 'Q', 'AA', 'E', 'AA'],
  defaultPriority: ['Q', 'W', 'AA'],
  abilities: {
    // Time Bomb: "a bomb that sticks to a unit and explodes after 3 s for 75/115/165/230/300 (+90% AP)
    // magic damage. It detonates immediately if another bomb attaches to the same unit, stunning
    // for 1.1–1.5 s."
    Q: {
      slot: 'Q',
      name: 'Time Bomb',
      icon: kitIcon('Zilean', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => CAST,
      analytic: {
        // Each bomb explodes once (the second on a bombed target detonates both at once, stunning).
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 0.5,
        immobilize: 0.5,
        // Rewind takes 10 s off: within 10 s it resets the bomb, thrown again at once.
        charges: 2,
        period: (_rank, ctx, cd) => {
          const r = rewindRate(ctx);
          if (!(r > 0)) return cd;
          return cd <= W_REWIND ? Math.min(cd, 1 / r) : cd / (1 + W_REWIND * r);
        },
      },
      cast(sim, rank) {
        sim.schedule(Q_LAND, () => {
          if (!sim.target.targetable) return;
          const st = sim.state(bombState);
          const explode = () => sim.deal(hit(ID, 'Q', 'Q · Time Bomb', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          if (st.bomb) {
            // Double bomb: both explode now and stun.
            st.bomb = 0;
            explode();
            explode();
            sim.applyCC('stun', rankValue(Q_STUN, rank));
            return;
          }
          const id = (st.bomb = st.next++);
          sim.schedule(Q_FUSE, () => {
            if (st.bomb !== id) return;
            st.bomb = 0;
            explode();
          });
        });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(qDamage(rank, sheet))} after ${Q_FUSE} s`,
          `Second bomb: both explode at once (${fmt(2 * qDamage(rank, sheet))}) and stun ${fmt(rankValue(Q_STUN, rank), 1)} s`,
        ];
      },
    },
    // Rewind: "reduces the remaining cooldowns of Time Bomb and Time Warp by 10 s. One of them must
    // be on cooldown."
    W: {
      slot: 'W',
      name: 'Rewind',
      icon: kitIcon('Zilean', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: (sim) => sim.cooldownRemaining('Q') > 0 || sim.cooldownRemaining('E') > 0,
      cast(sim) {
        for (const slot of ['Q', 'E'] as const)
          sim.setCooldownRemaining(slot, Math.max(0, sim.cooldownRemaining(slot) - W_REWIND));
      },
      describe() {
        return [`Time Bomb and Time Warp cooldowns −${W_REWIND} s`];
      },
    },
    // Time Warp: "slows an enemy (or speeds up an ally) by 40–99% for 2.5 s."
    E: {
      slot: 'E',
      name: 'Time Warp',
      icon: kitIcon('Zilean', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => E_CD,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0, cc: 1 },
      cast(sim) {
        if (sim.target.targetable) sim.applyCC('slow', E_DURATION);
      },
      describe() {
        return [`Slow for ${E_DURATION} s`];
      },
    },
    // Chronoshift: "if the target takes fatal damage within 5 s, they revive after 3 s, healed for
    // 600–1100 (+200% AP)."
    R: {
      slot: 'R',
      name: 'Chronoshift',
      icon: kitIcon('Zilean', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank, sheet) {
        return [`Revive heal: ${fmt(rHeal(rank, sheet))}`];
      },
    },
  },
};
