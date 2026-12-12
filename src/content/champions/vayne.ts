/**
 * Vayne — numbers from CommunityDragon game data (reference/kits/Vayne.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Vayne';
const SILVER = 'vayne.silverBolts';
const SILVER_DURATION = 3.5;
const R_BUFF = 'vayne.finalHour';

const Q_AD = [0.85, 0.95, 1.05, 1.15, 1.25];
const Q_AP = 0.5;
const Q_CD = [6, 5, 4, 3, 2];
const Q_DASH = 0.3; // 300 units at 500 + move speed; no attacks until it ends
const Q_WINDOW = 3;

const W_PCT = [0.04, 0.055, 0.07, 0.085, 0.1];
const W_MIN = [40, 55, 70, 85, 100];

const E_BASE = [50, 85, 120, 155, 190];
const E_BONUS_AD = 0.5;
const E_WALL = 1.5; // total damage × 1.5 when the target hits terrain
const E_CD = [20, 18, 16, 14, 12];
const E_CAST = 0.25;
const E_TRAVEL = 0.25; // 550 units at 2200

const R_AD = [35, 50, 65];
const R_DURATION = [8, 10, 12];
const R_Q_CDR = [0.3, 0.4, 0.5];
const R_CD = [100, 85, 70];

/** Tumble's bonus damage on the next attack (doesn't crit). */
export const qBonus = (rank: number, sheet: StatSheet) => rankValue(Q_AD, rank) * sheet.total.ad + Q_AP * sheet.total.ap;
/** Silver Bolts: true damage of the third hit. */
export const silverBolts = (rank: number, maxHp: number) => Math.max(rankValue(W_MIN, rank), rankValue(W_PCT, rank) * maxHp);
export const eDamage = (rank: number, sheet: StatSheet, wall: boolean) =>
  (rankValue(E_BASE, rank) + E_BONUS_AD * bonus(sheet, 'ad')) * (wall ? E_WALL : 1);

/** An empowered attack waiting after Tumble (identified by its cast time). */
const qState = simState(() => ({ pending: false, castAt: -1 }));

/** One Silver Bolts stack from an attack or Condemn; the third deals the true damage. */
function silverStack(sim: SimApi, deal: (raw: number) => void) {
  const rank = sim.rank('W');
  if (rank <= 0) return;
  if (sim.target.addStacks(SILVER, 1, 3, SILVER_DURATION) < 3) return;
  sim.target.clearStacks(SILVER);
  deal(silverBolts(rank, sim.target.maxHp));
}

/** Silver Bolts: every third hit (attacks and Condemn) within 3.5 s. */
function bolts(w: AnalyticWindow) {
  if (!w.castTimes) return (w.autos + (w.castsBySlot.E ?? 0)) / 3;
  const ts = [...(w.autoTimes ?? []), ...(w.castTimes.E ?? []).map((t) => t + E_CAST + E_TRAVEL)].sort((a, b) => a - b);
  let n = 0;
  let stacks = 0;
  let last = -Infinity;
  for (const t of ts) {
    if (t > last + SILVER_DURATION) stacks = 0;
    last = t;
    if (++stacks >= 3) {
      stacks = 0;
      n++;
    }
  }
  return n;
}
const finalHourUp = (ctx: AnalyticContext, w: AnalyticWindow) => (ctx.rank('R') > 0 ? uptime(w.castsBySlot.R ?? 0, w, rankValue(R_DURATION, ctx.rank('R'))) : 0);

const effect: Effect = {
  id: ID,
  name: 'Vayne',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const r = ctx.rank('W');
      return r > 0 ? [{ source: 'W · Silver Bolts', true: bolts(w) * silverBolts(r, ctx.target.maxHealth), onHit: true }] : [];
    },
    stats: (ctx, w) => {
      const up = finalHourUp(ctx, w);
      return up > 0 ? [{ stat: 'ad', op: 'add', value: up * rankValue(R_AD, ctx.rank('R')), kind: 'kit', source: 'Final Hour' }] : [];
    },
    // Final Hour shortens Tumble's cooldown.
    cooldownRate: (ctx, slot) => {
      const r = ctx.rank('R');
      if (slot !== 'Q' || r <= 0) return 1;
      const cd = (rankValue(R_CD, r) * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.ultimateHaste);
      const up = Math.min(1, rankValue(R_DURATION, r) / cd);
      return 1 / (1 - up * rankValue(R_Q_CDR, r));
    },
  },
  options: [
    {
      id: 'eWall',
      label: 'Condemn pins the target against terrain',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'Bonus 50% damage and a 1.5 s stun when the target is knocked into a wall.',
    },
  ],
  notes: ['If no attack follows Tumble, its bonus damage is still counted (as if the attack landed).'],
  hooks: {
    onAttack(sim, h) {
      const st = sim.state(qState);
      if (st.pending && h.basic) {
        st.pending = false;
        h.basic.flat += qBonus(sim.rank('Q'), sim.sheet);
        h.basic.source = 'Q · Tumble';
      }
      silverStack(sim, (raw) =>
        h.addOnHit({ source: 'W · Silver Bolts', effectId: ID, type: 'true', raw, tags: ['onHit'], slot: 'W' }),
      );
    },
  },
};

export const vayne: ChampionKit = {
  key: 'Vayne',
  effect,
  passive: {
    name: 'Night Hunter',
    icon: kitIcon('Vayne', 'P'),
    describe() {
      return ['+30 move speed toward nearby enemy champions (+90 during Final Hour); no damage.'];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['R', 'AA', 'Q', 'AA', 'AA', 'E', 'AA', 'Q', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'AA'],
  abilities: {
    // "Vayne rolls 300 units. Her next attack within 3 s deals 85–125% AD (+50% AP) bonus physical
    // damage. Resets her attack timer." The bonus doesn't crit (removed in V7.19).
    // Final Hour reduces the cooldown by 30/40/50%.
    Q: {
      slot: 'Q',
      name: 'Tumble',
      icon: kitIcon('Vayne', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank, _sheet, sim) =>
        rankValue(Q_CD, rank) * (sim?.hasBuff(R_BUFF) ? 1 - rankValue(R_Q_CDR, sim.rank('R')) : 1),
      lockout: () => 0,
      analytic: {
        // The next attack's bonus (counted even with no attack after it).
        damage: (rank, ctx) => ({ physical: qBonus(rank, ctx.sheet) }),
        // It resets the attack timer, but the dash delays the attack as much: no gain in a rotation.
        resets: 0,
        dash: 1,
        lockout: () => Q_DASH,
      },
      cast(sim, rank) {
        const st = sim.state(qState);
        const castAt = sim.t;
        st.pending = true;
        st.castAt = castAt;
        sim.dash();
        sim.resetAttack();
        sim.blockAttacks(Q_DASH);
        // If no attack consumes it within one attack period (combo without AA, analytical mode),
        // count the bonus damage anyway.
        sim.schedule(Math.min(Q_WINDOW, Q_DASH + 1 / attacksPerSecond(sim.sheet)) + 0.01, () => {
          if (!st.pending || st.castAt !== castAt) return;
          st.pending = false;
          if (sim.target.targetable) sim.deal(hit(ID, 'Q', 'Q · Tumble', 'physical', qBonus(rank, sim.sheet), ['basic']));
        });
      },
      describe(rank, sheet) {
        return [`Next attack: +${fmt(qBonus(rank, sheet))} physical (${fmt(rankValue(Q_AD, rank) * 100)}% AD + 50% AP), resets the attack timer`];
      },
    },
    // "Every third consecutive attack or ability hit on the same target deals 4–10% of its max
    // health (minimum 40–100) bonus true damage." Stacks last 3.5 s.
    W: {
      slot: 'W',
      name: 'Silver Bolts',
      icon: kitIcon('Vayne', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => 0,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank, _sheet, target) {
        return [
          `Third hit: ${fmt(rankValue(W_PCT, rank) * 100, 1)}% max health (min ${fmt(rankValue(W_MIN, rank))}) = ${fmt(silverBolts(rank, target.maxHealth))} true damage`,
        ];
      },
    },
    // "Deals 50–190 (+50% bonus AD) physical damage and knocks back. Into terrain: 50% bonus damage
    // (125–475 (+125% bonus AD) total) and a 1.5 s stun." Cast time 0.25 s. Applies Silver Bolts.
    E: {
      slot: 'E',
      name: 'Condemn',
      icon: kitIcon('Vayne', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx) => ({ physical: eDamage(rank, ctx.sheet, ctx.opt<boolean>('eWall')) }),
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        const wall = sim.opt<boolean>(ID, 'eWall');
        sim.schedule(E_CAST + E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Condemn', 'physical', eDamage(rank, sim.sheet, wall)));
          silverStack(sim, (raw) => sim.deal(hit(ID, 'W', 'W · Silver Bolts', 'true', raw, ['proc'])));
          sim.applyCC(wall ? 'stun' : 'knockup', wall ? 1.5 : 0.25);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDamage(rank, sheet, false))} (${fmt(eDamage(rank, sheet, true))} into terrain)`];
      },
    },
    // "For 8/10/12 s Vayne gains 35/50/65 bonus AD, Tumble's cooldown is reduced by 30/40/50% and
    // Tumble grants 1 s of invisibility."
    R: {
      slot: 'R',
      name: 'Final Hour',
      icon: kitIcon('Vayne', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim, rank) {
        // Tumbles cast during Final Hour get the shorter cooldown (Q's cooldown reads the buff).
        sim.setBuff(R_BUFF, [{ stat: 'ad', op: 'add', value: rankValue(R_AD, rank), kind: 'kit', source: 'Final Hour' }], rankValue(R_DURATION, rank));
      },
      describe(rank) {
        return [
          `+${fmt(rankValue(R_AD, rank))} AD for ${fmt(rankValue(R_DURATION, rank))} s; Tumble cooldown −${fmt(rankValue(R_Q_CDR, rank) * 100)}%`,
        ];
      },
    },
  },
};
