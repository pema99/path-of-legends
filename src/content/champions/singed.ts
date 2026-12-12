/**
 * Singed — numbers from CommunityDragon game data (reference/kits/Singed.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Singed/*).
 */
import { uptime } from '../../engine/analytic';
import { simState, type ChampionKit, type Effect, type Modifier, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Singed';

const Q_DPS = [20, 30, 40, 50, 60];
const Q_AP = 0.425; // per second
const Q_TICK = 0.25;

const W_CD = [17, 16, 15, 14, 13];
const W_CAST = 0.25;
const W_DELAY = 0.375; // DelayExecute: the field forms after landing
const W_DURATION = 3;

const E_BASE = [50, 60, 70, 80, 90];
const E_PCT = [0.06, 0.065, 0.07, 0.075, 0.08];
const E_AP = 0.55;
const E_CD = [10, 9.5, 9, 8.5, 8];
const E_CAST = 0.25;
const E_AIRBORNE = 0.5; // the flight behind Singed (approximate)
const E_ROOT = [1, 1.25, 1.5, 1.75, 2];

const R_STATS = [25, 55, 85];
const R_CD = 100;
const R_DURATION = 25;
const R_BUFF = 'singed.r';

/** Poison Trail magic damage per second. */
export const poisonDps = (rank: number, ap: number) => rankValue(Q_DPS, rank) + Q_AP * ap;
export const flingDamage = (rank: number, sheet: StatSheet, targetMaxHp: number) =>
  rankValue(E_BASE, rank) + rankValue(E_PCT, rank) * targetMaxHp + E_AP * sheet.total.ap;

const rStats = (rank: number): Modifier[] =>
  (['ap', 'armor', 'mr'] as const).map((stat) => ({ stat, op: 'add', value: rankValue(R_STATS, rank), kind: 'buff', source: 'Insanity Potion' }));

/** When the current Mega Adhesive field ends (Fling roots targets landing in it). */
const st = simState(() => ({ wFrom: Infinity, wUntil: -1 }));

/** Poison Trail ticks: every 0.25 s from the start (a combo's last tick included). */
const poisonSeconds = (ctx: AnalyticContext, w: AnalyticWindow) => {
  const u = Math.max(0, Math.min(100, ctx.opt<number>('poisonUptime'))) / 100;
  return u * (w.fresh ? (Math.floor(w.duration / Q_TICK + 1e-9) + 1) * Q_TICK : w.duration);
};

const effect: Effect = {
  id: ID,
  name: 'Singed',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => (ctx.rank('Q') > 0 ? [{ source: 'Q · Poison Trail', magic: poisonSeconds(ctx, w) * poisonDps(ctx.rank('Q'), ctx.sheet.total.ap), aoe: true }] : []),
    stats: (ctx, w) => {
      const r = ctx.rank('R');
      const up = r > 0 ? uptime(w.castsBySlot.R ?? 0, w, R_DURATION) : 0;
      return up > 0 ? rStats(r).map((m) => ({ ...m, value: up * (m.value as number) })) : [];
    },
  },
  options: [
    {
      id: 'poisonUptime',
      label: 'Poison Trail uptime on the target (%)',
      type: 'number',
      default: 100,
      min: 0,
      max: 100,
      step: 5,
      affects: ['damage'],
      help: 'Share of the fight the target stands in or chases through the poison (it lingers 2 s after leaving it).',
    },
    {
      id: 'rInEhp',
      label: 'Insanity Potion armor and MR in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Poison Trail is on for the whole fight (it ticks from the start; casting Q does nothing).',
    'Poison Trail ticks every 0.25 s scaled by the uptime option.',
  ],
  hooks: {
    periodic: {
      interval: Q_TICK,
      first: 0,
      fn(sim) {
        const rank = sim.rank('Q');
        const uptime = Math.max(0, Math.min(100, sim.opt<number>(ID, 'poisonUptime'))) / 100;
        if (rank <= 0 || uptime <= 0 || !sim.target.targetable) return;
        sim.deal(hit(ID, 'Q', 'Q · Poison Trail', 'magic', poisonDps(rank, sim.sheet.total.ap) * Q_TICK * uptime, ['ability', 'aoe', 'dot']));
      },
    },
  },
  defense(ctx) {
    const rank = ctx.rank('R');
    if (!ctx.opt<boolean>('rInEhp') || rank <= 0) return undefined;
    const v = rankValue(R_STATS, rank);
    return { armor: v, mr: v, describe: () => [`Insanity Potion: +${fmt(v)} armor and MR`] };
  },
};

export const singed: ChampionKit = {
  key: 'Singed',
  effect,
  passive: {
    name: 'Noxious Slipstream',
    icon: kitIcon('Singed', 'P'),
    describe() {
      return ['Gains move speed when passing near champions (movement is not part of any metric).'];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['R', 'W', 'E', 'AA', 'AA', 'AA'],
  defaultPriority: ['R', 'E', 'AA'],
  abilities: {
    // "Toggle: leaves a trail of poison that deals 20–60 (+42.5% AP) magic damage per second to
    // enemies in it (every 0.25 s; the poison lasts 2 s after leaving the trail)."
    Q: {
      slot: 'Q',
      name: 'Poison Trail',
      icon: kitIcon('Singed', 'Q'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => 1, // toggle cooldown
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank, sheet) {
        return [`Magic damage per second: ${fmt(poisonDps(rank, sheet.total.ap))} (${fmt(poisonDps(rank, sheet.total.ap) * Q_TICK)} every 0.25 s), always on`];
      },
    },
    // "Throws a vial that creates a 3 s field grounding and slowing enemies by 50–70%."
    W: {
      slot: 'W',
      name: 'Mega Adhesive',
      icon: kitIcon('Singed', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: () => ({}), hits: 0, cc: 1 },
      cast(sim) {
        const s = sim.state(st);
        s.wFrom = sim.t + W_CAST + W_DELAY;
        s.wUntil = s.wFrom + W_DURATION;
        sim.schedule(W_CAST + W_DELAY, () => sim.applyCC('slow', W_DURATION));
      },
      describe(rank) {
        return [`3 s field: ${fmt(50 + 5 * (rank - 1))}% slow and grounded; Fling into it roots`];
      },
    },
    // "Deals 50–90 (+6–8% of the target's max health) (+55% AP) magic damage and flings the target
    // behind Singed. Roots for 1–2 s if it lands in Mega Adhesive."
    E: {
      slot: 'E',
      name: 'Fling',
      icon: kitIcon('Singed', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: flingDamage(rank, ctx.sheet, ctx.target.maxHealth) }), cc: 2, immobilize: 2 },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Fling', 'magic', flingDamage(rank, sim.sheet, sim.target.maxHp)));
          sim.applyCC('knockup', E_AIRBORNE);
          const s = sim.state(st);
          const land = sim.t + E_AIRBORNE;
          if (land >= s.wFrom - 1e-9 && land <= s.wUntil + 1e-9) sim.schedule(E_AIRBORNE, () => sim.applyCC('root', rankValue(E_ROOT, rank)));
        });
      },
      describe(rank, sheet, target) {
        return [`Magic damage: ${fmt(flingDamage(rank, sheet, target.maxHealth))}; ${fmt(rankValue(E_ROOT, rank), 2)} s root into Mega Adhesive`];
      },
    },
    // "Singed gains 25/55/85 AP, armor, magic resist and move speed (and regeneration) for 25 s;
    // Poison Trail applies Grievous Wounds."
    R: {
      slot: 'R',
      name: 'Insanity Potion',
      icon: kitIcon('Singed', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: () => R_CD,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim, rank) {
        sim.setBuff(R_BUFF, rStats(rank), R_DURATION);
      },
      describe(rank) {
        return [`+${fmt(rankValue(R_STATS, rank))} AP, armor and magic resist for 25 s`];
      },
    },
  },
};
