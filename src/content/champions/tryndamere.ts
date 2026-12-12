/**
 * Tryndamere — numbers from CommunityDragon game data (reference/kits/Tryndamere.json, 16.24),
 * mechanics from the League Wiki.
 */
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Tryndamere';

const FURY_MAX = 100;
const CRIT_PER_FURY = 0.5; // % crit chance per Fury (game data PassiveCritConversionTooltip)
const FURY_PER_ATTACK = 5;
const FURY_PER_CRIT = 10; // a critical strike grants 10 instead of 5
const FURY_BUFF = 'tryndamere.fury';

const Q_CD = 12;
const Q_MAX_AD = [20, 35, 50, 65, 80];
const Q_MISSING_CAP = 0.9; // full bonus at 90% missing health

const W_CD = 14;
const W_CAST = 0.3;

const E_CD = [12, 11, 10, 9, 8];
const E_BASE = [80, 120, 160, 200, 240];
const E_BAD = 1;
const E_AP = 0.8;
const E_DASH = 0.35; // dash time (approximation: no cast time, a fast dash)
const E_FURY = 5; // per champion hit
const E_CRIT_REFUND = 1.5; // seconds per critical strike against champions

const R_CD = [120, 100, 80];
const R_FURY = [50, 75, 100];

/** Bloodlust bonus AD: 20–80 × missing health / 90% (0.22–0.89 AD per 1% missing health). */
export const bloodlustAD = (rank: number, selfHealthPct: number) =>
  rank > 0 ? rankValue(Q_MAX_AD, rank) * Math.min(1, Math.max(0, 1 - selfHealthPct / 100) / Q_MISSING_CAP) : 0;

const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_BAD * bonus(s, 'ad') + E_AP * s.total.ap;

const startFury = (v: number) => Math.min(FURY_MAX, Math.max(0, v));

/** Current Fury. The stat sheet already includes the starting Fury's crit; the buff adds the difference. */
const furyState = simState((sim) => {
  const start = startFury(sim.opt<number>(ID, 'fury'));
  return { start, fury: start };
});

function setFury(sim: SimApi, fury: number) {
  const s = sim.state(furyState);
  // Whole Fury points, so the stat sheet isn't rebuilt for fractions.
  s.fury = Math.round(Math.min(FURY_MAX, Math.max(0, fury)));
  const delta = (s.fury - s.start) * CRIT_PER_FURY;
  if (delta === 0) sim.clearBuff(FURY_BUFF);
  else sim.setBuff(FURY_BUFF, [{ stat: 'critChance', op: 'add', value: delta, kind: 'buff', source: 'Battle Fury' }], Infinity);
}

const critChance = (sim: SimApi) => Math.min(1, Math.max(0, sim.sheet.total.critChance / 100));

/**
 * Battle Fury above the starting amount (crit chance from it is in the sheet): along a combo, its
 * average from attacks (5, 10 on a crit), Spinning Slash and Undying Rage; full in a rotation.
 */
function furyGain(ctx: AnalyticContext, w: AnalyticWindow) {
  const start = startFury(ctx.opt<number>('fury'));
  if (!w.presses) return FURY_MAX - start;
  const p = Math.min(1, ctx.sheet.total.critChance / 100);
  let fury = start;
  let last = 0;
  let area = 0;
  for (const x of w.presses) {
    area += (fury - start) * (x.t - last);
    last = x.t;
    if (x.a === 'AA') fury += FURY_PER_ATTACK + (FURY_PER_CRIT - FURY_PER_ATTACK) * p;
    else if (x.a === 'E') fury += E_FURY;
    else if (x.a === 'R') fury += rankValue(R_FURY, Math.max(1, ctx.rank('R')));
    else if (x.a === 'Q') fury = 0;
    fury = Math.min(FURY_MAX, fury);
  }
  area += (fury - start) * Math.max(0, w.duration - last);
  return w.duration > 0 ? area / w.duration : 0;
}

const effect: Effect = {
  id: ID,
  name: 'Tryndamere',
  kind: 'kit',
  analytic: {
    stats: (ctx, w) => {
      const g = furyGain(ctx, w);
      return g !== 0 ? [{ stat: 'critChance', op: 'add', value: g * CRIT_PER_FURY, kind: 'buff', source: 'Battle Fury' }] : [];
    },
  },
  assumptions: ['selfHealthPct'],
  options: [
    {
      id: 'fury',
      label: 'Fury at fight start',
      type: 'number',
      default: 50,
      min: 0,
      max: FURY_MAX,
      step: 5,
      affects: ['damage'],
      help: '0.5% crit chance per Fury. Attacks add 5 (10 on crits), Spinning Slash 5, Undying Rage 50–100.',
    },
  ],
  notes: [
    'Fury gain from attacks uses the expected crit chance; Fury does not decay in combat.',
    "Undying Rage's health floor is not part of eHP.",
  ],
  modifiers(ctx) {
    const fury = startFury(ctx.opt<number>('fury'));
    const ad = bloodlustAD(ctx.rank('Q'), ctx.selfHealthPct);
    const mods = [];
    if (fury > 0) mods.push({ stat: 'critChance' as const, op: 'add' as const, value: fury * CRIT_PER_FURY, kind: 'kit' as const, source: 'Battle Fury' });
    if (ad > 0) mods.push({ stat: 'ad' as const, op: 'add' as const, value: ad, kind: 'kit' as const, source: 'Bloodlust' });
    return mods;
  },
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      const p = critChance(sim);
      // Expected Fury: 5 per attack, 10 per crit.
      sim.schedule(0, () => setFury(sim, sim.state(furyState).fury + FURY_PER_ATTACK + (FURY_PER_CRIT - FURY_PER_ATTACK) * p));
      // Critical strikes take 1.5 s off Spinning Slash's cooldown (champions).
      // ENGINE-GAP: analytical DPS measures E's cooldown from an isolated cast, without this refund.
      if (sim.rank('E') > 0 && p > 0) sim.setCooldownRemaining('E', Math.max(0, sim.cooldownRemaining('E') - E_CRIT_REFUND * p));
    },
  },
};

export const tryndamere: ChampionKit = {
  key: 'Tryndamere',
  effect,
  passive: {
    name: 'Battle Fury',
    icon: kitIcon('Tryndamere', 'P'),
    describe() {
      return ['0.5% crit chance per Fury (up to 50% at 100 Fury)', 'Attacks grant 5 Fury, critical strikes 10'];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['E', 'AA', 'AA', 'AA', 'R', 'AA', 'AA', 'AA'],
  defaultPriority: ['R', 'E', 'AA'],
  abilities: {
    // "Passive: 0.22–0.89 bonus AD per 1% missing health (20–80 at 90% missing). Active: consumes
    // all Fury to heal."
    Q: {
      slot: 'Q',
      name: 'Bloodlust',
      icon: kitIcon('Tryndamere', 'Q'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => Q_CD,
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => {
          const ap = ctx.sheet.total.ap;
          const fury = startFury(ctx.opt<number>('fury'));
          return [{ type: 'heal', amount: [30, 40, 50, 60, 70][rank - 1] + 0.3 * ap + fury * ([0.5, 0.95, 1.4, 1.85, 2.3][rank - 1] + 0.012 * ap) }];
        },
      },
      cast(sim, rank) {
        const fury = sim.state(furyState).fury;
        const ap = sim.sheet.total.ap;
        heal(sim, 'Tryndamere', 'Q', 'Q · Bloodlust', [30, 40, 50, 60, 70][rank - 1] + 0.3 * ap + fury * ([0.5, 0.95, 1.4, 1.85, 2.3][rank - 1] + 0.012 * ap));
        setFury(sim, 0);
      },
      describe(rank) {
        return [`Passive: up to +${fmt(rankValue(Q_MAX_AD, rank))} AD at 10% health (scales with missing health)`, 'Active: consumes all Fury to heal'];
      },
    },
    // "Reduces nearby enemy champions' bonus AD by 20–80 for 4 s; those facing away are slowed."
    W: {
      slot: 'W',
      name: 'Mocking Shout',
      icon: kitIcon('Tryndamere', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => W_CAST,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Reduces enemy attack damage (no damage)'];
      },
    },
    // "Tryndamere dashes, dealing 80–240 (+100% bonus AD) (+80% AP) physical damage. Gains 5 Fury
    // per champion hit. Critical strikes reduce the cooldown by 1.5 s against champions."
    E: {
      slot: 'E',
      name: 'Spinning Slash',
      icon: kitIcon('Tryndamere', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DASH,
      analytic: {
        damage: (rank, ctx) => ({ physical: eDamage(rank, ctx.sheet) }),
        aoe: true,
        dash: 1,
        // Critical strikes take 1.5 s off it.
        period: (_rank, ctx, cd) => cd / (1 + E_CRIT_REFUND * attacksPerSecond(ctx.sheet) * Math.min(1, ctx.sheet.total.critChance / 100)),
      },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(E_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Spinning Slash', 'physical', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          setFury(sim, sim.state(furyState).fury + E_FURY);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDamage(rank, sheet))} (${fmt(rankValue(E_BASE, rank))} + 100% bonus AD + 80% AP)`];
      },
    },
    // "Tryndamere gains 50/75/100 Fury and can't drop below 30/50/70 health for 5 s."
    R: {
      slot: 'R',
      name: 'Undying Rage',
      icon: kitIcon('Tryndamere', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim, rank) {
        setFury(sim, sim.state(furyState).fury + rankValue(R_FURY, rank));
      },
      describe(rank) {
        return [`+${fmt(rankValue(R_FURY, rank))} Fury; can't die for 5 s`];
      },
    },
  },
};
