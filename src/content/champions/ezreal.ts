/**
 * Ezreal — numbers from CommunityDragon game data (reference/kits/Ezreal.json, 16.24),
 * mechanics from the League Wiki.
 */
import { stacksOf } from '../../engine/analytic';
import { bonus, simState, type AbilitySlot, type ChampionKit, type DamageInstance, type Effect, type SimApi, type StatSheet, type AnalyticContext } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Ezreal';

const P_AS = 10; // bonus attack speed % per stack
const P_MAX = 5;
const P_DURATION = 6;
const P_BUFF = 'ezreal.risingSpellForce';

const Q_BASE = [20, 45, 70, 95, 120];
const Q_AD = 1.3;
const Q_AP = 0.4;
const Q_CD = [5.5, 5.25, 5, 4.75, 4.5];
const Q_REFUND = 1.5; // seconds off every ability cooldown on hit
const Q_CAST = 0.25;

const W_BASE = [80, 135, 190, 245, 300];
const W_BAD = 1.15;
const W_AP = 1;
const W_CD = 8;
const W_CAST = 0.25;
const W_MARK_DURATION = 4;

const E_BASE = [80, 130, 180, 230, 280];
const E_BAD = 0.6;
const E_AP = 0.75;
const E_CD = [26, 23, 20, 17, 14];
const E_CAST = 0.25;

const R_BASE = [350, 600, 850];
const R_BAD = 1.1;
const R_AP = 1.2;
const R_CD = [120, 105, 90];
const R_CAST = 1;

const SLOTS: AbilitySlot[] = ['Q', 'W', 'E', 'R'];

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AD * s.total.ad + Q_AP * s.total.ap;
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + W_BAD * bonus(s, 'ad') + W_AP * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_BAD * bonus(s, 'ad') + E_AP * s.total.ap;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_BAD * bonus(s, 'ad') + R_AP * s.total.ap;

const st = simState(() => ({ stacks: 0, stacksUntil: -1, wMarkUntil: -1 }));

/** Rising Spell Force: +10% attack speed per ability hit, up to 5 stacks, 6 s (refreshed). */
function addStack(sim: SimApi) {
  const s = sim.state(st);
  s.stacks = s.stacksUntil >= sim.t ? Math.min(P_MAX, s.stacks + 1) : 1;
  s.stacksUntil = sim.t + P_DURATION;
  sim.setBuff(P_BUFF, [{ stat: 'attackSpeed', op: 'add', value: P_AS * s.stacks, kind: 'buff', source: 'Rising Spell Force' }], P_DURATION);
}

/** Essence Flux detonation, if the target is marked (consumes the mark). */
function detonate(sim: SimApi): DamageInstance | undefined {
  const s = sim.state(st);
  if (s.wMarkUntil < sim.t) return undefined;
  s.wMarkUntil = -1;
  return hit(ID, 'W', 'W · Essence Flux', 'magic', wDamage(sim.rank('W'), sim.sheet));
}

/** An ability (other than Mystic Shot, which detonates through its on-hits) hitting the target. */
function abilityHit(sim: SimApi, inst: DamageInstance) {
  sim.deal(inst);
  const w = detonate(sim);
  if (w) sim.deal(w);
  addStack(sim);
}

const haste = (ctx: AnalyticContext, base: number) => (base * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);
/** Mystic Shot's time between casts: its cooldown less its own 1.5 s refund. */
const qPeriod = (ctx: AnalyticContext) => Math.max(Q_CAST, haste(ctx, rankValue(Q_CD, Math.max(1, ctx.rank('Q')))) - Q_REFUND);

const effect: Effect = {
  id: ID,
  name: 'Ezreal',
  kind: 'kit',
  analytic: {
    stats: (_ctx, w) => {
      const n = stacksOf(w.abilityHits, w, P_DURATION, P_MAX);
      return n > 0 ? [{ stat: 'attackSpeed', op: 'add', value: P_AS * n, kind: 'buff', source: 'Rising Spell Force' }] : [];
    },
    // Every Mystic Shot hit takes 1.5 s off the other cooldowns.
    cooldownRate: (ctx, slot) => (slot === 'Q' || ctx.rank('Q') <= 0 ? 1 : 1 + Q_REFUND / qPeriod(ctx)),
  },
  notes: ['Projectile travel time is ignored: every skillshot lands at the end of its cast.'],
  hooks: {
    onAttack(sim, h) {
      // Attacks and Mystic Shot (which applies on-hits) detonate Essence Flux.
      const w = detonate(sim);
      if (w) h.addOnHit(w);
    },
  },
};

export const ezreal: ChampionKit = {
  key: 'Ezreal',
  effect,
  passive: {
    name: 'Rising Spell Force',
    icon: kitIcon('Ezreal', 'P'),
    describe() {
      return ['Each ability hit: +10% attack speed for 6 s, up to 5 stacks (+50%).'];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['W', 'Q', 'AA', 'E', 'AA', 'Q', 'AA', 'R'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Ezreal fires a bolt dealing 20–120 (+130% AD) (+40% AP) physical damage and applying on-hit
    // effects. Hitting an enemy reduces all of his ability cooldowns by 1.5 seconds."
    Q: {
      slot: 'Q',
      name: 'Mystic Shot',
      icon: kitIcon('Ezreal', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }), attacks: 1, period: (_rank, ctx) => qPeriod(ctx) },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          // Applies on-hit and on-attack effects; does not crit.
          sim.strike(hit(ID, 'Q', 'Q · Mystic Shot', 'physical', qDamage(rank, sim.sheet)));
          addStack(sim);
          for (const slot of SLOTS) {
            const left = sim.cooldownRemaining(slot);
            if (left > 0) sim.setCooldownRemaining(slot, left - Q_REFUND);
          }
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet))}, applies on-hit; −1.5 s to all cooldowns on hit`];
      },
    },
    // "Ezreal fires an orb that marks the first champion hit for 4 s. Ezreal's next attack or ability
    // on it detonates the mark for 80–300 (+115% bonus AD) (+100% AP) magic damage."
    W: {
      slot: 'W',
      name: 'Essence Flux',
      icon: kitIcon('Ezreal', 'W'),
      maxRank: 5,
      // The orb itself deals no damage; the detonation is counted when a later hit consumes the mark.
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => W_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }) },
      cast(sim) {
        sim.schedule(W_CAST, () => {
          if (!sim.target.targetable) return;
          sim.state(st).wMarkUntil = sim.t + W_MARK_DURATION;
          addStack(sim);
        });
      },
      describe(rank, sheet) {
        return [`Detonation: ${fmt(wDamage(rank, sheet))} magic (next attack or ability within 4 s)`];
      },
    },
    // "Ezreal blinks up to 475 units, then fires a homing bolt at the nearest enemy (preferring
    // Essence Flux targets) dealing 80–280 (+60% bonus AD) (+75% AP) magic damage."
    E: {
      slot: 'E',
      name: 'Arcane Shift',
      icon: kitIcon('Ezreal', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), dash: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => {
          sim.dash();
          if (!sim.target.targetable) return;
          abilityHit(sim, hit(ID, 'E', 'E · Arcane Shift', 'magic', eDamage(rank, sim.sheet)));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}`];
      },
    },
    // "After 1 s, Ezreal fires a global barrage dealing 350/600/850 (+110% bonus AD) (+120% AP) magic
    // damage to champions (less to minions and monsters)."
    R: {
      slot: 'R',
      name: 'Trueshot Barrage',
      icon: kitIcon('Ezreal', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          abilityHit(sim, hit(ID, 'R', 'R · Trueshot Barrage', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}`];
      },
    },
  },
};
