/**
 * Pyke — numbers from CommunityDragon game data (reference/kits/Pyke.json, 16.24),
 * mechanics from the League Wiki.
 */
import { bonus, type ChampionKit, type Effect, type StatSheet } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Pyke';
const P_HP_PER_AD = 14;

const Q_BASE = [100, 150, 200, 250, 300];
const Q_BAD = 0.75;
const Q_CD = [10, 9.5, 9, 8.5, 8];
const Q_LOCKOUT = 0.4; // tap release + 0.25 s cast

const W_CD = [14, 13, 12, 11, 10];

const E_BASE = [100, 150, 200, 250, 300];
const E_CD = [15, 14, 13, 12, 11];
const E_CAST = 0.275;
const E_RETURN = 1; // the phantom returns 1 s after the dash
const E_LOCKOUT = E_CAST + 0.2;

const R_CD = [100, 85, 70];
const R_CAST = 0.5;
const R_BAD = 0.8;
const R_LETHALITY = 1.5;
const R_REDUCED = 0.5;
/** Execute threshold base by level 6–18 (levelBreakpoints: 250, +40/lvl from 7, +30 from 10, +20 from 12, +10 from 17). */
const R_BASE_BY_LEVEL = [250, 290, 330, 370, 400, 430, 450, 470, 490, 510, 530, 540, 550];

/** Death from Below threshold: 250–550 by level (+80% bonus AD) (+1.5 per lethality). */
export const rThreshold = (s: StatSheet) =>
  R_BASE_BY_LEVEL[Math.min(18, Math.max(6, s.level)) - 6] + R_BAD * bonus(s, 'ad') + R_LETHALITY * s.total.lethality;

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_BAD * bonus(s, 'ad');
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + bonus(s, 'ad');

const effect: Effect = {
  id: ID,
  name: 'Pyke',
  kind: 'kit',
  modifiers() {
    // Gift of the Drowned Ones: no bonus health; 1 bonus AD per 14 bonus health instead.
    // Both at the conversion stage: the AD reads the health from every earlier source.
    return [
      { stat: 'ad', op: 'add', stage: 3, value: (s: StatSheet) => Math.max(0, bonus(s, 'health')) / P_HP_PER_AD, kind: 'kit', source: 'Gift of the Drowned Ones' },
      { stat: 'health', op: 'mulBonus', stage: 3, value: 0, kind: 'kit', source: 'Gift of the Drowned Ones' },
    ];
  },
};

export const pyke: ChampionKit = {
  key: 'Pyke',
  effect,
  passive: {
    name: 'Gift of the Drowned Ones',
    icon: kitIcon('Pyke', 'P'),
    describe() {
      return ['Bonus health is converted into bonus AD (1 AD per 14 health).'];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'AA', 'Q', 'AA', 'R'],
  defaultPriority: ['R', 'Q', 'E', 'AA'],
  abilities: {
    // "Tap: stab for 100–300 (+75% bonus AD) physical damage. Hold: throw the harpoon, pulling the
    // first enemy hit, same damage." (Game data ratio 75%.)
    Q: {
      slot: 'Q',
      name: 'Bone Skewer',
      icon: kitIcon('Pyke', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_LOCKOUT,
      analytic: { damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }), cc: 1 },
      cast(sim, rank) {
        sim.schedule(Q_LOCKOUT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Bone Skewer', 'physical', qDamage(rank, sim.sheet)));
          sim.applyCC('slow', 1);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // "Pyke submerges: camouflage and decaying movement speed." No damage.
    W: {
      slot: 'W',
      name: 'Ghostwater Dive',
      icon: kitIcon('Pyke', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Camouflage and movement speed for 5 s (no damage).'];
      },
    },
    // "Pyke dashes, leaving a phantom that returns after 1 s, dealing 100–300 (+100% bonus AD)
    // physical damage and stunning for 1.25 s (+0.1 per 10 lethality)."
    E: {
      slot: 'E',
      name: 'Phantom Undertow',
      icon: kitIcon('Pyke', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_LOCKOUT,
      analytic: { damage: (rank, ctx) => ({ physical: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1, dash: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => sim.dash());
        sim.schedule(E_CAST + E_RETURN, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Phantom Undertow', 'physical', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('stun', 1.25 + 0.01 * sim.sheet.total.lethality);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDamage(rank, sheet))}`];
      },
    },
    // "After 0.5 s, enemy champions in the X below 250–550 (+80% bonus AD) (+1.5 per lethality)
    // health are executed; others take 50% of that as physical damage. Pyke blinks to the X."
    R: {
      slot: 'R',
      name: 'Death from Below',
      icon: kitIcon('Pyke', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        // Executes at or below the threshold; otherwise half of it as physical damage.
        damage: (_rank, ctx, w) => {
          const thr = rThreshold(ctx.sheet);
          const max = ctx.target.maxHealth;
          const t = w.castTimes?.R?.[0];
          if (t !== undefined) {
            // At the hit (just before the path counts this cast's own damage, 0.25 s in).
            const hp = ctx.targetHpAt(t + Math.min(R_CAST, 0.249)) * max;
            return hp <= thr ? [{ source: 'R · Death from Below (execute)', true: hp, aoe: true }] : [{ source: 'R · Death from Below', physical: R_REDUCED * thr, aoe: true }];
          }
          const below = ctx.targetBelow(thr / max);
          return [
            // Below the threshold the target has half of it left on average.
            { source: 'R · Death from Below (execute)', true: (below * thr) / 2, aoe: true },
            { source: 'R · Death from Below', physical: (1 - below) * R_REDUCED * thr, aoe: true },
          ];
        },
        dash: 1,
      },
      cast(sim) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.dash();
          const threshold = rThreshold(sim.sheet);
          if (sim.target.hp <= threshold)
            sim.deal(hit(ID, 'R', 'R · Death from Below (execute)', 'true', sim.target.hp, ['ability', 'aoe']));
          else sim.deal(hit(ID, 'R', 'R · Death from Below', 'physical', R_REDUCED * threshold, ['ability', 'aoe']));
        });
      },
      describe(_rank, sheet) {
        const t = rThreshold(sheet);
        return [`Executes below ${fmt(t)} health; otherwise ${fmt(R_REDUCED * t)} physical damage`];
      },
    },
  },
};
