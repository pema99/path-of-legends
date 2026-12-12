/**
 * Lux — values from CommunityDragon lux.bin.json (reference/kits/Lux.json, 16.24),
 * mechanics from the League Wiki.
 */
import { nextAttacks } from '../../engine/analytic';
import type { AnalyticWindow, ChampionKit, Effect, SimApi, StatSheet } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Lux';
const ILLUM = 'lux.illumination';
const ILLUM_DURATION = 6;

const Q_BASE = [80, 120, 160, 200, 240];
const W_SHIELD = [40, 55, 70, 85, 100];
const W_CD = [12, 11.5, 11, 10.5, 10];
const E_BASE = [65, 115, 165, 215, 265];
const E_CD = [10, 9.5, 9, 8.5, 8];
const R_BASE = [300, 400, 500];
const R_CD = [60, 50, 40];
const CAST = 0.25;
const R_CAST = 1;
/** Fixed travel times: Light Binding (1200 speed), Lucent Singularity (1300 speed) at ~600–800 units. */
const Q_TRAVEL = 0.5;
const E_TRAVEL = 0.6;

/** Illumination: 20 + 10 per level (30–200, CDragon ByCharLevel) + 35% AP. */
export const illumination = (s: StatSheet) => 20 + 10 * s.level + 0.35 * s.total.ap;
const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.75 * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + 0.8 * s.total.ap;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + 1.2 * s.total.ap;
const wShield = (rank: number, s: StatSheet) =>
  (rankValue(W_SHIELD, rank) + 0.4 * s.total.ap);

/** A damaging spell hit: mark the target with Illumination (refreshing it). */
const illuminate = (sim: SimApi) => sim.target.setStacks(ILLUM, 1, ILLUM_DURATION);

/** Illuminations spent by attacks (each Light Binding, Lucent Singularity and Final Spark applies one). */
const illuminated = (w: AnalyticWindow) => nextAttacks((w.castsBySlot.Q ?? 0) + (w.castsBySlot.E ?? 0) + (w.castsBySlot.R ?? 0), w);
/** Final Spark detonating an illumination no attack spent (a combo, from the timeline). */
const sparkPops = (w: AnalyticWindow) => {
  const r = w.castTimes?.R?.[0];
  if (r === undefined) return 0;
  const marks = [...(w.castTimes?.Q ?? []), ...(w.castTimes?.E ?? [])].filter((t) => t < r && t > r - ILLUM_DURATION);
  if (!marks.length) return 0;
  const last = Math.max(...marks);
  return (w.autoTimes ?? []).some((a) => a > last && a < r) ? 0 : 1;
};

const effect: Effect = {
  id: ID,
  name: 'Lux',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'P · Illumination', magic: (illuminated(w) + sparkPops(w)) * illumination(ctx.sheet), onHit: true }],
  },
  options: [
    {
      id: 'wShield',
      label: 'Prismatic Barrier in eHP',
      type: 'select',
      default: 'both',
      choices: [
        { value: 'off', label: 'Ignore' },
        { value: 'one', label: 'Outgoing pass only' },
        { value: 'both', label: 'Outgoing and return pass' },
      ],
      affects: ['ehp'],
      help: 'Lux is shielded by the wand on the way out and again when it returns (stacks up to twice).',
    },
  ],
  notes: [
    'Skillshots land after a fixed travel time (Light Binding 0.5 s, Lucent Singularity 0.6 s).',
    'Lucent Singularity is detonated as soon as it lands (recast in flight).',
  ],
  hooks: {
    onAttack(sim, h) {
      if (sim.target.getStacks(ILLUM) <= 0) return;
      sim.target.clearStacks(ILLUM);
      h.addOnHit({ source: 'P · Illumination', effectId: ID, type: 'magic', raw: illumination(sim.sheet), tags: ['onHit'], slot: 'P' });
    },
  },
  defense(ctx) {
    const mode = ctx.opt<string>('wShield');
    const rank = ctx.rank('W');
    if (mode === 'off' || rank <= 0) return undefined;
    const passes = mode === 'both' ? 2 : 1;
    const shield = passes * wShield(rank, ctx.sheet);
    return { shield, describe: () => [`Prismatic Barrier: ${fmt(shield)} shield (${passes}×)`] };
  },
};

export const lux: ChampionKit = {
  key: 'Lux',
  effect,
  passive: {
    name: 'Illumination',
    icon: kitIcon('Lux', 'P'),
    describe(sheet) {
      return [
        `Damaging spells mark the target for ${ILLUM_DURATION} s; basic attacks and Final Spark consume it.`,
        `Detonation: ${fmt(illumination(sheet))} magic (${20 + 10 * sheet.level} + 35% AP)`,
      ];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['Q', 'AA', 'E', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'AA', 'W'],
  abilities: {
    // Light Binding: "deals 80–240 (+75% AP) magic damage to the first two enemies hit and roots
    // them for 2 seconds." Cast time 0.25 s, 1200 speed.
    Q: {
      slot: 'Q',
      name: 'Light Binding',
      icon: kitIcon('Lux', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => 10,
      lockout: () => CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Light Binding', 'magic', qDamage(rank, sim.sheet)));
          sim.applyCC('root', 2);
          illuminate(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))} · root 2 s`];
      },
    },
    // Prismatic Barrier: "shields Lux and allies hit for 40–100 (+40% AP) for 2.5 s, on the way
    // out and on the way back (stacks up to twice)." Shield only: counted in eHP.
    W: {
      slot: 'W',
      name: 'Prismatic Barrier',
      icon: kitIcon('Lux', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => CAST,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [
          { type: 'shield', amount: wShield(rank, ctx.sheet), inEhp: ctx.opt<string>('wShield') !== 'off' },
          { type: 'shield', amount: wShield(rank, ctx.sheet), ally: true },
        ],
      },
      cast(sim, rank) {
        sim.schedule(CAST, () => {
          shield(sim, 'Lux', 'W', 'W · Prismatic Barrier', wShield(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'wShield') });
          shield(sim, 'Lux', 'W', 'W · Prismatic Barrier', wShield(rank, sim.sheet), { ally: true });
        });
      },
      describe(rank, sheet) {
        return [`Shield: ${fmt(wShield(rank, sheet))} per pass (up to 2 passes)`];
      },
    },
    // Lucent Singularity: "slows by 25–45%; detonates after 5 s or on recast, dealing 65–265
    // (+80% AP) magic damage." Cast time 0.25 s, 1300 speed.
    E: {
      slot: 'E',
      name: 'Lucent Singularity',
      icon: kitIcon('Lux', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.schedule(CAST, () => sim.applyCC('slow', 1));
        sim.schedule(CAST + E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Lucent Singularity', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          illuminate(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))} on detonation`];
      },
    },
    // Final Spark: "after 1 s, fires a beam dealing 300/400/500 (+120% AP) magic damage. Detonates
    // Illumination, then applies it again." Kill cooldown refund (30–50%) not modelled.
    R: {
      slot: 'R',
      name: 'Final Spark',
      icon: kitIcon('Lux', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true, lockout: () => R_CAST },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Final Spark', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          if (sim.target.getStacks(ILLUM) > 0)
            sim.deal(hit(ID, 'P', 'P · Illumination', 'magic', illumination(sim.sheet), ['proc']));
          illuminate(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))} · detonates and reapplies Illumination`];
      },
    },
  },
};
