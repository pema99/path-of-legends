/**
 * Vel'Koz — numbers from CommunityDragon game data (reference/kits/Velkoz.json, 16.24),
 * mechanics from the League Wiki.
 */
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Velkoz';
const DECON = 'velkoz.deconstruction';
const DECON_MAX = 3;
const DECON_DURATION = 7;
const RESEARCHED = 'velkoz.researched';
const RESEARCH_DURATION = 7;

const P_AP = 0.65;

const Q_BASE = [80, 120, 160, 200, 240];
const Q_AP = 0.9;
const Q_CD = 7;
const Q_CAST = 0.25;
const Q_HIT = 0.85; // cast + ~800 units at 1300

const W_FIRST = [30, 50, 70, 90, 110];
const W_FIRST_AP = 0.2;
const W_SECOND = [45, 75, 105, 135, 165];
const W_SECOND_AP = 0.25;
// Game data ammoRechargeTime; the wiki lists 19/18/17/16/15.
const W_RECHARGE = [18, 17, 16, 15, 14];
const W_STATIC = 1.5;
const W_CHARGES = 2;
const W_CAST = 0.25;
const W_FIRST_HIT = 0.5; // rift opens 0.25 s after the cast and cascades toward the target
const W_SECOND_HIT = 0.75; // collapse 0.75 s later

const E_BASE = [70, 100, 130, 160, 190];
const E_AP = 0.3;
const E_CD = [12, 11.5, 11, 10.5, 10];
const E_CAST = 0.25;
const E_LAND = 0.4; // 0.25–0.55 s by distance

const R_TOTAL = [450, 700, 950];
const R_TOTAL_AP = 1.25;
const R_CD = [100, 90, 80];
const R_DELAY = 0.25;
const R_CHANNEL = 2.6;
const R_TICKS = 10; // every 0.25 s
const R_TICK_INTERVAL = 0.25;
const R_STACK_INTERVAL = 0.7;

/** Organic Deconstruction: 35–205 (by level) (+65% AP) true damage. */
export const passiveDamage = (sheet: StatSheet) => byLevel(35, 205, sheet.level) + P_AP * sheet.total.ap;
export const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
const wFirst = (rank: number, sheet: StatSheet) => rankValue(W_FIRST, rank) + W_FIRST_AP * sheet.total.ap;
const wSecond = (rank: number, sheet: StatSheet) => rankValue(W_SECOND, rank) + W_SECOND_AP * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap;
export const rTick = (rank: number, sheet: StatSheet) => (rankValue(R_TOTAL, rank) + R_TOTAL_AP * sheet.total.ap) / R_TICKS;

/**
 * Void Rift charges. ENGINE-GAP: no ammo system; charges are tracked here (as Nilah E) and the
 * slot's cooldown is set to the 1.5 s static cooldown or the time until the next charge. A
 * long fight (analytical DPS, starting mid-combat) starts with one charge.
 */
const wState = simState((sim) => ({ charges: sim.t > 0 ? 1 : W_CHARGES, rechargeAt: Infinity }));

const hasteFactor = (sim: SimApi) => 100 / (100 + sim.sheet.total.abilityHaste + sim.sheet.total.basicAbilityHaste);

function updateCharges(sim: SimApi, rank: number) {
  const st = sim.state(wState);
  while (st.charges < W_CHARGES && st.rechargeAt <= sim.t + 1e-9) {
    st.charges++;
    st.rechargeAt = st.charges < W_CHARGES ? st.rechargeAt + rankValue(W_RECHARGE, rank) * hasteFactor(sim) : Infinity;
  }
  return st;
}

/**
 * An ability hit adds a Deconstruction stack; the third consumes them for true damage and,
 * once Life Form Disintegration Ray is learned, marks the champion Researched.
 */
function deconstruct(sim: SimApi) {
  if (sim.target.hasDebuff(RESEARCHED)) sim.target.setDebuff(RESEARCHED, RESEARCH_DURATION);
  if (sim.target.addStacks(DECON, 1, DECON_MAX, DECON_DURATION) < DECON_MAX) return;
  sim.target.clearStacks(DECON);
  sim.deal(hit(ID, 'P', 'Passive · Organic Deconstruction', 'true', passiveDamage(sim.sheet), ['proc']));
  if (sim.rank('R') > 0) sim.target.setDebuff(RESEARCHED, RESEARCH_DURATION);
}

/** Deal an ability hit, then apply its Deconstruction stack. */
function abilityHit(sim: SimApi, slot: 'Q' | 'W' | 'E', source: string, raw: number, aoe = false) {
  if (!sim.target.targetable) return;
  sim.deal(hit(ID, slot, source, 'magic', raw, aoe ? ['ability', 'aoe'] : ['ability']));
  deconstruct(sim);
}

/**
 * Organic Deconstruction along a combo: ability hits (and the ray every 0.7 s) add a stack; at 3,
 * true damage, and the target is Researched (7 s, refreshed by hits) so the ray deals true damage.
 * Returns the procs and the share of ray ticks on a Researched target. A third of the hits in a rotation.
 */
function deconstruction(ctx: AnalyticContext, w: AnalyticWindow) {
  if (!w.castTimes) return { procs: (w.abilityHits - R_TICKS * (w.castsBySlot.R ?? 0) + Math.ceil(R_CHANNEL / R_STACK_INTERVAL) * (w.castsBySlot.R ?? 0)) / DECON_MAX, researched: 0.5 };
  const ev: { t: number; tick: boolean }[] = [];
  for (const t of w.castTimes.Q ?? []) ev.push({ t: t + Q_HIT, tick: false });
  for (const t of w.castTimes.W ?? []) ev.push({ t: t + W_FIRST_HIT, tick: false }, { t: t + W_FIRST_HIT + W_SECOND_HIT, tick: false });
  for (const t of w.castTimes.E ?? []) ev.push({ t: t + E_CAST + E_LAND, tick: false });
  for (const t of w.castTimes.R ?? []) {
    for (let x = 0; x < R_CHANNEL; x += R_STACK_INTERVAL) ev.push({ t: t + R_DELAY + x + 1e-6, tick: false });
    for (let i = 0; i < R_TICKS; i++) ev.push({ t: t + R_DELAY + i * R_TICK_INTERVAL, tick: true });
  }
  ev.sort((a, b) => a.t - b.t);
  let stacks = 0;
  let last = -Infinity;
  let researchedUntil = -Infinity;
  let procs = 0;
  let ticks = 0;
  let researched = 0;
  for (const e of ev) {
    if (e.tick) {
      ticks++;
      if (e.t <= researchedUntil) researched++;
      continue;
    }
    if (e.t > last + DECON_DURATION) stacks = 0;
    if (e.t <= researchedUntil) researchedUntil = e.t + RESEARCH_DURATION;
    last = e.t;
    if (++stacks >= DECON_MAX) {
      stacks = 0;
      procs++;
      if (ctx.rank('R') > 0) researchedUntil = e.t + RESEARCH_DURATION;
    }
  }
  return { procs, researched: ticks ? researched / ticks : 0 };
}

const effect: Effect = {
  id: ID,
  name: "Vel'Koz",
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · Organic Deconstruction', true: deconstruction(ctx, w).procs * passiveDamage(ctx.sheet) }],
  },
  notes: [
    'Plasma Fission hits directly (no split).',
    'Void Rift starts a fight with both charges, a long fight (analytical DPS) with one.',
  ],
  hooks: {
    init(sim) {
      sim.state(wState); // create the charge state at the simulation's start time
    },
    onAttack(sim) {
      // Basic attacks refresh Deconstruction and Researched without adding stacks.
      const stacks = sim.target.getStacks(DECON);
      if (stacks > 0) sim.target.setStacks(DECON, stacks, DECON_DURATION);
      if (sim.target.hasDebuff(RESEARCHED)) sim.target.setDebuff(RESEARCHED, RESEARCH_DURATION);
    },
  },
};

export const velkoz: ChampionKit = {
  key: 'Velkoz',
  effect,
  passive: {
    name: 'Organic Deconstruction',
    icon: kitIcon('Velkoz', 'P'),
    describe(sheet) {
      return [`Third ability hit: ${fmt(passiveDamage(sheet))} true damage (${fmt(byLevel(35, 205, sheet.level))} + 65% AP)`];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['E', 'W', 'Q', 'W', 'R'],
  defaultPriority: ['R', 'E', 'Q', 'W', 'AA'],
  abilities: {
    // "Fires a bolt dealing 80–240 (+90% AP) magic damage to the first enemy hit and slowing it
    // by 70%." Cast time 0.25 s.
    Q: {
      slot: 'Q',
      name: 'Plasma Fission',
      icon: kitIcon('Velkoz', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), cc: 1 },
      cast(sim, rank) {
        sim.schedule(Q_HIT, () => {
          abilityHit(sim, 'Q', 'Q · Plasma Fission', qDamage(rank, sim.sheet));
          sim.applyCC('slow', 1 + 0.4 * (rank - 1));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // "Opens a rift dealing 30–110 (+20% AP) magic damage, then collapses 0.75 s later for 45–165
    // (+25% AP)." 2 charges, 1.5 s static cooldown. Each hit applies Deconstruction.
    W: {
      slot: 'W',
      name: 'Void Rift',
      icon: kitIcon('Velkoz', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      // Base: the charge recharge time (the long-run cast rate). The cast sets the real cooldown.
      cooldown: (rank) => rankValue(W_RECHARGE, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'W · Void Rift', magic: wFirst(rank, ctx.sheet), aoe: true },
          { source: 'W · Void Rift (collapse)', magic: wSecond(rank, ctx.sheet), aoe: true },
        ],
        hits: 2,
        charges: W_CHARGES,
      },
      canCast: (sim, rank) => updateCharges(sim, rank).charges > 0,
      cast(sim, rank) {
        const st = updateCharges(sim, rank);
        st.charges = Math.max(0, st.charges - 1);
        if (st.rechargeAt === Infinity) st.rechargeAt = sim.t + rankValue(W_RECHARGE, rank) * hasteFactor(sim);
        sim.setCooldownRemaining('W', st.charges > 0 ? W_STATIC : Math.max(W_STATIC, st.rechargeAt - sim.t));
        sim.schedule(W_FIRST_HIT, () => abilityHit(sim, 'W', 'W · Void Rift', wFirst(rank, sim.sheet), true));
        sim.schedule(W_FIRST_HIT + W_SECOND_HIT, () => abilityHit(sim, 'W', 'W · Void Rift (collapse)', wSecond(rank, sim.sheet), true));
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(wFirst(rank, sheet))} + ${fmt(wSecond(rank, sheet))} = ${fmt(wFirst(rank, sheet) + wSecond(rank, sheet))}`,
          `2 charges, ${fmt(rankValue(W_RECHARGE, rank))} s recharge`,
        ];
      },
    },
    // "After 0.25–0.55 s deals 70–190 (+30% AP) magic damage, knocks up and stuns for 0.75 s."
    // Cast time 0.25 s.
    E: {
      slot: 'E',
      name: 'Tectonic Disruption',
      icon: kitIcon('Velkoz', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST + E_LAND, () => {
          if (!sim.target.targetable) return;
          abilityHit(sim, 'E', 'E · Tectonic Disruption', eDamage(rank, sim.sheet), true);
          sim.applyCC('knockup', 0.75);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}`];
      },
    },
    // "Channels a ray for up to 2.6 s, dealing 450/700/950 (+125% AP) magic damage over the
    // duration (every 0.25 s) and applying Deconstruction every 0.7 s. Researched champions (3
    // stacks applied, 7 s) take true damage instead." No attacks or abilities while channelling.
    R: {
      slot: 'R',
      name: 'Life Form Disintegration Ray',
      icon: kitIcon('Velkoz', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_DELAY + R_CHANNEL,
      analytic: {
        // True damage on a Researched target.
        damage: (rank, ctx, w) => {
          const f = deconstruction(ctx, w).researched;
          return { magic: (1 - f) * R_TICKS * rTick(rank, ctx.sheet), true: f * R_TICKS * rTick(rank, ctx.sheet) };
        },
        aoe: true,
        hits: R_TICKS,
      },
      cast(sim, rank) {
        for (let i = 0; i < R_TICKS; i++)
          sim.schedule(R_DELAY + i * R_TICK_INTERVAL, () => {
            if (!sim.target.targetable) return;
            const researched = sim.target.hasDebuff(RESEARCHED);
            sim.deal(hit(ID, 'R', 'R · Disintegration Ray', researched ? 'true' : 'magic', rTick(rank, sim.sheet), ['ability', 'aoe']));
          });
        for (let t = 0; t < R_CHANNEL; t += R_STACK_INTERVAL)
          sim.schedule(R_DELAY + t + 1e-6, () => {
            if (sim.target.targetable) deconstruct(sim);
          });
      },
      describe(rank, sheet) {
        return [
          `Damage: ${fmt(R_TICKS * rTick(rank, sheet))} over 2.6 s (${fmt(rTick(rank, sheet))} per 0.25 s)`,
          'True damage to Researched champions',
        ];
      },
    },
  },
};
