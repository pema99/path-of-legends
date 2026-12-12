/**
 * Maokai — values from CommunityDragon maokai.bin.json (reference/kits/Maokai.json, 16.24),
 * mechanics from the League Wiki.
 */
import { procs } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type StatSheet, type AnalyticContext } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Maokai';

const Q_BASE = [75, 120, 165, 210, 255];
const Q_PCT = [0.025, 0.03, 0.035, 0.04, 0.045];
const Q_CD = [7, 6.5, 6, 5.5, 5];
const Q_CAST = 0.3;
const Q_LOCKOUT = 0.375; // 0.3 s cast + 0.075 s lockout (wiki)
const W_BASE = [60, 85, 110, 135, 160];
const W_ROOT = [1, 1.1, 1.2, 1.3, 1.4];
const W_CD = [14, 13, 12, 11, 10];
/** Twisted Advance: 1300 dash speed over up to 525 units. */
const W_DASH = 0.4;
const E_BASE = [50, 75, 100, 125, 150];
const E_EMP = [100, 150, 200, 250, 300];
const E_CD = [18, 17, 16, 15, 14];
const E_CAST = 0.25;
/** Sapling flight (1500 speed), growth (0.5 s) and the short chase to the target. */
const E_ARRIVE = 1;
const E_EMP_TICK = 0.75;
const R_BASE = [150, 225, 300];
const R_CD = [130, 110, 90];
const R_CAST = 0.5;
/** The wall accelerates from 100 to 750 speed: about 1 s to reach a target ~700 units away. */
const R_TRAVEL = 1;
const R_ROOT = 1.5;

/** Sap Magic heal: 4% + 0.2%/level until 6, then +0.65%/level max health. */
const sapHealPct = (level: number) => 3.8 + 0.2 * Math.min(level, 6) + 0.65 * Math.max(0, level - 6);
/** Sap Magic cooldown 30 → 20 s by level, 4 s shorter per ability cast; it won't trigger above 95% health. */
const sapCooldown = (level: number) => byLevel(30, 20, level);
const SAP_REFUND = 4;
const sapState = simState(() => ({ readyAt: 0 }));

const qDamage = (rank: number, s: StatSheet, maxHp: number) =>
  rankValue(Q_BASE, rank) + 0.5 * s.total.ap + rankValue(Q_PCT, rank) * maxHp;
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + 0.4 * s.total.ap;
const eNormal = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + 0.25 * s.total.ap + 0.05 * bonus(s, 'health');
/** Empowered (brush) sapling total against champions: explosion + 2 attached hits, a third each. */
const eEmpowered = (rank: number, s: StatSheet) => rankValue(E_EMP, rank) + 0.5 * s.total.ap + 0.1 * bonus(s, 'health');
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + 0.75 * s.total.ap;

const empoweredSapling = (ctx: AnalyticContext) => ctx.opt<string>('sapling') === 'brush';

const effect: Effect = {
  id: ID,
  name: 'Maokai',
  kind: 'kit',
  analytic: {
    // Sap Magic: an attack heals every 30–20 s, 4 s sooner per cast (below 95% health).
    restore: (ctx, w) => {
      if (ctx.setting<number>('selfHealthPct') > 95) return [];
      const icd = sapCooldown(ctx.level) / (1 + SAP_REFUND * (w.casts / Math.max(1e-9, w.duration)));
      return [{ type: 'heal', source: 'P · Sap Magic', amount: procs(w.autos, w, icd) * (sapHealPct(ctx.level) / 100) * ctx.sheet.total.health }];
    },
  },
  options: [
    {
      id: 'sapling',
      label: 'Sapling Toss',
      type: 'select',
      default: 'normal',
      choices: [
        { value: 'normal', label: 'Thrown at the target' },
        { value: 'brush', label: 'Empowered (placed in brush)' },
      ],
      affects: ['damage'],
      help: 'Saplings placed in brush deal double damage, part of it over 1.5 s.',
    },
  ],
  notes: [
    'Saplings reach the target 1 s after the cast; Nature’s Grasp hits 1 s after its cast.',
  ],
  hooks: {
    onCast(sim) {
      sim.state(sapState).readyAt -= SAP_REFUND;
    },
    onAttack(sim, h) {
      const s = sim.state(sapState);
      if (!h.basic || sim.t + 1e-9 < s.readyAt || sim.setting<number>('selfHealthPct') > 95) return;
      s.readyAt = sim.t + sapCooldown(sim.level);
      heal(sim, 'Maokai', 'P', 'P · Sap Magic', (sapHealPct(sim.level) / 100) * sim.sheet.total.health);
    },
  },
};

export const maokai: ChampionKit = {
  key: 'Maokai',
  effect,
  passive: {
    name: 'Sap Magic',
    icon: kitIcon('Maokai', 'P'),
    describe(_sheet, level) {
      return [`Every ${fmt(sapCooldown(level), 1)} s (−4 s per ability cast) the next attack heals ${fmt(sapHealPct(level), 2)}% max health, below 95% health`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'W', 'Q', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // Bramble Smash: "deals 75–255 (+50% AP) (+2.5–4.5% target max health) magic damage, knocks
    // back and stuns nearby enemies for 0.5 s." Cast time 0.3 s.
    Q: {
      slot: 'Q',
      name: 'Bramble Smash',
      icon: kitIcon('Maokai', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_LOCKOUT,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet, ctx.target.maxHealth) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Bramble Smash', 'magic', qDamage(rank, sim.sheet, sim.target.maxHp), ['ability', 'aoe']));
          sim.applyCC('stun', 0.5);
        });
      },
      describe(rank, sheet, target) {
        return [
          `Magic damage: ${fmt(rankValue(Q_BASE, rank) + 0.5 * sheet.total.ap)} + ${fmt(rankValue(Q_PCT, rank) * 100, 1)}% max health = ${fmt(qDamage(rank, sheet, target.maxHealth))}`,
        ];
      },
    },
    // Twisted Advance: "dashes to the target, untargetable, dealing 60–160 (+40% AP) magic damage
    // and rooting for 1–1.4 seconds."
    W: {
      slot: 'W',
      name: 'Twisted Advance',
      icon: kitIcon('Maokai', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_DASH,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1, dash: 1 },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(W_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Twisted Advance', 'magic', wDamage(rank, sim.sheet)));
          sim.applyCC('root', rankValue(W_ROOT, rank));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))} · root ${rankValue(W_ROOT, rank)} s`];
      },
    },
    // Sapling Toss: "explodes for 50–150 (+25% AP) (+5% bonus health) magic damage, slowing 45%.
    // In brush: 100–300 (+50% AP) (+10% bonus health) against champions: a third on explosion,
    // the rest from two saplings that attach for 1.5 s."
    E: {
      slot: 'E',
      name: 'Sapling Toss',
      icon: kitIcon('Maokai', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: empoweredSapling(ctx) ? eEmpowered(rank, ctx.sheet) : eNormal(rank, ctx.sheet) }),
        aoe: true,
        hits: (_rank, ctx) => (empoweredSapling(ctx) ? 3 : 1),
        cc: 1,
      },
      cast(sim, rank) {
        const empowered = sim.opt<string>(ID, 'sapling') === 'brush';
        sim.schedule(E_ARRIVE, () => {
          if (!sim.target.targetable) return;
          sim.applyCC('slow', 2);
          if (!empowered) {
            sim.deal(hit(ID, 'E', 'E · Sapling Toss', 'magic', eNormal(rank, sim.sheet), ['ability', 'aoe']));
            return;
          }
          const part = () => eEmpowered(rank, sim.sheet) / 3;
          sim.deal(hit(ID, 'E', 'E · Sapling Toss (empowered)', 'magic', part(), ['ability', 'aoe']));
          for (let i = 1; i <= 2; i++)
            sim.schedule(
              i * E_EMP_TICK,
              () => {
                if (sim.target.targetable)
                  sim.deal(hit(ID, 'E', 'E · Sapling Toss (empowered)', 'magic', part(), ['ability', 'aoe', 'dot']));
              },
              'dot',
            );
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eNormal(rank, sheet))} · in brush ${fmt(eEmpowered(rank, sheet))} vs champions`];
      },
    },
    // Nature's Grasp: "a wall of brambles advances, dealing 150/225/300 (+75% AP) magic damage
    // and rooting for 0.75–2.25 s (by distance)." Cast time 0.5 s.
    R: {
      slot: 'R',
      name: 'Nature’s Grasp',
      icon: kitIcon('Maokai', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(R_CAST + R_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Nature’s Grasp', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('root', R_ROOT);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))} · root 0.75–2.25 s (by distance)`];
      },
    },
  },
};
