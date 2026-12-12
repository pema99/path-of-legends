/**
 * Locke — numbers from CommunityDragon game data (reference/kits/Locke.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Locke/*, V26.22).
 */
import { uptime } from '../../engine/analytic';
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Locke';

// Silver Stake
const P_RAMP_STEP = 0.05; // +1/14 (7.14%) per 5% target missing health...
const P_RAMP_STEPS = 14; // ...reaching +100% at 70% missing health

// Ritual Nails
const Q_NAIL = [40, 48, 56, 64, 72]; // BaseMissileDamage, + 20% AP
const Q_MARK = [15, 22, 29, 36, 43]; // MarkDamage
const Q_MARK_AP = [0.25, 0.275, 0.3, 0.325, 0.35]; // MarkRatio
const Q_MARK_BONUS_PER_STACK = 0.2; // TwoMarkBonusPercent 20, ThreeMarkBonusPercent 40
const Q_CD = [10, 9, 8, 7, 6];
const Q_CAST = 0.25;
const Q_GAP = 0.5; // static cooldown between nails
const Q_NAILS = 3; // Ammo
const Q_STACKS = 'locke.soulNails';
const Q_STACK_DURATION = 4;

// Soul Ignition. The bin's LockeW spell lists cooldown 20–12 and a damaging LockeWRecast;
// Data Dragon and the wiki agree on 18–14 and a recast that only heals, so those are used.
const W_CD = [18, 17, 16, 15, 14];
const W_DURATION = 5;
const W_BUFF = 'locke.soulIgnition';

// Ashen Pursuit
const E_BLINK = [40, 55, 70, 85, 100]; // BaseOnHitDamage, + 50% AP
const E_DASH = [40, 60, 80, 100, 120]; // BaseDashDamage, + 40% AP
const E_CD = 10;
const E_CAST = 0.175; // game data castTime (the wiki lists 0.5 s with a 0.175 s queue threshold)
const E_DASH_DELAY = 0.1 + 0.25; // E2AttackDelay + LockeEAttack cast time

// Purgatory
const R_BASE = [150, 225, 300];
const R_CD = [120, 100, 80];
const R_CAST = 0.25; // game data castTime (wiki: 0.5)
const R_IMPACT = 0.5 + 0.25; // totem travel + landing delay
const R_EXECUTE = [0.1, 0.11, 0.12];
const R_EXECUTE_PER_STACK = 0.005;
const R_MARK = 'locke.purgatory';
const R_MARK_DURATION = 5;

/** Silver Stake: 5–40 (+10% AP), +7.14% per 5% target missing health, doubled at 70%. */
export function silverStake(sheet: StatSheet, missingPct: number) {
  const base = byLevel(5, 40, sheet.level) + 0.1 * sheet.total.ap;
  const steps = Math.min(P_RAMP_STEPS, Math.floor(Math.max(0, missingPct) / P_RAMP_STEP + 1e-9));
  return base * (1 + steps / P_RAMP_STEPS);
}

const nailDamage = (rank: number, sheet: StatSheet) => rankValue(Q_NAIL, rank) + 0.2 * sheet.total.ap;
/** Soul Nails consumption: n × (1 + 20% × (n − 1)) × one-stack damage. */
export function markDamage(rank: number, sheet: StatSheet, stacks: number) {
  const one = rankValue(Q_MARK, rank) + rankValue(Q_MARK_AP, rank) * sheet.total.ap;
  return stacks * (1 + Q_MARK_BONUS_PER_STACK * (stacks - 1)) * one;
}
const blinkDamage = (rank: number, sheet: StatSheet) => rankValue(E_BLINK, rank) + 0.5 * sheet.total.ap;
const dashDamage = (rank: number, sheet: StatSheet) => rankValue(E_DASH, rank) + 0.4 * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + 0.6 * sheet.total.ap;
export const executeThreshold = (rank: number, sealed: number) =>
  rankValue(R_EXECUTE, rank) + R_EXECUTE_PER_STACK * Math.max(0, sealed);

const nailsThrown = (sim: SimApi) =>
  Math.min(Q_NAILS, Math.max(1, Math.round(sim.opt<number>(ID, 'qNails'))));

const st = simState(() => ({ executing: false }));

function executeCheck(sim: SimApi) {
  const t = sim.target;
  if (!t.hasDebuff(R_MARK) || t.hp <= 0 || !t.targetable) return;
  const s = sim.state(st);
  if (s.executing) return;
  if (t.hp > executeThreshold(sim.rank('R'), sim.opt<number>(ID, 'sealed')) * t.maxHp) return;
  s.executing = true;
  sim.deal(hit(ID, 'R', 'R · Execute', 'true', t.hp));
  s.executing = false;
}

const nailsOf = (ctx: AnalyticContext) => Math.min(Q_NAILS, Math.max(1, Math.round(ctx.opt<number>('qNails'))));
const thresholdOf = (ctx: AnalyticContext) => executeThreshold(Math.max(1, ctx.rank('R')), ctx.opt<number>('sealed'));

const effect: Effect = {
  id: ID,
  name: 'Locke',
  kind: 'kit',
  analytic: {
    late: true,
    damage: (ctx, w) => {
      const parts = [{ source: 'P · Silver Stake', magic: w.attacks * silverStake(ctx.sheet, Math.max(0, 1 - ctx.targetHp)), onHit: true }];
      // Purgatory: executes below the threshold while marked (5 s).
      const r = w.castsBySlot.R ?? 0;
      if (ctx.rank('R') > 0 && r > 0) {
        const thr = thresholdOf(ctx);
        const execute = w.fresh
          ? ctx.targetHpEnd <= thr ? ctx.targetHpEnd * ctx.target.maxHealth : 0
          : (thr * ctx.dealt * uptime(r, w, R_MARK_DURATION)) / Math.max(1e-9, 1 - thr);
        parts.push({ source: 'R · Execute', true: execute } as never);
      }
      return parts;
    },
    stats: (ctx, w) => {
      const up = ctx.rank('W') > 0 ? uptime(w.castsBySlot.W ?? 0, w, W_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * byLevel(40, 70, ctx.level), kind: 'buff', source: 'Soul Ignition' }] : [];
    },
  },
  options: [
    {
      id: 'qNails',
      label: 'Ritual Nails thrown per cast (all hit)',
      type: 'number',
      default: 3,
      min: 1,
      max: 3,
      step: 1,
      affects: ['damage'],
      help: 'Each nail not thrown refunds 10–40% (by level) of the cooldown.',
    },
    {
      id: 'sealed',
      label: 'Sealed Champion stacks',
      type: 'number',
      default: 0,
      min: 0,
      max: 30,
      step: 1,
      affects: ['damage'],
      help: 'Permanent; one per champion executed by Purgatory. +0.5% execute threshold each.',
    },
  ],
  notes: [
    'One Ritual Nails press throws all its nails (0.5 s apart); the next attack consumes them.',
    'Ashen Pursuit’s dash follows the blink right away, replacing the next attack.',
  ],
  hooks: {
    onAttack(sim, h) {
      // Silver Stake: on-hit, so the Ashen Pursuit dash (which applies on-hits) gets it too.
      const missing = 1 - sim.target.hp / sim.target.maxHp;
      h.addOnHit(hit(ID, 'P', 'P · Silver Stake', 'magic', silverStake(sim.sheet, missing), ['onHit']));
      // Soul Nails: the next attack or Ashen Pursuit consumes all stacks.
      const stacks = sim.target.getStacks(Q_STACKS);
      if (stacks > 0) {
        sim.target.clearStacks(Q_STACKS);
        h.addOnHit(hit(ID, 'Q', 'Q · Soul Nails', 'magic', markDamage(sim.rank('Q'), sim.sheet, stacks)));
      }
    },
    onDamage(sim) {
      executeCheck(sim);
    },
  },
};

export const locke: ChampionKit = {
  key: 'Locke',
  effect,
  passive: {
    name: 'Silver Stake',
    icon: kitIcon('Locke', 'P'),
    describe(sheet) {
      return [
        `On-hit: ${fmt(silverStake(sheet, 0))}–${fmt(silverStake(sheet, 1))} magic (doubled at 70% target missing health)`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['W', 'Q', 'AA', 'E', 'AA', 'R', 'AA', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'E', 'AA'],
  abilities: {
    // "Hurls a nail dealing 40–72 (+20% AP) magic damage and applying a Soul Nails stack (4 s, up
    // to 3). Can be recast twice more within 4 s (0.5 s static cooldown between); 10–40% (by
    // level) of the cooldown is refunded per recast not used. The next basic attack or Ashen
    // Pursuit consumes all stacks: 15–43 (+25–35% AP) per stack, +20%/+40% at 2/3 stacks."
    // ENGINE-GAP: RecastDef allows one recast; the two free recasts are thrown by the same press.
    Q: {
      slot: 'Q',
      name: 'Ritual Nails',
      icon: kitIcon('Locke', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: (_rank, _sheet, sim) => Q_CAST + ((sim ? nailsThrown(sim) : Q_NAILS) - 1) * Q_GAP,
      analytic: {
        // The nails, then their marks detonated by the next attack.
        damage: (rank, ctx) => [
          { source: 'Q · Ritual Nails', magic: nailsOf(ctx) * nailDamage(rank, ctx.sheet), aoe: true },
          { source: 'Q · Soul Nails', magic: markDamage(rank, ctx.sheet, nailsOf(ctx)) },
        ],
        hits: (_rank, ctx) => nailsOf(ctx),
        cc: 1,
        lockout: (_rank, ctx) => Q_CAST + (nailsOf(ctx) - 1) * Q_GAP,
        period: (_rank, ctx, cd) => Math.max(0.5, cd - (Q_NAILS - nailsOf(ctx)) * byLevel(0.1, 0.4, ctx.level) * cd),
      },
      cast(sim, rank) {
        const n = nailsThrown(sim);
        const unused = Q_NAILS - n;
        if (unused > 0) sim.refundCooldown('Q', unused * byLevel(0.1, 0.4, sim.level));
        for (let i = 0; i < n; i++)
          sim.schedule(Q_CAST + i * Q_GAP, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'Q', 'Q · Ritual Nails', 'magic', nailDamage(rank, sim.sheet), ['ability', 'aoe']));
            sim.target.addStacks(Q_STACKS, 1, Q_NAILS, Q_STACK_DURATION);
            sim.applyCC('slow', i >= 1 ? 2 : 1);
          });
      },
      describe(rank, sheet) {
        return [
          `Per nail: ${fmt(nailDamage(rank, sheet))} magic (3 nails)`,
          `Consumed by the next attack: ${fmt(markDamage(rank, sheet, 1))} / ${fmt(markDamage(rank, sheet, 2))} / ${fmt(markDamage(rank, sheet, 3))} magic at 1/2/3 stacks`,
        ];
      },
    },
    // "For 5 s, Locke gains 40–70% (by level) bonus attack speed and movement speed, paying
    // health and storing grey health he heals back on recast." Only the attack speed matters.
    W: {
      slot: 'W',
      name: 'Soul Ignition',
      icon: kitIcon('Locke', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim) {
        const as = byLevel(40, 70, sim.level);
        sim.setBuff(W_BUFF, [{ stat: 'attackSpeed', op: 'add', value: as, kind: 'buff', source: 'Soul Ignition' }], W_DURATION);
      },
      describe(_rank, sheet) {
        return [`+${fmt(byLevel(40, 70, sheet.level))}% bonus attack speed for 5 s`];
      },
    },
    // "Blinks to the target location, dealing 40–100 (+50% AP) magic damage on arrival. His next
    // attack command within 4 s dashes to the target, dealing 40–120 (+40% AP) magic damage and
    // applying on-hit effects to the primary target."
    E: {
      slot: 'E',
      name: 'Ashen Pursuit',
      icon: kitIcon('Locke', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST + E_DASH_DELAY,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'E · Ashen Pursuit (blink)', magic: blinkDamage(rank, ctx.sheet), aoe: true },
          { source: 'E · Ashen Pursuit (dash)', magic: dashDamage(rank, ctx.sheet) },
        ],
        hits: 2,
        attacks: 1,
        dash: 2,
      },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => {
          sim.dash();
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Ashen Pursuit (blink)', 'magic', blinkDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
        sim.schedule(E_CAST + E_DASH_DELAY, () => {
          sim.dash();
          // The dash is not a basic attack, but applies on-hit effects (and consumes Soul Nails).
          sim.strike(hit(ID, 'E', 'E · Ashen Pursuit (dash)', 'magic', dashDamage(rank, sim.sheet)), { isAttack: false });
        });
      },
      describe(rank, sheet) {
        return [
          `Blink: ${fmt(blinkDamage(rank, sheet))} magic; dash: ${fmt(dashDamage(rank, sheet))} magic + on-hit effects`,
        ];
      },
    },
    // "Throws a totem that lands after 0.5 s; 0.25 s later it deals 150/225/300 (+60% AP) magic
    // damage and marks champions for 5 s. Marked enemies are executed below 10/11/12% (+0.5% per
    // Sealed Champion stack) of their maximum health."
    R: {
      slot: 'R',
      name: 'Purgatory',
      icon: kitIcon('Locke', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.schedule(R_CAST + R_IMPACT, () => {
          if (!sim.target.targetable) return;
          sim.target.setDebuff(R_MARK, R_MARK_DURATION);
          sim.deal(hit(ID, 'R', 'R · Purgatory', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 2);
        });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(rDamage(rank, sheet))}`,
          `Executes marked champions below ${fmt(rankValue(R_EXECUTE, rank) * 100)}% max health (+0.5% per Sealed Champion)`,
        ];
      },
    },
  },
};
