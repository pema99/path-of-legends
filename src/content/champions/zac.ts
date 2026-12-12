/**
 * Zac — numbers from CommunityDragon game data (reference/kits/Zac.json, 16.24), mechanics from
 * the League Wiki (Template:Data_Zac/*).
 */
import { bonus, simState, type ChampionKit, type Effect, type StatSheet, type AnalyticContext } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Zac';

// Stretching Strikes
const Q_BASE = [60, 90, 120, 150, 180];
const Q_CD = [14, 12.5, 11, 9.5, 8];
const Q_CAST = 0.33;
const Q2_CAST = 0.25; // the empowered attack's cast time

// Unstable Matter
const W_BASE = [40, 50, 60, 70, 80];
const W_PCT = [0.04, 0.05, 0.06, 0.07, 0.08];
const W_PCT_PER_AP = 0.03 / 100;
const W_CD = 5;

// Elastic Slingshot
const E_BASE = [60, 105, 150, 195, 240];
const E_CD = [21, 18, 15, 12, 9]; // Data Dragon / wiki (game data base field: 22–10)
const E_CHANNEL = [0.9, 1, 1.1, 1.2, 1.3]; // full-range charge time
const E_FLIGHT = 0.6; // estimated: ~800 units at 1350 speed

// Let's Bounce!
const R_BASE = [120, 190, 260];
const R_CD = [120, 105, 90];
const R_CAST = 0.3;
const R_BOUNCES = 4;
const R_INTERVAL = 1;
const R_LATER = 0.5; // bounces after the first deal 50%

const qDamage = (rank: number, sheet: StatSheet) =>
  rankValue(Q_BASE, rank) + 0.3 * sheet.total.ap + 0.03 * bonus(sheet, 'health');
const wDamage = (rank: number, sheet: StatSheet, maxHp: number) =>
  rankValue(W_BASE, rank) + (rankValue(W_PCT, rank) + W_PCT_PER_AP * sheet.total.ap) * maxHp;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + 0.8 * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + 0.4 * sheet.total.ap;

/** Let's Bounce! in progress (no attacks, Stretching Strikes or Elastic Slingshot). */
const st = simState(() => ({ bouncingUntil: -1 }));

const bouncesOf = (ctx: AnalyticContext) => Math.max(1, Math.min(R_BOUNCES, Math.round(ctx.opt<number>('rBounces'))));
const qHitsOf = (ctx: AnalyticContext) => (ctx.opt<boolean>('qSecond') ? 2 : 1);

const effect: Effect = {
  id: ID,
  name: 'Zac',
  kind: 'kit',
  analytic: {
    // Goo: each ability hit drops chunks that heal.
    restore: (ctx, w) => {
      const n = ctx.opt<number>('chunks');
      return n > 0 ? [{ type: 'heal', source: 'P · Goo', amount: w.abilityHits * n * byLevel(0.04, 0.08, ctx.level) * ctx.sheet.total.health }] : [];
    },
  },
  options: [
    { id: 'chunks', label: 'Goo chunks picked up per ability hit', type: 'number', default: 0.5, min: 0, max: 2, step: 0.5, affects: ['damage'] },
    {
      id: 'qSecond',
      label: 'Second Stretching Strike hits the target too',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Zac’s next attack after Stretching Strikes deals the Q damage again (to the same or a second enemy).',
    },
    {
      id: 'rBounces',
      label: 'Let’s Bounce! bounces that hit the target',
      type: 'number',
      default: R_BOUNCES,
      min: 1,
      max: R_BOUNCES,
      step: 1,
      affects: ['damage'],
      help: 'The first hit deals full damage, later ones 50%.',
    },
  ],
  notes: [
    'The second Stretching Strike follows the first immediately (it replaces Zac’s next attack).',
    'Elastic Slingshot is charged to full range, plus an estimated 0.6 s flight.',
  ],
  hooks: {
    onDamage(sim, d) {
      if (d.effectId !== ID || !d.tags.includes('ability')) return;
      const n = sim.opt<number>(ID, 'chunks');
      if (n > 0) heal(sim, 'Zac', 'P', 'P · Goo', n * byLevel(0.04, 0.08, sim.level) * sim.sheet.total.health);
    },
  },
};

export const zac: ChampionKit = {
  key: 'Zac',
  effect,
  passive: {
    name: 'Cell Division',
    icon: kitIcon('Zac', 'P'),
    describe() {
      return [
        'Ability hits drop goo chunks that heal Zac; upon fatal damage he splits into four bloblets and revives (300 s cooldown).',
      ];
    },
  },
  defaultMaxOrder: ['E', 'W', 'Q'],
  defaultCombo: ['E', 'W', 'Q', 'R', 'W', 'W'],
  defaultPriority: ['R', 'W', 'Q', 'E', 'AA'],
  abilities: {
    // "Stretches an arm: 60–180 (+30% AP) (+3% bonus health) magic damage to the first enemy hit.
    // Zac's next attack becomes a second Stretching Strike dealing the same damage (to the same
    // target, or slamming two targets together). Both casts reset the attack timer." Post-effect cooldown.
    Q: {
      slot: 'Q',
      name: 'Stretching Strikes',
      icon: kitIcon('Zac', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      canCast: (sim) => sim.t >= sim.state(st).bouncingUntil,
      lockout: (_rank, _sheet, sim) => (sim && !sim.opt<boolean>(ID, 'qSecond') ? Q_CAST : Q_CAST + Q2_CAST),
      analytic: {
        damage: (rank, ctx) => ({ magic: qHitsOf(ctx) * qDamage(rank, ctx.sheet) }),
        hits: (_rank, ctx) => qHitsOf(ctx),
        cc: 1,
        cycleExtra: (_rank, ctx) => (ctx.opt<boolean>('qSecond') ? Q_CAST + Q2_CAST : Q_CAST),
      },
      cast(sim, rank) {
        const second = sim.opt<boolean>(ID, 'qSecond');
        const end = second ? Q_CAST + Q2_CAST : Q_CAST;
        sim.setCooldownRemaining('Q', sim.cooldownRemaining('Q') + end); // post-effect
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Stretching Strikes', 'magic', qDamage(rank, sim.sheet)));
          sim.applyCC('slow', 0.5);
        });
        if (second)
          sim.schedule(end, () => {
            sim.resetAttack();
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'Q', 'Q · Stretching Strikes (second)', 'magic', qDamage(rank, sim.sheet)));
            sim.applyCC('slow', 0.5);
          });
        else sim.schedule(Q_CAST, () => sim.resetAttack());
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))} per strike (${fmt(2 * qDamage(rank, sheet))} with the second)`];
      },
    },
    // "Explodes for 40–80 (+4–8% (+3% per 100 AP) of the target's max health) magic damage."
    W: {
      slot: 'W',
      name: 'Unstable Matter',
      icon: kitIcon('Zac', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet, ctx.target.maxHealth) }), aoe: true },
      cast(sim, rank) {
        sim.deal(hit(ID, 'W', 'W · Unstable Matter', 'magic', wDamage(rank, sim.sheet, sim.target.maxHp), ['ability', 'aoe']));
      },
      describe(rank, sheet, target) {
        const pct = rankValue(W_PCT, rank) * 100 + 3 * (sheet.total.ap / 100);
        return [
          `Magic damage: ${fmt(rankValue(W_BASE, rank))} + ${fmt(pct, 1)}% max health = ${fmt(wDamage(rank, sheet, target.maxHealth))}`,
        ];
      },
    },
    // "Charges for 0.9–1.3 s (max range), then leaps: 60–240 (+80% AP) magic damage, knock-up and
    // stun for 0.5 s (1 s if charged over 1 s)." Post-effect cooldown.
    E: {
      slot: 'E',
      name: 'Elastic Slingshot',
      icon: kitIcon('Zac', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      canCast: (sim) => sim.t >= sim.state(st).bouncingUntil,
      lockout: (rank) => rankValue(E_CHANNEL, rank) + E_FLIGHT,
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
        dash: 1,
        cycleExtra: (rank) => rankValue(E_CHANNEL, rank) + E_FLIGHT,
      },
      cast(sim, rank) {
        const land = rankValue(E_CHANNEL, rank) + E_FLIGHT;
        sim.setCooldownRemaining('E', sim.cooldownRemaining('E') + land); // post-effect
        sim.schedule(rankValue(E_CHANNEL, rank), () => sim.dash());
        sim.schedule(land, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Elastic Slingshot', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('knockup', rankValue(E_CHANNEL, rank) > 1 ? 1 : 0.5);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))} (charge ${fmt(rankValue(E_CHANNEL, rank), 1)} s for max range)`];
      },
    },
    // "Bounces 4 times, once per second: 120/190/260 (+40% AP) magic damage; bounces beyond the
    // first deal 50% to the same enemy. Zac can't attack, Stretch or Slingshot meanwhile."
    R: {
      slot: 'R',
      name: 'Let’s Bounce!',
      icon: kitIcon('Zac', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) * (1 + R_LATER * (bouncesOf(ctx) - 1)) }),
        aoe: true,
        hits: (_rank, ctx) => bouncesOf(ctx),
        immobilize: 1,
        lockout: () => R_CAST + (R_BOUNCES - 1) * R_INTERVAL,
      },
      cast(sim, rank) {
        const duration = R_CAST + (R_BOUNCES - 1) * R_INTERVAL;
        sim.state(st).bouncingUntil = sim.t + duration;
        sim.blockAttacks(duration);
        const hits = Math.max(1, Math.min(R_BOUNCES, Math.round(sim.opt<number>(ID, 'rBounces'))));
        for (let i = 0; i < hits; i++)
          sim.schedule(R_CAST + i * R_INTERVAL, () => {
            if (!sim.target.targetable) return;
            const raw = rDamage(rank, sim.sheet) * (i === 0 ? 1 : R_LATER);
            sim.deal(hit(ID, 'R', 'R · Let’s Bounce!', 'magic', raw, ['ability', 'aoe']));
            sim.applyCC(i === 0 ? 'knockup' : 'slow', 1);
          });
      },
      describe(rank, sheet) {
        const d = rDamage(rank, sheet);
        return [`Magic damage: ${fmt(d)} first bounce, ${fmt(d * R_LATER)} after (${fmt(d * (1 + R_LATER * 3))} for all 4)`];
      },
    },
  },
};
