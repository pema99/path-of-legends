/**
 * Rell — numbers from CommunityDragon game data (reference/kits/Rell.json, 16.24), mechanics
 * from the League Wiki.
 *
 * Ferromancy (W) switches between Mounted (Crash Down) and Dismounted (Mount Up); the current
 * state is per-run. Dismounted grants 15% armor/MR and 20% attack speed (a buff until Mount Up).
 */
import { stacksOf } from '../../engine/analytic';
import { byLevel, fmt, rankValue } from '../util';
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow, type Modifier } from '../../engine/types';
import { dot, formIcon, hit, kitIcon, shield } from './shared';

const ID = 'kit:Rell';

// Break the Mold
const P_ONHIT = 0.05; // × (armor + MR)
const P_STEAL = 0.03; // per stack, of the target's resists (snapshotted at the first stack)
const P_STACKS = 5;
const P_DURATION = 5;
// Minimum steal per stack: game data byLevel(1.5 → 3) (the wiki says 1.5–3.18).
const stealFloor = (level: number) => byLevel(1.5, 3, level);
const STACKS = 'rell.breakTheMold';
const STEAL_BUFF = 'rell.steal';

const Q_BASE = [60, 100, 140, 180, 220];
const Q_CD = [11, 10.5, 10, 9.5, 9];
const Q_CAST = 0.4;
const Q_AFTER = 0.35; // unable to act after the cast
const Q_STUN = 0.65;

const W_CD = 10;
const W_CRASH = [60, 90, 120, 150, 180];
const W_CRASH_CAST = 0.625;
const W_SHIELD = [20, 40, 60, 80, 100];
const W_SHIELD_HP = 0.11;
const W_FLIP = [10, 25, 40, 55, 70];
const W_FLIP_WINDOW = 3.5;
const DISMOUNT_RESISTS = 0.15;
const DISMOUNT_AS = 20;
const DISMOUNT_BUFF = 'rell.dismounted';

const E_CD = [14, 13, 12, 11, 10];
const E_PCT = [0.05, 0.055, 0.06, 0.065, 0.07]; // + 3% per 100 AP of max health
const E_WINDOW = 5;

const R_CD = [120, 100, 80];
const R_DPS = [75, 125, 175]; // + 55% AP per second
const R_DURATION = 2;
const R_TICK = 0.25;
const R_CAST = 0.25;

const passiveOnHit = (s: StatSheet) => P_ONHIT * (s.total.armor + s.total.mr);
const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.6 * s.total.ap;
const crashDamage = (rank: number, s: StatSheet) => rankValue(W_CRASH, rank) + 0.6 * s.total.ap;
const crashShield = (rank: number, s: StatSheet) => rankValue(W_SHIELD, rank) + W_SHIELD_HP * s.total.health;
const flipDamage = (rank: number, s: StatSheet) => rankValue(W_FLIP, rank) + 0.4 * s.total.ap;
const ePct = (rank: number, s: StatSheet) => rankValue(E_PCT, rank) + 0.0003 * s.total.ap;
const rTick = (rank: number, s: StatSheet) => (rankValue(R_DPS, rank) + 0.55 * s.total.ap) * R_TICK;

const rellState = simState(() => ({
  dismounted: false,
  flipUntil: -1,
  eUntil: -1,
  lastStackAt: -1,
}));
type St = ReturnType<typeof rellState.init>;

/** Steal per stack against this target: 3% of its resists, at least the level floor. */
const perStack = (sim: SimApi, type: 'physical' | 'magic') =>
  Math.max(stealFloor(sim.level), P_STEAL * (type === 'physical' ? sim.target.profile.armor : sim.target.profile.mr));

/** One Break the Mold stack (at most one per instant: an attack and its on-hits count once). */
function addStack(sim: SimApi, st: St) {
  if (st.lastStackAt === sim.t) return;
  st.lastStackAt = sim.t;
  const n = sim.target.addStacks(STACKS, 1, P_STACKS, P_DURATION);
  const armor = n * perStack(sim, 'physical');
  const mr = n * perStack(sim, 'magic');
  sim.setBuff(
    STEAL_BUFF,
    [
      { stat: 'armor', op: 'add', value: armor, kind: 'buff', source: 'Break the Mold' },
      { stat: 'mr', op: 'add', value: mr, kind: 'buff', source: 'Break the Mold' },
    ],
    P_DURATION,
  );
}

/** Full Tilt's explosion on the target hit by the next attack or Shattering Strike. */
function explode(sim: SimApi, st: St) {
  if (st.eUntil < sim.t) return;
  st.eUntil = -1;
  sim.deal(hit(ID, 'E', 'E · Full Tilt', 'magic', ePct(sim.rank('E'), sim.sheet) * sim.target.maxHp, ['ability', 'aoe']));
}

const reduction = { flat: 0 };

/** Ferromancy presses alternate, starting mounted: Crash Down, then Mount Up. */
const crashShare = (w: AnalyticWindow) => {
  const ws = w.castTimes?.W;
  return ws ? Math.ceil(ws.length / 2) / Math.max(1, ws.length) : 0.5;
};
/** Share of the window dismounted: from each Crash Down until the next Mount Up. */
const dismounted = (w: AnalyticWindow) => {
  const ws = w.castTimes?.W;
  if (!ws) return (w.castsBySlot.W ?? 0) > 0 ? 0.5 : 0;
  let t = 0;
  for (let i = 0; i < ws.length; i += 2) t += Math.max(0, Math.min(ws[i + 1] ?? w.duration, w.duration) - ws[i] - W_CRASH_CAST);
  return w.duration > 0 ? t / w.duration : 0;
};
/** Mount Up empowers the next attack within 3.5 s. */
const flips = (w: AnalyticWindow) => {
  const ws = w.castTimes?.W;
  if (!ws) return (w.castsBySlot.W ?? 0) * (1 - crashShare(w));
  const autos = w.autoTimes ?? [];
  let n = 0;
  for (let i = 1; i < ws.length; i += 2) if (autos.some((a) => a >= ws[i] && a <= ws[i] + W_FLIP_WINDOW)) n++;
  return n;
};
const stolen = (w: AnalyticWindow) => stacksOf(w.autos + w.casts, w, P_DURATION, P_STACKS);
const stealOf = (ctx: AnalyticContext, type: 'physical' | 'magic') =>
  Math.max(stealFloor(ctx.level), P_STEAL * (type === 'physical' ? ctx.target.armor : ctx.target.mr));

const effect: Effect = {
  id: ID,
  name: 'Rell',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [
      { source: 'Passive · Break the Mold', magic: w.autos * passiveOnHit(ctx.sheet), onHit: true },
      { source: 'W · Mount Up attack', magic: ctx.rank('W') > 0 ? flips(w) * flipDamage(ctx.rank('W'), ctx.sheet) : 0, onHit: true },
    ],
    stats: (ctx, w) => {
      const n = stolen(w);
      const mods: Modifier[] = [];
      if (n > 0)
        mods.push(
          { stat: 'armor', op: 'add', value: n * stealOf(ctx, 'physical'), kind: 'buff', source: 'Break the Mold' },
          { stat: 'mr', op: 'add', value: n * stealOf(ctx, 'magic'), kind: 'buff', source: 'Break the Mold' },
        );
      const d = ctx.rank('W') > 0 ? dismounted(w) : 0;
      if (d > 0)
        mods.push(
          { stat: 'attackSpeed', op: 'add', value: d * DISMOUNT_AS, kind: 'buff', source: 'Dismounted' },
          { stat: 'armor', op: 'mul', value: 1 + d * DISMOUNT_RESISTS, kind: 'buff', source: 'Dismounted' },
          { stat: 'mr', op: 'mul', value: 1 + d * DISMOUNT_RESISTS, kind: 'buff', source: 'Dismounted' },
        );
      return mods;
    },
    shred: (ctx, type, w) => (type === 'physical' || type === 'magic' ? { flat: stolen(w) * stealOf(ctx, type) } : undefined),
  },
  options: [
    {
      id: 'stealStacks',
      label: 'Break the Mold stacks on an enemy (eHP)',
      type: 'number',
      default: P_STACKS,
      min: 0,
      max: P_STACKS,
      step: 1,
      affects: ['ehp'],
      help: 'Each stack steals armor and MR; eHP counts the minimum per stack (1.5–3 by level).',
    },
    {
      id: 'dismountedEhp',
      label: 'Dismounted in eHP (+15% armor and MR)',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
    {
      id: 'crashShield',
      label: 'Crash Down shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Magnet Storm applies one Break the Mold stack, not one per tick.',
    'Crash Down hits on landing; the slide after it is ignored.',
  ],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      const st = sim.state(rellState);
      h.addOnHit(hit(ID, 'P', 'Passive · Break the Mold', 'magic', passiveOnHit(sim.sheet), ['onHit']));
      if (st.flipUntil >= sim.t) {
        st.flipUntil = -1;
        sim.dash();
        h.addOnHit(hit(ID, 'W', 'W · Mount Up attack', 'magic', flipDamage(sim.rank('W'), sim.sheet), ['onHit']));
        sim.applyCC('stun', 0.6);
      }
      // The explosion lands with the attack.
      sim.schedule(0, () => explode(sim, st));
    },
    onDamage(sim, dealt) {
      if (dealt.tags.includes('dot')) return;
      if (dealt.effectId !== ID && !dealt.tags.includes('basic')) return;
      addStack(sim, sim.state(rellState));
    },
    resistReduction(sim, type) {
      const n = sim.target.getStacks(STACKS);
      if (!n) return undefined;
      reduction.flat = n * perStack(sim, type);
      return reduction;
    },
  },
  defense(ctx) {
    const level = ctx.sheet.level;
    const stacks = Math.min(P_STACKS, Math.max(0, ctx.opt<number>('stealStacks')));
    const stolen = stacks * stealFloor(level);
    const dis = ctx.opt<boolean>('dismountedEhp') && ctx.rank('W') > 0;
    const armor = stolen + (dis ? DISMOUNT_RESISTS * (ctx.sheet.total.armor + stolen) : 0);
    const mr = stolen + (dis ? DISMOUNT_RESISTS * (ctx.sheet.total.mr + stolen) : 0);
    const shield = ctx.opt<boolean>('crashShield') && ctx.rank('W') > 0 ? crashShield(ctx.rank('W'), ctx.sheet) : 0;
    if (!armor && !mr && !shield) return undefined;
    return {
      armor,
      mr,
      shield,
      describe: () => [
        `Break the Mold: +${fmt(stolen, 1)} armor and MR stolen` + (dis ? '; Dismounted +15% armor and MR' : ''),
        ...(shield ? [`Crash Down shield: ${fmt(shield)}`] : []),
      ],
    };
  },
};

export const rell: ChampionKit = {
  key: 'Rell',
  effect,
  passive: {
    name: 'Break the Mold',
    icon: kitIcon('Rell', 'P'),
    describe(sheet) {
      return [
        `On-hit: ${fmt(passiveOnHit(sheet))} magic (5% armor + 5% MR)`,
        `Attacks and abilities steal 3% armor and MR per stack (at least ${fmt(stealFloor(sheet.level), 2)}), up to 5 stacks.`,
      ];
    },
  },
  defaultMaxOrder: ['W', 'Q', 'E'],
  // Full Tilt, Crash Down engage, Shattering Strike (explodes), Magnet Storm, attack, Mount Up attack.
  defaultCombo: ['E', 'W', 'Q', 'R', 'AA', 'W', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'W', 'AA'],
  abilities: {
    // "Rell lunges, dealing 60–220 (+60% AP) magic damage and stunning for 0.65 s."
    Q: {
      slot: 'Q',
      name: 'Shattering Strike',
      icon: kitIcon('Rell', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST + Q_AFTER,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        const st = sim.state(rellState);
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Shattering Strike', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('stun', Q_STUN);
          explode(sim, st);
        });
      },
      describe: (rank, sheet) => [`Magic damage: ${fmt(qDamage(rank, sheet))}, stun ${Q_STUN} s`],
    },
    // Crash Down (Mounted): "leaps, dealing 60–180 (+60% AP) magic damage, knocking up and stunning
    // for 0.8 s; shield 20–100 (+11% max health). Dismounted: 15% armor and MR, 20% attack speed."
    // Mount Up (Dismounted): "next attack within 3.5 s charges the target, dealing 10–70 (+40% AP)
    // bonus magic damage and stunning for 0.6 s. Resets the attack timer."
    W: {
      slot: 'W',
      name: 'Ferromancy: Crash Down / Mount Up',
      icon: kitIcon('Rell', 'W'),
      forms: [
        { name: 'Ferromancy: Crash Down', icon: kitIcon('Rell', 'W') },
        { name: 'Ferromancy: Mount Up', icon: formIcon('Rell', 'RellMount') },
      ],
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: (_r, _s, sim) => (sim && sim.state(rellState).dismounted ? 0 : W_CRASH_CAST),
      analytic: {
        damage: (rank, ctx, w) => [{ source: 'W · Crash Down', magic: crashShare(w) * crashDamage(rank, ctx.sheet), aoe: true }],
        lockout: () => W_CRASH_CAST / 2,
        presses: 1,
        cc: 1,
        immobilize: 1,
        dash: 1,
        resets: 0.5,
        restore: (rank, ctx, w) => [{ type: 'shield', amount: crashShare(w) * crashShield(rank, ctx.sheet), inEhp: ctx.opt<boolean>('crashShield') }],
      },
      cast(sim, rank) {
        const st = sim.state(rellState);
        if (st.dismounted) {
          st.dismounted = false;
          sim.clearBuff(DISMOUNT_BUFF);
          st.flipUntil = sim.t + W_FLIP_WINDOW;
          sim.resetAttack();
          return;
        }
        st.dismounted = true;
        shield(sim, 'Rell', 'W', 'W · Crash Down', crashShield(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'crashShield') });
        sim.dash();
        sim.schedule(W_CRASH_CAST, () => {
          sim.setBuff(
            DISMOUNT_BUFF,
            [
              { stat: 'attackSpeed', op: 'add', value: DISMOUNT_AS, kind: 'buff', source: 'Dismounted' },
              { stat: 'armor', op: 'mul', value: 1 + DISMOUNT_RESISTS, kind: 'buff', source: 'Dismounted' },
              { stat: 'mr', op: 'mul', value: 1 + DISMOUNT_RESISTS, kind: 'buff', source: 'Dismounted' },
            ],
            Infinity,
          );
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Crash Down', 'magic', crashDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('knockup', 0.4);
          sim.applyCC('stun', 0.8);
        });
      },
      describe: (rank, sheet) => [
        `Crash Down: ${fmt(crashDamage(rank, sheet))} magic, shield ${fmt(crashShield(rank, sheet))}`,
        `Mount Up: next attack +${fmt(flipDamage(rank, sheet))} magic, stun 0.6 s`,
      ],
    },
    // "Rell's next attack or Shattering Strike within 5 s explodes for 5–7% (+3% per 100 AP) of
    // the target's maximum health as magic damage." (Movement speed for her and an ally ignored.)
    E: {
      slot: 'E',
      name: 'Full Tilt',
      icon: kitIcon('Rell', 'E'),
      maxRank: 5,
      targetsEnemy: false, // the damage comes from the next attack or Shattering Strike
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: { damage: (rank, ctx) => ({ magic: ePct(rank, ctx.sheet) * ctx.target.maxHealth }), aoe: true },
      cast(sim) {
        sim.state(rellState).eUntil = sim.t + E_WINDOW;
      },
      describe: (rank, sheet, target) => [
        `Next attack or Q explodes: ${fmt(ePct(rank, sheet) * 100, 2)}% max health (${fmt(ePct(rank, sheet) * target.maxHealth)}) magic`,
      ],
    },
    // "Rell pulls nearby enemies, then for 2 s drags them, dealing 150/250/350 (+110% AP) magic
    // damage over the duration (every 0.25 s)."
    R: {
      slot: 'R',
      name: 'Magnet Storm',
      icon: kitIcon('Rell', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: (R_DURATION / R_TICK) * rTick(rank, ctx.sheet) }), aoe: true, hits: R_DURATION / R_TICK },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          addStack(sim, sim.state(rellState));
          dot(
            sim,
            { source: 'R · Magnet Storm', effectId: ID, type: 'magic', raw: rTick(rank, sim.sheet), slot: 'R', tags: ['ability', 'aoe', 'dot'] },
            R_DURATION / R_TICK,
            R_TICK,
          );
        });
      },
      describe: (rank, sheet) => [`${fmt(rTick(rank, sheet) * (R_DURATION / R_TICK))} magic over ${R_DURATION} s`],
    },
  },
};
