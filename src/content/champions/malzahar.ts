/**
 * Malzahar — values from CommunityDragon malzahar.bin.json (reference/kits/Malzahar.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, byLevelGrowth, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Malzahar';

const Q_BASE = [70, 105, 140, 175, 210];
const Q_SILENCE = [1, 1.25, 1.5, 1.75, 2];
const Q_DELAY = 0.4;
const W_VOIDLING = [12, 14, 16, 18, 20];
const W_DURATION = [8, 8, 9, 9, 10];
const W_SUMMON = 0.5;
const W_MAX_STACKS = 2;
const E_BASE = [80, 115, 150, 185, 220];
const E_CD = [11, 10, 9, 8, 7];
const E_DURATION = 4;
const E_TICK = 0.25;
const R_BEAM = [125, 200, 275];
const R_CD = [140, 110, 80];
const R_CHANNEL = 2.5;
const R_BEAM_TICK = 0.25;
/** Null Zone: 2/3/4% (+0.5% per 100 AP) max health per second, ticking every 0.5 s for 5 s. */
const R_ZONE_PCT = [0.02, 0.03, 0.04];
const R_ZONE_TICK = 0.5;
const R_ZONE_DURATION = 5;
const CAST = 0.25;

/** Void Shift cooldown: 30 / 24 / 18 / 12 s at levels 1 / 6 / 11 / 16. */
const voidShiftCooldown = (level: number) => 30 - 6 * [6, 11, 16].filter((l) => level >= l).length;

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.55 * s.total.ap;
/** Voidling attack: 12–20 + 5–64.5 (level) + 40% bonus AD + 20% AP magic damage. */
const voidlingDamage = (rank: number, s: StatSheet) =>
  rankValue(W_VOIDLING, rank) + byLevelGrowth(5, 64.5, s.level) + 0.4 * (s.total.ad - s.base.ad) + 0.2 * s.total.ap;
/** Voidling attack speed: 0.665 → 0.891 by level. */
const voidlingAS = (level: number) => byLevel(0.665, 0.891, level);
const eTotal = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + 0.8 * s.total.ap;
const rBeam = (rank: number, s: StatSheet) => rankValue(R_BEAM, rank) + 0.8 * s.total.ap;
/** Null Zone % max health per second. */
const rZonePct = (rank: number, s: StatSheet) => rankValue(R_ZONE_PCT, rank) + 0.005 * (s.total.ap / 100);

const st = simState((sim) => ({
  /** Void Swarm stacks (one per Q/E/R cast, max 2). */
  stacks: Math.max(0, Math.min(W_MAX_STACKS, Math.round(sim.opt<number>(ID, 'voidlingStacks')))),
  /** Malefic Visions: expiry, rank of the current application, tick loop generation. */
  eUntil: -1,
  eRank: 0,
  eGen: 0,
}));

/** Malefic Visions applied (or re-applied by E): start a fresh tick loop. */
function applyVisions(sim: SimApi, rank: number) {
  const s = sim.state(st);
  const gen = ++s.eGen;
  s.eUntil = sim.t + E_DURATION;
  s.eRank = rank;
  const tick = () => {
    if (s.eGen !== gen || sim.t > s.eUntil + 1e-9) return;
    if (sim.target.targetable)
      sim.deal(hit(ID, 'E', 'E · Malefic Visions', 'magic', (eTotal(s.eRank, sim.sheet) * E_TICK) / E_DURATION, ['ability', 'dot']));
    if (sim.t + E_TICK <= s.eUntil + 1e-9) sim.schedule(E_TICK, tick, 'dot');
  };
  sim.schedule(E_TICK, tick, 'dot');
}

/** Q and R damage refresh Malefic Visions' duration. */
function refreshVisions(sim: SimApi) {
  const s = sim.state(st);
  if (sim.t <= s.eUntil + 1e-9) s.eUntil = sim.t + E_DURATION;
}

function summonVoidling(sim: SimApi, rank: number) {
  const until = sim.t + rankValue(W_DURATION, rank);
  const attack = () => {
    if (sim.t > until + 1e-9) return;
    // Pet damage that applies spell effects; not ability damage (wiki).
    if (sim.target.targetable) sim.deal(hit(ID, 'W', 'W · Voidling attacks', 'magic', voidlingDamage(rank, sim.sheet), ['proc']));
    sim.schedule(1 / voidlingAS(sim.level), attack, 'dot');
  };
  attack();
}

/** Voidlings per Void Swarm: one, plus a stack per other cast since the last (up to 2). */
const voidlings = (ctx: AnalyticContext, w: AnalyticWindow) => {
  const wc = w.castsBySlot.W ?? 0;
  if (!(wc > 0)) return 0;
  const others = w.casts - wc;
  if (w.fresh) {
    const t = w.castTimes?.W?.[0] ?? 0;
    const before = (['Q', 'E', 'R'] as const).reduce((a, k) => a + (w.castTimes?.[k] ?? []).filter((x) => x < t).length, 0);
    return 1 + Math.min(W_MAX_STACKS, Math.round(ctx.opt<number>('voidlingStacks')) + before);
  }
  return 1 + Math.min(W_MAX_STACKS, others / wc);
};
const voidlingAttacks = (rank: number, ctx: AnalyticContext) => Math.floor(rankValue(W_DURATION, rank) * voidlingAS(ctx.level) + 1e-9) + 1;

const effect: Effect = {
  id: ID,
  name: 'Malzahar',
  kind: 'kit',
  analytic: {},
  options: [
    {
      id: 'voidlingStacks',
      label: 'Void Swarm stacks at fight start',
      type: 'number',
      default: 2,
      min: 0,
      max: 2,
      step: 1,
      affects: ['damage'],
      help: 'Each other spell cast stores a stack (max 2, kept until death); Void Swarm summons 1 Voidling + 1 per stack.',
    },
  ],
  notes: [
    'Voidlings attack the target for their full duration.',
    'Void Shift (90% damage reduction until hit) is not counted in eHP.',
  ],
  hooks: {
    onCast(sim, slot) {
      if (slot === 'W') return;
      const s = sim.state(st);
      s.stacks = Math.min(W_MAX_STACKS, s.stacks + 1);
    },
  },
};

export const malzahar: ChampionKit = {
  key: 'Malzahar',
  effect,
  passive: {
    name: 'Void Shift',
    icon: kitIcon('Malzahar', 'P'),
    describe(_sheet, level) {
      return [
        '90% damage reduction and crowd-control immunity when not recently hit.',
        `Cooldown: ${voidShiftCooldown(level)} s`,
      ];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['W', 'E', 'Q', 'R', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'W', 'AA'],
  abilities: {
    // Call of the Void: "after 0.4 s, deals 70–210 (+55% AP) magic damage and silences for 1–2 s.
    // Refreshes Malefic Visions." Cast time 0.25 s.
    Q: {
      slot: 'Q',
      name: 'Call of the Void',
      icon: kitIcon('Malzahar', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => 6,
      lockout: () => CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.schedule(CAST + Q_DELAY, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Call of the Void', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('silence', rankValue(Q_SILENCE, rank));
          refreshVisions(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))} · silence ${rankValue(Q_SILENCE, rank)} s`];
      },
    },
    // Void Swarm: "Passive: casting other abilities stores a stack (max 2). Active: summons a
    // Voidling plus one per stack, 0.5 s apart. Voidlings last 8–10 s and attack for 12–20
    // (+5–64.5 by level) (+40% bonus AD) (+20% AP) magic damage (0.665–0.891 attack speed)."
    W: {
      slot: 'W',
      name: 'Void Swarm',
      icon: kitIcon('Malzahar', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => 8,
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx, w) => ({ magic: voidlings(ctx, w) * voidlingAttacks(rank, ctx) * voidlingDamage(rank, ctx.sheet) }),
        hits: 0,
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const count = 1 + s.stacks;
        s.stacks = 0;
        for (let i = 1; i <= count; i++) sim.schedule(i * W_SUMMON, () => summonVoidling(sim, rank));
      },
      describe(rank, sheet) {
        return [
          `Voidling attack: ${fmt(voidlingDamage(rank, sheet))} magic, ${fmt(voidlingAS(sheet.level), 3)} attacks/s for ${rankValue(W_DURATION, rank)} s`,
          'Summons 1 Voidling + 1 per stack (max 3).',
        ];
      },
    },
    // Malefic Visions: "deals 80–220 (+80% AP) magic damage over 4 seconds (every 0.25 s).
    // Call of the Void and Nether Grasp refresh its duration." Cast time 0.25 s.
    E: {
      slot: 'E',
      name: 'Malefic Visions',
      icon: kitIcon('Malzahar', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => CAST,
      analytic: {
        // Malefic Visions burns for 4 s; Call of the Void and Nether Grasp refresh it.
        damage: (rank, ctx, w) => {
          const e = w.castsBySlot.E ?? 0;
          const extra = (w.castsBySlot.Q ?? 0) * 0.5 + (w.castsBySlot.R ?? 0);
          const up = w.fresh ? Math.min(w.duration + E_DURATION, E_DURATION * (1 + extra / Math.max(1, e))) : (uptime(e + extra, w, E_DURATION) * w.duration) / Math.max(1e-9, e);
          return { magic: (eTotal(rank, ctx.sheet) * up) / E_DURATION };
        },
        hits: E_DURATION / E_TICK,
      },
      cast(sim, rank) {
        sim.schedule(CAST, () => {
          if (sim.target.targetable) applyVisions(sim, rank);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eTotal(rank, sheet))} over ${E_DURATION} s (refreshed by Q and R)`];
      },
    },
    // Nether Grasp: "suppresses for 2.5 s, dealing 125/200/275 (+80% AP) magic damage over the
    // channel, and creates a Null Zone dealing 2/3/4% (+0.5% per 100 AP) max health per second
    // for 5 s."
    R: {
      slot: 'R',
      name: 'Nether Grasp',
      icon: kitIcon('Malzahar', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CHANNEL,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'R · Nether Grasp', magic: rBeam(rank, ctx.sheet) },
          { source: 'R · Null Zone', magic: (R_ZONE_DURATION / R_ZONE_TICK) * rZonePct(rank, ctx.sheet) * R_ZONE_TICK * ctx.target.maxHealth, aoe: true },
        ],
        hits: R_CHANNEL / R_BEAM_TICK + R_ZONE_DURATION / R_ZONE_TICK,
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        if (!sim.target.targetable) return;
        sim.applyCC('suppress', R_CHANNEL);
        const beamTicks = Math.round(R_CHANNEL / R_BEAM_TICK);
        for (let i = 1; i <= beamTicks; i++)
          sim.schedule(i * R_BEAM_TICK, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'R', 'R · Nether Grasp', 'magic', rBeam(rank, sim.sheet) / beamTicks));
            refreshVisions(sim);
          });
        const zoneTicks = Math.round(R_ZONE_DURATION / R_ZONE_TICK);
        for (let i = 1; i <= zoneTicks; i++)
          sim.schedule(
            i * R_ZONE_TICK,
            () => {
              if (!sim.target.targetable) return;
              const raw = rZonePct(rank, sim.sheet) * R_ZONE_TICK * sim.target.maxHp;
              sim.deal(hit(ID, 'R', 'R · Null Zone', 'magic', raw, ['ability', 'aoe', 'dot']));
            },
            'dot',
          );
      },
      describe(rank, sheet, target) {
        const pct = rZonePct(rank, sheet);
        return [
          `Beam: ${fmt(rBeam(rank, sheet))} magic over ${R_CHANNEL} s (suppress)`,
          `Null Zone: ${fmt(pct * 100, 2)}% max health per second = ${fmt(pct * R_ZONE_DURATION * target.maxHealth)} over ${R_ZONE_DURATION} s`,
        ];
      },
    },
  },
};
