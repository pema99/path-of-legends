/**
 * Kassadin — numbers from CommunityDragon game data (reference/kits/Kassadin.json, 16.24),
 * mechanics from the League Wiki.
 */
import { attacksPerSecond, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Kassadin';

const P_MAGIC_DR = 0.1;

const Q_BASE = [65, 95, 125, 155, 185];
const Q_AP = 0.8;
const Q_SHIELD = [80, 110, 140, 170, 200];
const Q_SHIELD_AP = 0.3;
const Q_CD = [9, 8.5, 8, 7.5, 7];
const Q_CAST = 0.25;
const Q_TRAVEL = 450 / 1400; // ~450 units at 1400 missile speed

const W_ON_HIT = 25;
const W_ON_HIT_AP = 0.1;
const W_ACTIVE = [50, 75, 100, 125, 150];
const W_ACTIVE_AP = 0.8;
const W_CD = 7;
const W_WINDOW = 5;

const E_BASE = [70, 100, 130, 160, 190];
const E_AP = 0.7;
const E_CD = [21, 20, 19, 18, 17];
const E_CAST = 0.25;
const E_REDUCTION = 0.75; // seconds off Force Pulse per ability cast nearby

const R_BASE = [80, 95, 110];
const R_AP = 0.5;
const R_MANA = 0.02;
const R_STACK = [35, 45, 55];
const R_STACK_AP = 0.07;
const R_STACK_MANA = 0.01;
const R_MAX_STACKS = 4;
const R_STACK_DURATION = 15;
const R_CD = [5, 3.5, 2];
const R_CAST = 0.25;

const qDamage = (rank: number, ap: number) => rankValue(Q_BASE, rank) + Q_AP * ap;
const qShield = (rank: number, ap: number) => rankValue(Q_SHIELD, rank) + Q_SHIELD_AP * ap;
const wOnHit = (ap: number) => W_ON_HIT + W_ON_HIT_AP * ap;
const wActive = (rank: number, ap: number) => rankValue(W_ACTIVE, rank) + W_ACTIVE_AP * ap;
const eDamage = (rank: number, ap: number) => rankValue(E_BASE, rank) + E_AP * ap;
/** Riftwalk damage with `stacks` Riftwalk stacks (0–4) from earlier casts. */
export const riftwalkDamage = (rank: number, sheet: StatSheet, stacks: number) =>
  rankValue(R_BASE, rank) +
  R_AP * sheet.total.ap +
  R_MANA * sheet.total.mana +
  stacks * (rankValue(R_STACK, rank) + R_STACK_AP * sheet.total.ap + R_STACK_MANA * sheet.total.mana);

/** An empowered Nether Blade waiting for the next attack (identified by its cast time). */
const wState = simState(() => ({ pending: false, castAt: -1 }));
/** Riftwalk stacks and when they expire. */
const rState = simState((sim) => ({ stacks: 0, until: -1, initial: sim.opt<number>(ID, 'rStartStacks') }));

function riftwalkStacks(sim: SimApi) {
  const st = sim.state(rState);
  if (st.initial > 0) {
    st.stacks = Math.min(R_MAX_STACKS, st.initial);
    st.until = sim.t + R_STACK_DURATION;
    st.initial = 0;
  }
  return st.until >= sim.t ? st.stacks : 0;
}

const chainOf = (ctx: AnalyticContext) => Math.max(1, Math.round(ctx.opt<number>('rChain')));
const haste = (ctx: AnalyticContext, base: number, ult = false) =>
  (base * 100) / (100 + ctx.sheet.total.abilityHaste + (ult ? ctx.sheet.total.ultimateHaste : ctx.sheet.total.basicAbilityHaste));
/** Riftwalk stacks at a cast: a chain of casts from 0 (a combo: from the starting stacks). */
const rStacks = (ctx: AnalyticContext, w: AnalyticWindow) => {
  if (w.fresh) {
    const n = Math.round(w.castsBySlot.R ?? 0);
    const start = Math.min(R_MAX_STACKS, Math.max(0, Math.round(ctx.opt<number>('rStartStacks'))));
    let sum = 0;
    for (let i = 0; i < n; i++) sum += Math.min(R_MAX_STACKS, start + i);
    return n > 0 ? sum / n : 0;
  }
  return Math.min(R_MAX_STACKS, (chainOf(ctx) - 1) / 2);
};

const effect: Effect = {
  id: ID,
  name: 'Kassadin',
  kind: 'kit',
  analytic: {
    // Nether Blade on attacks other than the empowered one.
    damage: (ctx, w) => (ctx.rank('W') > 0 ? [{ source: 'W · Nether Blade', magic: Math.max(0, w.autos - (w.castsBySlot.W ?? 0)) * wOnHit(ctx.sheet.total.ap), onHit: true }] : {}),
  },
  options: [
    {
      id: 'rChain',
      label: 'Riftwalks chained before letting stacks reset (mana)',
      type: 'number',
      default: 3,
      min: 1,
      max: 5,
      step: 1,
      affects: ['damage'],
      help: 'Each Riftwalk within 15 s doubles the next one’s mana cost (40/80/160/320/640); mana is not modelled otherwise. 5 = no limit.',
    },
    {
      id: 'rStartStacks',
      label: 'Riftwalk stacks at the start of the fight',
      type: 'number',
      default: 0,
      min: 0,
      max: R_MAX_STACKS,
      step: 1,
      affects: ['damage'],
    },
    {
      id: 'qShield',
      label: 'Null Sphere magic shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'The empowered Nether Blade attack replaces the passive on-hit damage.',
    'Force Pulse’s cooldown only shrinks from Kassadin’s own casts (not other champions’).',
    'Riftwalk spam is limited by the chain option instead of mana.',
  ],
  hooks: {
    onAttack(sim, h) {
      const rank = sim.rank('W');
      if (rank <= 0) return;
      const st = sim.state(wState);
      const ap = sim.sheet.total.ap;
      if (st.pending && h.basic) {
        st.pending = false;
        sim.restartCooldown('W'); // cooldown starts after the empowered attack (wiki)
        h.addOnHit(hit(ID, 'W', 'W · Nether Blade (empowered)', 'magic', wActive(rank, ap), ['ability', 'onHit']));
        return;
      }
      h.addOnHit(hit(ID, 'W', 'W · Nether Blade', 'magic', wOnHit(ap), ['onHit', 'proc']));
    },
    onCast(sim, slot) {
      if (slot === 'E' || sim.rank('E') <= 0) return;
      sim.setCooldownRemaining('E', Math.max(0, sim.cooldownRemaining('E') - E_REDUCTION));
    },
  },
  defense(ctx) {
    const rank = ctx.rank('Q');
    const shield = ctx.opt<boolean>('qShield') && rank > 0 ? qShield(rank, ctx.sheet.total.ap) : 0;
    return {
      reduction: { magic: P_MAGIC_DR },
      magicShield: shield,
      describe: () => [
        `Void Stone: ${fmt(P_MAGIC_DR * 100)}% magic damage reduction`,
        ...(shield ? [`Null Sphere: ${fmt(shield)} magic shield`] : []),
      ],
    };
  },
};

export const kassadin: ChampionKit = {
  key: 'Kassadin',
  effect,
  passive: {
    name: 'Void Stone',
    icon: kitIcon('Kassadin', 'P'),
    describe() {
      return [`Takes ${fmt(P_MAGIC_DR * 100)}% reduced magic damage.`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['R', 'W', 'AA', 'Q', 'E', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Fires an orb dealing 65–185 (+80% AP) magic damage; grants an 80–200 (+30% AP) magic
    // shield for 1.5 s." Cast time 0.25 s.
    Q: {
      slot: 'Q',
      name: 'Null Sphere',
      icon: kitIcon('Kassadin', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet.total.ap) }),
        restore: (rank, ctx) => [{ type: 'shield', amount: qShield(rank, ctx.sheet.total.ap), inEhp: ctx.opt<boolean>('qShield') }],
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Null Sphere', 'magic', qDamage(rank, sim.sheet.total.ap)));
        });
        shield(sim, 'Kassadin', 'Q', 'Q · Null Sphere', qShield(rank, sim.sheet.total.ap), { inEhp: sim.opt<boolean>(ID, 'qShield') });
      },
      describe(rank, sheet) {
        const ap = sheet.total.ap;
        return [`Magic damage: ${fmt(qDamage(rank, ap))}; magic shield ${fmt(qShield(rank, ap))} for 1.5 s`];
      },
    },
    // "Passive: attacks deal 25 (+10% AP) bonus magic damage on-hit. Active: the next attack within
    // 5 s deals 50–150 (+80% AP) bonus magic damage instead; resets the attack timer."
    W: {
      slot: 'W',
      name: 'Nether Blade',
      icon: kitIcon('Kassadin', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: wActive(rank, ctx.sheet.total.ap) }),
        resets: 1,
        cycleExtra: (_rank, ctx) => 0.25 / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        const st = sim.state(wState);
        const castAt = sim.t;
        st.pending = true;
        st.castAt = castAt;
        sim.resetAttack();
        // If no attack consumes the empowerment within one attack period (combo without AA, or
        // analytical mode), count its damage anyway.
        sim.schedule(Math.min(W_WINDOW, 1 / attacksPerSecond(sim.sheet)), () => {
          if (!st.pending || st.castAt !== castAt) return;
          st.pending = false;
          sim.restartCooldown('W');
          if (sim.target.targetable)
            sim.deal(hit(ID, 'W', 'W · Nether Blade (empowered)', 'magic', wActive(rank, sim.sheet.total.ap), ['ability', 'onHit']));
        });
      },
      describe(rank, sheet) {
        const ap = sheet.total.ap;
        return [`On-hit: ${fmt(wOnHit(ap))} magic; empowered attack: ${fmt(wActive(rank, ap))} magic, resets the attack timer`];
      },
    },
    // "Deals 70–190 (+70% AP) magic damage in a cone. Each ability cast nearby reduces the cooldown
    // by 0.75 s." Cast time 0.25 s.
    E: {
      slot: 'E',
      name: 'Force Pulse',
      icon: kitIcon('Kassadin', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet.total.ap) }),
        aoe: true,
        cc: 1,
        // Each other cast takes 0.75 s off it.
        period: (_rank, ctx, cd) => {
          const q = ctx.rank('Q') > 0 ? 1 / haste(ctx, rankValue(Q_CD, ctx.rank('Q'))) : 0;
          const w = ctx.rank('W') > 0 ? 1 / haste(ctx, W_CD) : 0;
          return cd / (1 + E_REDUCTION * (q + w));
        },
      },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Force Pulse', 'magic', eDamage(rank, sim.sheet.total.ap), ['ability', 'aoe']));
          sim.applyCC('slow', 1);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet.total.ap))}; −0.75 s cooldown per ability cast`];
      },
    },
    // "Blinks, dealing 80/95/110 (+50% AP) (+2% max mana) magic damage; each cast within 15 s adds
    // a stack (max 4) for +35/45/55 (+7% AP) (+1% max mana)." Cast time 0.25 s.
    R: {
      slot: 'R',
      name: 'Riftwalk',
      icon: kitIcon('Kassadin', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx, w) => ({ magic: riftwalkDamage(rank, ctx.sheet, rStacks(ctx, w)) }),
        aoe: true,
        dash: 1,
        // A chain of casts, then the stacks must expire (15 s after the last).
        period: (_rank, ctx, cd) => {
          const n = chainOf(ctx);
          return (R_STACK_DURATION + (n - 1) * cd) / n;
        },
      },
      canCast: (sim) => riftwalkStacks(sim) < Math.max(1, sim.opt<number>(ID, 'rChain')),
      cast(sim, rank) {
        const stacks = riftwalkStacks(sim);
        const st = sim.state(rState);
        st.stacks = Math.min(R_MAX_STACKS, stacks + 1);
        st.until = sim.t + R_STACK_DURATION;
        sim.schedule(R_CAST, () => {
          sim.dash();
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Riftwalk', 'magic', riftwalkDamage(rank, sim.sheet, stacks), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(riftwalkDamage(rank, sheet, 0))}, up to ${fmt(riftwalkDamage(rank, sheet, R_MAX_STACKS))} at 4 stacks`,
        ];
      },
    },
  },
};
