/**
 * Diana — numbers from CommunityDragon game data (reference/kits/Diana.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Diana/*).
 */
import { uptime } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Diana';

// Moonsilver Blade
const AS_FROM = 15; // BonusAS: byLevel(0.15 → 0.35)
const AS_TO = 35;
const AS_CAST_MULT = 3; // EmpoweredAS = BonusAS × 3 for 5 s after casting an ability
const AS_BUFF = 'diana.moonsilverAS';
const AS_DURATION = 5;
const MOONSILVER = 'diana.moonsilver'; // stacks on the target
const MOONSILVER_DURATION = 5;
const CLEAVE_AP = 0.5;

// Crescent Strike
const Q_BASE = [70, 105, 140, 175, 210];
const Q_AP = 0.7;
const Q_CD = [8, 7.5, 7, 6.5, 6];
const Q_CAST = 0.25;
const MOONLIGHT_DURATION = 3;

// Pale Cascade
const W_ORB = [20, 32, 44, 56, 68];
const W_ORB_AP = 0.18;
const W_SHIELD = [45, 60, 75, 90, 105];
const W_SHIELD_AP = 0.3;
const W_SHIELD_BHP = 0.14;
const W_CD = [15, 13.5, 12, 10.5, 9];
const W_CAST = 0.25; // game data castTime (the wiki lists none)
const W_DURATION = 5;
const W_ORB_TIMES = [0.25, 0.75, 1.25]; // after the cast: orbs detonating one by one in melee range

// Lunar Rush
const E_BASE = [50, 70, 90, 110, 130];
const E_AP = 0.6;
const E_CD = [22, 20, 18, 16, 14];
const E_DASH = 0.25; // game data castTime; damage on arrival
const E_RESET = 0.25; // CDResetTime

// Moonfall
const R_BASE = [200, 300, 400];
const R_AP = 0.6;
const R_PER_CHAMP = [35, 60, 85]; // MultihitAmp
const R_PER_CHAMP_AP = 0.15;
const R_CD = [100, 90, 80];
const R_CAST = 0.25;
const R_DELAY = 1;

/** Cleave damage: 20 +5/level to 6, +10/level to 11, +15/level to 16, +25/level after (wiki = game data). */
export function cleaveBase(level: number) {
  const steps = [0, 5, 5, 5, 5, 5, 10, 10, 10, 10, 10, 15, 15, 15, 15, 15, 25, 25];
  let v = 20;
  for (let l = 2; l <= Math.min(18, level); l++) v += steps[l - 1];
  return v;
}
const cleave = (sheet: StatSheet) => cleaveBase(sheet.level) + CLEAVE_AP * sheet.total.ap;
const innateAS = (level: number) => byLevel(AS_FROM, AS_TO, level);

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
const orbDamage = (rank: number, sheet: StatSheet) => rankValue(W_ORB, rank) + W_ORB_AP * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet, extra: number) =>
  rankValue(R_BASE, rank) + R_AP * sheet.total.ap + extra * (rankValue(R_PER_CHAMP, rank) + R_PER_CHAMP_AP * sheet.total.ap);
const shieldValue = (rank: number, sheet: StatSheet) =>
  rankValue(W_SHIELD, rank) + W_SHIELD_AP * sheet.total.ap + W_SHIELD_BHP * bonus(sheet, 'health');

/** Moonlight on the target (consumed by Lunar Rush). */
const moonlight = simState(() => ({ until: -1 }));

const orbsHit = (sim: SimApi) => Math.max(0, Math.min(3, Math.round(sim.opt<number>(ID, 'wOrbs'))));

const orbs = (ctx: AnalyticContext) => Math.max(0, Math.min(3, Math.round(ctx.opt<number>('wOrbs'))));
const haste = (ctx: AnalyticContext, base: number) => (base * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);

const effect: Effect = {
  id: ID,
  name: 'Diana',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · Moonsilver Blade', magic: (w.fresh ? Math.floor(w.autos / 3) : w.autos / 3) * cleave(ctx.sheet), aoe: true, onHit: true }],
    stats: (ctx, w) => {
      const up = uptime(w.casts, w, AS_DURATION);
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: (AS_CAST_MULT - 1) * innateAS(ctx.level) * up, kind: 'buff', source: 'Moonsilver Blade' }] : [];
    },
  },
  options: [
    {
      id: 'wOrbs',
      label: 'Pale Cascade orbs that hit the target',
      type: 'number',
      default: 3,
      min: 0,
      max: 3,
      step: 1,
      affects: ['damage', 'ehp'],
      help: 'All three detonating also reapplies the shield.',
    },
    {
      id: 'wShield',
      label: 'Pale Cascade shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
    {
      id: 'rExtraChamps',
      label: 'Other enemy champions pulled by Moonfall',
      type: 'number',
      default: 0,
      min: 0,
      max: 4,
      step: 1,
      affects: ['damage'],
      help: 'Each champion pulled beyond the first adds 35–85 (+15% AP) damage.',
    },
  ],
  notes: [
    'Crescent Strike hits at the end of its cast (no travel time).',
    'Pale Cascade orbs detonate 0.5 s apart once Diana is in melee range.',
  ],
  modifiers(ctx) {
    return [{ stat: 'attackSpeed', op: 'add', value: innateAS(ctx.level), kind: 'kit', source: 'Moonsilver Blade' }];
  },
  hooks: {
    onCast(sim) {
      const extra = (AS_CAST_MULT - 1) * innateAS(sim.level);
      sim.setBuff(AS_BUFF, [{ stat: 'attackSpeed', op: 'add', value: extra, kind: 'buff', source: 'Moonsilver Blade' }], AS_DURATION);
    },
    onAttack(sim, h) {
      if (sim.target.getStacks(MOONSILVER) >= 2) {
        sim.target.clearStacks(MOONSILVER);
        h.addOnHit(hit(ID, 'P', 'Passive · Moonsilver Blade', 'magic', cleave(sim.sheet), ['onHit', 'aoe']));
      } else {
        sim.target.addStacks(MOONSILVER, 1, 2, MOONSILVER_DURATION);
      }
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('wShield') || rank <= 0) return undefined;
    const both = Math.round(ctx.opt<number>('wOrbs')) >= 3;
    const one = shieldValue(rank, ctx.sheet);
    const shield = both ? 2 * one : one;
    return {
      shield,
      describe: () => [`Pale Cascade shield: ${fmt(shield)}` + (both ? ' (reapplied after the third orb)' : '')],
    };
  },
};

export const diana: ChampionKit = {
  key: 'Diana',
  effect,
  passive: {
    name: 'Moonsilver Blade',
    icon: kitIcon('Diana', 'P'),
    describe(sheet, level) {
      const as = innateAS(level);
      return [
        `+${fmt(as, 1)}% attack speed, tripled to ${fmt(as * AS_CAST_MULT, 1)}% for 5 s after casting an ability`,
        `Every third attack cleaves for ${fmt(cleave(sheet))} magic damage (${fmt(cleaveBase(level))} + 50% AP)`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  // Q, then Lunar Rush onto Moonlight (reset), Moonfall, orbs, autos, the reset Lunar Rush.
  defaultCombo: ['Q', 'E', 'R', 'W', 'AA', 'AA', 'E', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Diana unleashes a bolt of lunar energy [...] dealing 70–210 (+70% AP) magic damage to enemies
    // hit and afflicting them with Moonlight for 3 seconds." Cast time 0.25 s.
    Q: {
      slot: 'Q',
      name: 'Crescent Strike',
      icon: kitIcon('Diana', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Crescent Strike', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.state(moonlight).until = sim.t + MOONLIGHT_DURATION;
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}; applies Moonlight for 3 s`];
      },
    },
    // "Diana grants herself a 45–105 (+30% AP) (+14% bonus health) shield for up to 5 s and creates
    // three spheres, each dealing 20–68 (+18% AP) magic damage. If all three detonate, the shield
    // is reapplied." Cooldown starts after the spheres detonate.
    W: {
      slot: 'W',
      name: 'Pale Cascade',
      icon: kitIcon('Diana', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: orbs(ctx) * orbDamage(rank, ctx.sheet) }),
        hits: (_rank, ctx) => orbs(ctx),
        aoe: true,
        cycleExtra: (_rank, ctx) => (orbs(ctx) >= 3 ? W_CAST + W_ORB_TIMES[2] : W_DURATION),
        restore: (rank, ctx) => [{ type: 'shield', amount: shieldValue(rank, ctx.sheet), inEhp: ctx.opt<boolean>('wShield') }],
      },
      cast(sim, rank) {
        // The analytical contract runs W alone: at least one orb so it deals damage.
        const n = orbsHit(sim);
        shield(sim, 'Diana', 'W', 'W · Pale Cascade', shieldValue(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'wShield') });
        const last = n >= 3 ? W_CAST + W_ORB_TIMES[2] : W_DURATION;
        sim.setCooldownRemaining('W', sim.cooldownRemaining('W') + last);
        for (let i = 0; i < n; i++)
          sim.schedule(W_CAST + W_ORB_TIMES[i], () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'W', 'W · Pale Cascade', 'magic', orbDamage(rank, sim.sheet), ['ability', 'aoe']));
          });
      },
      describe(rank, sheet) {
        return [
          `Orbs: 3 × ${fmt(orbDamage(rank, sheet))} magic`,
          `Shield: ${fmt(shieldValue(rank, sheet))}, reapplied if all three orbs detonate`,
        ];
      },
    },
    // "Diana dashes to the target enemy, dealing 50–130 (+60% AP) magic damage and consuming
    // Moonlight. If Moonlight is consumed from the target, Lunar Rush's current cooldown is
    // reduced to 0.25 seconds."
    E: {
      slot: 'E',
      name: 'Lunar Rush',
      icon: kitIcon('Diana', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DASH,
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }),
        dash: 1,
        // Hitting a Moonlit target (Crescent Strike in the last 3 s) resets it: when it is ready then, about a quarter of the time.
        period: (_rank, ctx, cd) => {
          const q = ctx.rank('Q') > 0 ? 1 / haste(ctx, rankValue(Q_CD, ctx.rank('Q'))) : 0;
          return 1 / (1 / cd + 0.25 * q);
        },
        // In a combo: reset when it lands on Moonlight no earlier Lunar Rush consumed.
        comboCooldown: (rank, _ctx, _use, t, casts) => {
          const lit = (q: number, at: number) => at >= q + Q_CAST && at <= q + Q_CAST + MOONLIGHT_DURATION;
          const earlier = (casts.E ?? []).filter((e) => e < t).map((e) => e + E_DASH);
          const moon = (casts.Q ?? []).some((q) => lit(q, t + E_DASH) && !earlier.some((e) => lit(q, e)));
          return moon ? E_RESET : rankValue(E_CD, rank);
        },
      },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(E_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Lunar Rush', 'magic', eDamage(rank, sim.sheet)));
          const ml = sim.state(moonlight);
          if (ml.until >= sim.t) {
            ml.until = -1;
            sim.setCooldownRemaining('E', E_RESET);
          }
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}; cooldown reset to 0.25 s on a Moonlit target`];
      },
    },
    // "Diana pulls all nearby enemies [...] If an enemy champion is pulled, a beam strikes after
    // 1 second for 200–400 (+60% AP) magic damage, + 35–85 (+15% AP) per champion beyond the first."
    R: {
      slot: 'R',
      name: 'Moonfall',
      icon: kitIcon('Diana', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet, Math.max(0, Math.round(ctx.opt<number>('rExtraChamps')))) }),
        aoe: true,
        cc: 2,
        immobilize: 1,
      },
      cast(sim, rank) {
        const extra = Math.max(0, Math.round(sim.opt<number>(ID, 'rExtraChamps')));
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.applyCC('knockup', 0.5); // the pull is a displacement
          sim.applyCC('slow', 2);
          sim.schedule(R_DELAY, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'R', 'R · Moonfall', 'magic', rDamage(rank, sim.sheet, extra), ['ability', 'aoe']));
          });
        });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(rDamage(rank, sheet, 0))} (one champion pulled)`,
          `+${fmt(rankValue(R_PER_CHAMP, rank) + R_PER_CHAMP_AP * sheet.total.ap)} per extra champion pulled`,
        ];
      },
    },
  },
};
