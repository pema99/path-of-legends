/**
 * Kalista — numbers from CommunityDragon game data (reference/kits/Kalista.json, 16.24),
 * mechanics from the League Wiki.
 */
import { procs } from '../../engine/analytic';
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Kalista';

const REND = 'kalista.rend';
const REND_MAX = 254;
const REND_DURATION = 4;

const Q_BASE = [10, 75, 140, 205, 270];
const Q_AD = 1.05;
const Q_CD = 9;
const Q_CAST = 0.25;
const Q_TRAVEL = 700 / 2400; // ~700 units at 2400 missile speed (wiki)

const W_MAX_HP = [0.1, 0.12, 0.14, 0.16, 0.18];
const W_PER_TARGET_CD = 10;

const E_BASE = [5, 15, 25, 35, 45];
const E_AD = 0.7;
const E_AP = 0.65;
const E_ADD_BASE = [7, 14, 21, 28, 35];
const E_ADD_AD = [0.2, 0.275, 0.35, 0.425, 0.5];
const E_ADD_AP = 0.5;
const E_CD = [10, 9.5, 9, 8.5, 8]; // game data: FakedCooldown
const E_CAST = 0.25;

const R_CD = [160, 140, 120];

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AD * sheet.total.ad;
const eFirst = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AD * sheet.total.ad + E_AP * sheet.total.ap;
const eAdditional = (rank: number, sheet: StatSheet) =>
  rankValue(E_ADD_BASE, rank) + rankValue(E_ADD_AD, rank) * sheet.total.ad + E_ADD_AP * sheet.total.ap;
/** Rend's damage with `spears` spears in the target: first spear + each additional spear. */
export const rendDamage = (rank: number, sheet: StatSheet, spears: number) =>
  spears <= 0 ? 0 : eFirst(rank, sheet) + (spears - 1) * eAdditional(rank, sheet);

/** Sentinel's Soul-Mark: once per 10 s on the same target. */
const soulMark = simState(() => ({ readyAt: 0 }));

/** A basic attack or Pierce landed: a Rend spear, and the Oathsworn's Soul-Mark if enabled. */
function impale(sim: SimApi) {
  sim.target.addStacks(REND, 1, REND_MAX, REND_DURATION);
  const rank = sim.rank('W');
  const st = sim.state(soulMark);
  if (rank <= 0 || !sim.opt<boolean>(ID, 'oathsworn') || sim.t + 1e-9 < st.readyAt) return;
  st.readyAt = sim.t + W_PER_TARGET_CD;
  sim.deal(hit(ID, 'W', 'W · Soul-Mark', 'magic', rankValue(W_MAX_HP, rank) * sim.target.maxHp, ['proc']));
}

/** Spears in the target when Rend is cast: attacks and Pierces since the last one (a combo: those before it). */
function spears(w: AnalyticWindow) {
  const e = w.castsBySlot.E ?? 0;
  if (!(e > 0)) return 0;
  if (w.fresh && w.castTimes?.E?.length) {
    const t = w.castTimes.E[0];
    return Math.max(1, (w.autoTimes ?? []).filter((a) => a < t).length + (w.castTimes.Q ?? []).filter((q) => q < t).length);
  }
  return Math.max(1, (w.autos + (w.castsBySlot.Q ?? 0)) / e);
}
const soulMarks = (ctx: AnalyticContext, w: AnalyticWindow) =>
  ctx.rank('W') > 0 && ctx.opt<boolean>('oathsworn') ? procs(w.autos + (w.castsBySlot.Q ?? 0), w, W_PER_TARGET_CD) : 0;

const effect: Effect = {
  id: ID,
  name: 'Kalista',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'W · Soul-Mark', magic: soulMarks(ctx, w) * rankValue(W_MAX_HP, Math.max(1, ctx.rank('W'))) * ctx.target.maxHealth }],
    // Martial Poise: a hop after every attack.
    adjust: (_ctx, w) => {
      w.dashes += w.autos;
    },
  },
  options: [
    {
      id: 'oathsworn',
      label: 'Oathsworn ally also hits the target (Sentinel Soul-Mark)',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'Soul-Mark deals 10–18% of max health as magic damage when Kalista and her Oathsworn both hit the target within 4 s (10 s per target).',
    },
  ],
  notes: [
    'Soul-Mark triggers on Kalista’s hit, assuming the Oathsworn has already marked the target.',
    'Every attack and Pierce is followed by a Martial Poise hop (counts as a dash).',
  ],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return; // abilities applying on-hits don't add spears
      impale(sim);
      // Martial Poise: Kalista hops after each attack (triggers dash effects such as Sudden Impact).
      sim.dash();
    },
  },
};

export const kalista: ChampionKit = {
  key: 'Kalista',
  effect,
  passive: {
    name: 'Martial Poise',
    icon: kitIcon('Kalista', 'P'),
    describe() {
      return ['After attacking or casting Pierce, Kalista hops a short distance (counted as a dash).'];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['AA', 'Q', 'AA', 'AA', 'AA', 'E'],
  defaultPriority: ['Q', 'AA', 'E'],
  abilities: {
    // "Kalista throws a spear dealing 10/75/140/205/270 (+105% AD) physical damage to the first
    // enemy hit. Applies a Rend spear." Cooldown 9 s, cast time 0.25 s.
    Q: {
      slot: 'Q',
      name: 'Pierce',
      icon: kitIcon('Kalista', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }), dash: 1 },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => sim.dash());
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Pierce', 'physical', qDamage(rank, sim.sheet)));
          impale(sim);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet))} (${fmt(rankValue(Q_BASE, rank))} + 105% AD); applies a Rend spear`];
      },
    },
    // "Passive: while tethered, when Kalista and her Oathsworn both hit a target it takes 10–18% of
    // its max health as magic damage (10 s per target). Active: sends a Sentinel to scout."
    W: {
      slot: 'W',
      name: 'Sentinel',
      icon: kitIcon('Kalista', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => 30,
      lockout: () => 0.5,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank, _sheet, target) {
        const pct = rankValue(W_MAX_HP, rank);
        return [
          `Soul-Mark: ${fmt(pct * 100)}% max health = ${fmt(pct * target.maxHealth)} magic (once per 10 s per target)`,
          'Needs the Oathsworn ally to hit the same target.',
        ];
      },
    },
    // "Attacks and Pierce lodge spears (4 s, refreshed). Active: rips them out for 5–45 (+70% AD)
    // (+65% AP) physical damage, +7–35 (+20–50% AD) (+50% AP) per additional spear." Cooldown 10–8 s.
    E: {
      slot: 'E',
      name: 'Rend',
      icon: kitIcon('Kalista', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx, w) => ({ physical: rendDamage(rank, ctx.sheet, spears(w)) }), aoe: true, cc: 1 },
      canCast: (sim) => sim.target.getStacks(REND) >= 1,
      cast(sim, rank) {
        // Effects apply instantly on cast (wiki). Analytical mode ignores the stack requirement: one spear.
        const spears = Math.max(1, sim.target.getStacks(REND));
        sim.target.clearStacks(REND);
        sim.deal(hit(ID, 'E', 'E · Rend', 'physical', rendDamage(rank, sim.sheet, spears), ['ability', 'aoe']));
        sim.applyCC('slow', 2);
      },
      describe(rank, sheet) {
        return [
          `First spear: ${fmt(eFirst(rank, sheet))} physical, each additional spear: +${fmt(eAdditional(rank, sheet))}`,
          `With 5 spears: ${fmt(rendDamage(rank, sheet, 5))}`,
        ];
      },
    },
    // "Kalista pulls her Oathsworn to her; they can dash to knock up enemies." No damage.
    R: {
      slot: 'R',
      name: 'Fate’s Call',
      icon: kitIcon('Kalista', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Pulls the Oathsworn ally to Kalista; they dash and knock up enemies (no damage).'];
      },
    },
  },
};
