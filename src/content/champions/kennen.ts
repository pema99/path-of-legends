/**
 * Kennen — numbers from CommunityDragon game data (reference/kits/Kennen.json, 16.24),
 * mechanics and timings from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { add, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Kennen';

const MARK = 'kennen.mark';
const MARK_MAX = 3;
const MARK_DURATION = 6;
const STUN = 1.25;
const STUN_REDUCED = 0.5;
const STUN_DR = 'kennen.stunDR';
const STUN_DR_DURATION = 6;
const R_MARK_IMMUNE = 'kennen.rImmune';

const Q_BASE = [75, 125, 175, 225, 275];
const Q_AP = 0.75;
const Q_CD = [7, 6.25, 5.5, 4.75, 4];
const Q_CAST = 0.175;
const Q_TRAVEL = 0.3; // ~500 units at 1700 speed

const W_ON_HIT = [35, 45, 55, 65, 75];
const W_ON_HIT_BONUS_AD = [0.8, 0.9, 1, 1.1, 1.2];
const W_ON_HIT_AP = 0.35;
const W_STACKS = 4; // the 5th attack is empowered
const W_BASE = [70, 95, 120, 145, 170];
const W_AP = 0.8;
const W_CD = [13, 11.25, 9.5, 7.75, 6];
const W_CAST = 0.25;

const E_BASE = [80, 120, 160, 200, 240];
const E_AP = 0.8;
const E_CD = [10, 9, 8, 7, 6];
const E_AS = [50, 65, 80, 95, 110];
const E_AS_DURATION = 5;
const E_FULL = 2;
const E_EARLY = 0.5; // recast available after 0.5 s
const E_HIT = 0.25; // passing through the target

const R_BASE = [50, 85, 120];
const R_AP = 0.25;
const R_AMP = 0.1; // each later bolt on the same target: +10%, up to +50%
const R_AMP_MAX = 0.5;
const R_RESISTS = [25, 50, 75];
const R_CD = 120;
const R_CAST = 0.25;
const R_TICK = 0.5;
const R_BOLTS = 6;

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
const wOnHit = (rank: number, sheet: StatSheet) =>
  rankValue(W_ON_HIT, rank) + rankValue(W_ON_HIT_BONUS_AD, rank) * bonus(sheet, 'ad') + W_ON_HIT_AP * sheet.total.ap;
/** The empowered attack's bonus crits for 140% (+40% of bonus crit damage), game data. */
const wCritDamage = (sheet: StatSheet) => 1.4 + 0.4 * (sheet.total.critDamage / 100);
const wActive = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + W_AP * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap;
const rBolt = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AP * sheet.total.ap;
/** Bolt i (0-based) on the same target deals 1 + 10% × i, up to 150%. */
export const rBoltMultiplier = (i: number) => 1 + Math.min(R_AMP_MAX, R_AMP * i);

const st = simState((sim) => ({
  surge: Math.max(0, Math.min(W_STACKS, sim.opt<number>(ID, 'surgeStacks'))),
  stormUntil: -1,
  rMarks: 0,
}));

/** Apply a Mark of the Storm; the third stuns. `fromR` respects Slicing Maelstrom's per-target cap. */
function mark(sim: SimApi, fromR = false) {
  if (fromR) {
    // Slicing Maelstrom applies at most 3 Marks per target, then none for 6 s.
    if (sim.target.hasDebuff(R_MARK_IMMUNE)) return;
    const s = sim.state(st);
    if (++s.rMarks >= MARK_MAX) sim.target.setDebuff(R_MARK_IMMUNE, MARK_DURATION);
  }
  const n = sim.target.addStacks(MARK, 1, MARK_MAX, MARK_DURATION);
  if (n < MARK_MAX) return;
  sim.target.clearStacks(MARK);
  sim.applyCC('stun', sim.target.hasDebuff(STUN_DR) ? STUN_REDUCED : STUN);
  sim.target.setDebuff(STUN_DR, STUN_DR_DURATION);
}

/** Electrical Surge: every 5th attack is empowered. */
const surges = (ctx: AnalyticContext, w: AnalyticWindow) => {
  if (ctx.rank('W') <= 0) return 0;
  const start = Math.max(0, Math.min(W_STACKS, ctx.opt<number>('surgeStacks')));
  return w.fresh ? Math.floor((w.autos + start) / (W_STACKS + 1)) : w.autos / (W_STACKS + 1);
};
const eDuration = (ctx: AnalyticContext) => (ctx.opt<string>('eRecast') === 'full' ? E_FULL : E_EARLY);
const R_TOTAL_MULT = Array.from({ length: R_BOLTS }, (_, i) => rBoltMultiplier(i)).reduce((a, b) => a + b, 0);
/** Mark of the Storm: three marks stun. */
const marks = (ctx: AnalyticContext, w: AnalyticWindow) =>
  (w.castsBySlot.Q ?? 0) + (w.castsBySlot.W ?? 0) + (w.castsBySlot.E ?? 0) + surges(ctx, w) + Math.min(MARK_MAX, R_BOLTS) * (w.castsBySlot.R ?? 0);

const effect: Effect = {
  id: ID,
  name: 'Kennen',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const r = ctx.rank('W');
      if (r <= 0) return {};
      const c = Math.min(1, ctx.sheet.total.critChance / 100);
      return [{ source: 'W · Electrical Surge (attack)', magic: surges(ctx, w) * wOnHit(r, ctx.sheet) * (1 + c * (wCritDamage(ctx.sheet) - 1)), onHit: true }];
    },
    stats: (ctx, w) => {
      const r = ctx.rank('E');
      const up = r > 0 ? uptime(w.castsBySlot.E ?? 0, w, eDuration(ctx) + E_AS_DURATION) * (E_AS_DURATION / (eDuration(ctx) + E_AS_DURATION)) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * rankValue(E_AS, r), kind: 'buff', source: 'Lightning Rush' }] : [];
    },
    adjust: (ctx, w) => {
      const stuns = w.fresh ? Math.floor(marks(ctx, w) / MARK_MAX) : marks(ctx, w) / MARK_MAX;
      w.cc += stuns;
      w.immobilizes += stuns;
    },
  },
  options: [
    {
      id: 'surgeStacks',
      label: 'Electrical Surge stacks at fight start (0–4)',
      type: 'number',
      default: 0,
      min: 0,
      max: W_STACKS,
      step: 1,
      affects: ['damage'],
      help: 'At 4 stacks the next attack deals Electrical Surge’s bonus damage.',
    },
    {
      id: 'eRecast',
      label: 'Lightning Rush ended',
      type: 'select',
      default: 'early',
      choices: [
        { value: 'early', label: 'Early, to attack (0.5 s)' },
        { value: 'full', label: 'Full duration (2 s)' },
      ],
      affects: ['damage'],
    },
    {
      id: 'rResists',
      label: 'Slicing Maelstrom bonus armor and MR in eHP',
      type: 'boolean',
      default: false,
      affects: ['ehp'],
      help: '+25/50/75 armor and MR for the storm’s 3 s.',
    },
  ],
  notes: ['Lightning Rush’s attack speed lasts 5 s (in game, critical strikes extend it).'],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic || sim.rank('W') <= 0) return;
      const s = sim.state(st);
      if (s.surge < W_STACKS) {
        s.surge++;
        return;
      }
      s.surge = 0;
      const raw = wOnHit(sim.rank('W'), sim.sheet) * sim.critMultiplier(wCritDamage(sim.sheet));
      h.addOnHit(hit(ID, 'W', 'W · Electrical Surge (attack)', 'magic', raw, ['onHit']));
      mark(sim);
    },
  },
  defense(ctx) {
    const rank = ctx.rank('R');
    if (!ctx.opt<boolean>('rResists') || rank <= 0) return undefined;
    const r = rankValue(R_RESISTS, rank);
    return { armor: r, mr: r, describe: () => [`Slicing Maelstrom: +${r} armor and MR`] };
  },
};

export const kennen: ChampionKit = {
  key: 'Kennen',
  effect,
  passive: {
    name: 'Mark of the Storm',
    icon: kitIcon('Kennen', 'P'),
    describe() {
      return ['Abilities apply Marks; the third stuns for 1.25 s (0.5 s if stunned by it in the last 6 s).'];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['Q', 'E', 'AA', 'R', 'W', 'AA', 'Q'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Throws a shuriken dealing 75–275 (+75% AP) magic damage to the first enemy hit and applying a Mark."
    Q: {
      slot: 'Q',
      name: 'Thundering Shuriken',
      icon: kitIcon('Kennen', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }) },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Thundering Shuriken', 'magic', qDamage(rank, sim.sheet)));
          mark(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // "Passive: every 5th attack deals 35–75 (+80–120% bonus AD) (+35% AP) bonus magic damage and applies
    // a Mark; it can crit for 140%. Active: 70–170 (+80% AP) magic damage to nearby enemies that are
    // Marked or inside Slicing Maelstrom, adding a Mark."
    W: {
      slot: 'W',
      name: 'Electrical Surge',
      icon: kitIcon('Kennen', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: wActive(rank, ctx.sheet) }), aoe: true },
      canCast: (sim) => sim.target.getStacks(MARK) > 0 || sim.state(st).stormUntil > sim.t,
      cast(sim, rank) {
        sim.schedule(W_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Electrical Surge', 'magic', wActive(rank, sim.sheet), ['ability', 'aoe']));
          mark(sim);
        });
      },
      describe(rank, sheet) {
        return [
          `Every 5th attack: +${fmt(wOnHit(rank, sheet))} magic (crits for 140%)`,
          `Active: ${fmt(wActive(rank, sheet))} magic to Marked enemies`,
        ];
      },
    },
    // "Becomes lightning for 2 s (can't attack), dealing 80–240 (+80% AP) magic damage to enemies passed
    // through and applying a Mark. Recast after 0.5 s; on ending, gains 50–110% attack speed for 5 s,
    // which can exceed the attack speed cap."
    E: {
      slot: 'E',
      name: 'Lightning Rush',
      icon: kitIcon('Kennen', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }),
        aoe: true,
        lockout: (_rank, ctx) => eDuration(ctx),
        cycleExtra: (_rank, ctx) => eDuration(ctx),
      },
      cast(sim, rank) {
        const duration = sim.opt<string>(ID, 'eRecast') === 'full' ? E_FULL : E_EARLY;
        sim.blockAttacks(duration);
        sim.schedule(E_HIT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Lightning Rush', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          mark(sim);
        });
        sim.schedule(duration, () => {
          sim.restartCooldown('E'); // cooldown starts post-effect (wiki)
          const as = rankValue(E_AS, rank);
          sim.setBuff(
            'kennen.eAS',
            [add('attackSpeed', as), add('attackSpeedCap', (s) => (s.attackSpeedRatio * as) / 100)],
            E_AS_DURATION,
          );
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}; then +${rankValue(E_AS, rank)}% attack speed for 5 s`];
      },
    },
    // "A 3 s storm strikes nearby champions every 0.5 s for 50/85/120 (+25% AP) magic damage, each later
    // bolt on the same target dealing 10% more (up to 150%). Grants 25/50/75 armor and MR."
    R: {
      slot: 'R',
      name: 'Slicing Maelstrom',
      icon: kitIcon('Kennen', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: () => R_CD,
      lockout: () => 0, // Kennen can move and act during the cast time
      cast(sim, rank) {
        const s = sim.state(st);
        s.stormUntil = sim.t + R_CAST + R_TICK * R_BOLTS;
        s.rMarks = 0;
        for (let i = 0; i < R_BOLTS; i++)
          sim.schedule(R_CAST + R_TICK * (i + 1), () => {
            if (!sim.target.targetable) return;
            const raw = rBolt(rank, sim.sheet) * rBoltMultiplier(i);
            sim.deal(hit(ID, 'R', 'R · Slicing Maelstrom', 'magic', raw, ['ability', 'aoe']));
            mark(sim, true);
          });
      },
      analytic: { damage: (rank, ctx) => ({ magic: R_TOTAL_MULT * rBolt(rank, ctx.sheet) }), aoe: true, hits: R_BOLTS },
      describe(rank, sheet) {
        let total = 0;
        for (let i = 0; i < R_BOLTS; i++) total += rBoltMultiplier(i);
        return [
          `${R_BOLTS} bolts of ${fmt(rBolt(rank, sheet))} magic (+10% each, up to 150%) = ${fmt(total * rBolt(rank, sheet))}`,
          `+${rankValue(R_RESISTS, rank)} armor and MR for 3 s`,
        ];
      },
    },
  },
};
