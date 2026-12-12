/**
 * Zyra — values from CommunityDragon zyra.bin.json (reference/kits/Zyra.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Zyra/*, Zyra#Pets).
 */
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Zyra';

// Plants (Thorn Spitter from Q, Vine Lasher from E): 15–75 (+20% AP), 0.8 attack speed, 8 s.
const PLANT_AP = 0.2;
const PLANT_INTERVAL = 1 / 0.8;
const PLANT_LIFE = 8;
const PLANT_SECOND = 0.5; // a plant that isn't the first to attack the target deals 50%
const PLANT_ENRAGED = 1.5; // Stranglethorns: a flurry of two shots at 75%
const ENRAGE_LIFE = 10;
const MAX_SEEDS = 8;

const Q_BASE = [60, 100, 140, 180, 220];
const Q_AP = 0.65;
const Q_CD = [7, 6.5, 6, 5.5, 5];
const Q_DELAY = 0.625;
const W_RECHARGE = [16, 14.5, 13, 11.5, 10];
const W_CHARGES = 2;
const E_BASE = [60, 95, 130, 165, 200];
const E_AP = 0.6;
const E_CD = 11;
const E_ROOT = [1, 1.25, 1.5, 1.75, 2];
const E_HIT = 0.25 + 0.6; // cast + vines travelling ~700 units at 1150 speed
const R_BASE = [200, 300, 400];
const R_AP = 0.7;
const R_CD = [110, 100, 90];
const R_EXPAND = 0.5;
const R_KNOCKUP_AT = 2;
const CAST = 0.25;

export const plantDamage = (s: StatSheet) => byLevel(15, 75, s.level) + PLANT_AP * s.total.ap;
/** Garden of Thorns seed interval: 13.6 → 9.05 s by level. */
const seedInterval = (level: number) => byLevel(13.6, 9.05, level);
const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_AP * s.total.ap;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_AP * s.total.ap;

interface Plant {
  until: number;
  /** When it stops attacking the target (left its range): see the plantUptime option. */
  stopAt: number;
  enragedUntil: number;
}

const st = simState((sim) => ({
  seeds: sim.opt<boolean>(ID, 'passiveSeeds') ? 1 : 0,
  plants: [] as Plant[],
  /** Plants grown until this time are enraged (2 s window of Stranglethorns). */
  enrageGrowUntil: -1,
  // Rampant Growth charges. ENGINE-GAP: no ammo system; tracked here as in amumu.ts. A
  // simulation starting mid-fight (analytical DPS) starts with one charge.
  wCharges: sim.t > 0 ? 1 : W_CHARGES,
  wRechargeAt: Infinity,
}));

const hasteFactor = (sim: SimApi) => 100 / (100 + sim.sheet.total.abilityHaste + sim.sheet.total.basicAbilityHaste);

function updateCharges(sim: SimApi, rank: number) {
  const s = sim.state(st);
  while (s.wCharges < W_CHARGES && s.wRechargeAt <= sim.t + 1e-9) {
    s.wCharges++;
    s.wRechargeAt = s.wCharges < W_CHARGES ? s.wRechargeAt + rankValue(W_RECHARGE, rank) * hasteFactor(sim) : Infinity;
  }
  return s;
}

const uptime = (sim: SimApi) => Math.min(PLANT_LIFE, Math.max(0, sim.opt<number>(ID, 'plantUptime')));

/** Grow a plant from a seed (if any): it attacks on spawn, then every 1.25 s while in range. */
function grow(sim: SimApi, slot: 'Q' | 'E', name: string) {
  const s = sim.state(st);
  if (s.seeds <= 0) return;
  s.seeds--;
  const plant: Plant = {
    until: sim.t + PLANT_LIFE,
    stopAt: sim.t + uptime(sim),
    enragedUntil: sim.t <= s.enrageGrowUntil ? sim.t + ENRAGE_LIFE : -1,
  };
  s.plants.push(plant);
  // Damage snapshots at spawn (wiki).
  const raw = plantDamage(sim.sheet);
  const attack = () => {
    if (sim.t > Math.min(plant.stopAt, plant.until) + 1e-9) {
      s.plants = s.plants.filter((p) => p !== plant);
      return;
    }
    if (sim.target.targetable) {
      const alive = s.plants.filter((p) => p.until >= sim.t);
      const first = alive[0] === plant;
      const mult = (first ? 1 : PLANT_SECOND) * (sim.t <= plant.enragedUntil ? PLANT_ENRAGED : 1);
      // Plant attacks apply spell effects as area damage.
      sim.deal(hit(ID, slot, `${slot} · ${name}`, 'magic', raw * mult, ['ability', 'aoe']));
      if (slot === 'E') sim.applyCC('slow', 2);
    }
    sim.schedule(PLANT_INTERVAL, attack, 'dot');
  };
  sim.schedule(0, attack, 'dot');
}

const plantUptimeOf = (ctx: AnalyticContext) => Math.min(PLANT_LIFE, Math.max(0, ctx.opt<number>('plantUptime')));
/**
 * Plants: Deadly Spines and Grasping Roots grow one per seed (from the passive and Rampant Growth);
 * each attacks every 1.25 s while on the target, at 50% unless it is the oldest alive, 150% enraged
 * by Stranglethorns. Followed along a combo; in a rotation, seeds limit the plants.
 */
function plants(ctx: AnalyticContext, w: AnalyticWindow) {
  const up = plantUptimeOf(ctx);
  const per = up > 0 ? Math.floor(up / PLANT_INTERVAL + 1e-9) + 1 : 0;
  const passive = ctx.opt<boolean>('passiveSeeds');
  if (!w.castTimes) {
    const seeds = (passive ? w.duration / seedInterval(ctx.level) : 0) + (w.castsBySlot.W ?? 0);
    const grow = { Q: w.castsBySlot.Q ?? 0, E: w.castsBySlot.E ?? 0 };
    const f = Math.min(1, seeds / Math.max(1e-9, grow.Q + grow.E));
    const k = Math.max(1, (grow.Q + grow.E) * f * (up / Math.max(1e-9, w.duration)));
    const mult = (1 + PLANT_SECOND * (k - 1)) / k;
    return { Q: grow.Q * f * per * mult, E: grow.E * f * per * mult };
  }
  let seeds = passive ? 1 : 0;
  const nextSeed = passive ? seedInterval(ctx.level) : Infinity;
  const live: { slot: 'Q' | 'E'; from: number; stop: number; until: number; enraged: number }[] = [];
  const ev: { t: number; s: string }[] = [];
  for (const t of w.castTimes.W ?? []) ev.push({ t, s: 'W' });
  for (const t of w.castTimes.Q ?? []) ev.push({ t: t + Q_DELAY, s: 'Q' });
  for (const t of w.castTimes.E ?? []) ev.push({ t: t + E_HIT, s: 'E' });
  for (const t of w.castTimes.R ?? []) ev.push({ t: t + CAST, s: 'R' });
  ev.sort((a, b) => a.t - b.t);
  let seedAt = nextSeed;
  let enrageGrowUntil = -1;
  for (const e of ev) {
    for (; seedAt <= e.t; seedAt += seedInterval(ctx.level)) seeds = Math.min(MAX_SEEDS, seeds + 1);
    if (e.s === 'W') seeds = Math.min(MAX_SEEDS, seeds + 1);
    else if (e.s === 'R') {
      enrageGrowUntil = e.t + R_KNOCKUP_AT;
      for (const p of live)
        if (p.until >= e.t) {
          p.enraged = e.t + ENRAGE_LIFE;
          p.until = e.t + PLANT_LIFE;
          p.stop = Math.max(p.stop, e.t + up);
        }
    } else if (seeds > 0) {
      seeds--;
      live.push({ slot: e.s as 'Q' | 'E', from: e.t, stop: e.t + up, until: e.t + PLANT_LIFE, enraged: e.t <= enrageGrowUntil ? e.t + ENRAGE_LIFE : -1 });
    }
  }
  const out = { Q: 0, E: 0 };
  for (const p of live)
    for (let t = p.from; t <= Math.min(p.stop, p.until) + 1e-9; t += PLANT_INTERVAL) {
      const first = live.find((o) => o.from <= t && o.until >= t) === p;
      out[p.slot] += (first ? 1 : PLANT_SECOND) * (t <= p.enraged ? PLANT_ENRAGED : 1);
    }
  return out;
}

const effect: Effect = {
  id: ID,
  name: 'Zyra',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const p = plants(ctx, w);
      const d = plantDamage(ctx.sheet);
      return [
        { source: 'Q · Thorn Spitter', magic: p.Q * d, aoe: true },
        { source: 'E · Vine Lasher', magic: p.E * d, aoe: true },
      ];
    },
  },
  options: [
    {
      id: 'passiveSeeds',
      label: 'Garden of Thorns seeds near the fight',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'One seed at the start and one every 13.6–9 s (by level), besides Rampant Growth seeds.',
    },
    {
      id: 'plantUptime',
      label: 'Seconds each plant keeps attacking the target',
      type: 'number',
      default: 6,
      min: 0,
      max: 8,
      step: 1,
      affects: ['damage'],
      help: 'Plants live 8 s and are static: they stop when the target leaves their range.',
    },
  ],
  notes: [
    'Each Deadly Spines / Grasping Roots grows one plant if a seed is available.',
    'A plant deals 50% damage unless it is the oldest plant alive.',
  ],
  hooks: {
    init(sim) {
      sim.state(st);
      if (!sim.opt<boolean>(ID, 'passiveSeeds')) return;
      const spawn = () => {
        const s = sim.state(st);
        s.seeds = Math.min(MAX_SEEDS, s.seeds + 1);
        sim.schedule(seedInterval(sim.level), spawn, 'periodic');
      };
      sim.schedule(seedInterval(sim.level), spawn, 'periodic');
    },
  },
};

export const zyra: ChampionKit = {
  key: 'Zyra',
  effect,
  passive: {
    name: 'Garden of Thorns',
    icon: kitIcon('Zyra', 'P'),
    describe(sheet) {
      return [
        `Plant attacks: ${fmt(plantDamage(sheet))} magic every ${fmt(PLANT_INTERVAL, 2)} s for ${PLANT_LIFE} s`,
        `Seed every ${fmt(seedInterval(sheet.level), 1)} s`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['W', 'E', 'W', 'Q', 'R', 'AA', 'AA'],
  defaultPriority: ['R', 'W', 'E', 'Q', 'AA'],
  abilities: {
    // Deadly Spines: "spines appear after 0.625 s, dealing 60–220 (+65% AP) magic damage. A hit seed
    // sprouts a Thorn Spitter (8 s)."
    Q: {
      slot: 'Q',
      name: 'Deadly Spines',
      icon: kitIcon('Zyra', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(Q_DELAY, () => {
          if (sim.target.targetable) sim.deal(hit(ID, 'Q', 'Q · Deadly Spines', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          grow(sim, 'Q', 'Thorn Spitter');
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}; grows a Thorn Spitter on a seed`];
      },
    },
    // Rampant Growth: "plants a seed. 2 charges, recharge 16–10 s."
    W: {
      slot: 'W',
      name: 'Rampant Growth',
      icon: kitIcon('Zyra', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      // Base: the charge recharge time (the long-run cast rate). The cast sets the real cooldown.
      cooldown: (rank) => rankValue(W_RECHARGE, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0, charges: W_CHARGES },
      canCast: (sim, rank) => updateCharges(sim, rank).wCharges > 0,
      cast(sim, rank) {
        const s = updateCharges(sim, rank);
        s.wCharges = Math.max(0, s.wCharges - 1);
        if (s.wRechargeAt === Infinity) s.wRechargeAt = sim.t + rankValue(W_RECHARGE, rank) * hasteFactor(sim);
        sim.setCooldownRemaining('W', s.wCharges > 0 ? 0 : Math.max(0, s.wRechargeAt - sim.t));
        s.seeds = Math.min(MAX_SEEDS, s.seeds + 1);
      },
      describe(rank) {
        return [`Plants a seed; 2 charges, ${fmt(rankValue(W_RECHARGE, rank), 1)} s recharge`];
      },
    },
    // Grasping Roots: "deals 60–200 (+60% AP) magic damage and roots for 1–2 s. A hit seed sprouts a
    // Vine Lasher (8 s) whose attacks slow."
    E: {
      slot: 'E',
      name: 'Grasping Roots',
      icon: kitIcon('Zyra', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => CAST + 0.15,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(E_HIT, () => {
          if (sim.target.targetable) {
            sim.deal(hit(ID, 'E', 'E · Grasping Roots', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
            sim.applyCC('root', rankValue(E_ROOT, rank));
          }
          grow(sim, 'E', 'Vine Lasher');
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}, root ${fmt(rankValue(E_ROOT, rank), 2)} s; grows a Vine Lasher on a seed`];
      },
    },
    // Stranglethorns: "deals 200–400 (+70% AP) magic damage as it expands; after 2 s knocks up for
    // 1 s. Plants in it (or grown in the next 2 s) are enraged: duration refreshed, 150% damage."
    R: {
      slot: 'R',
      name: 'Stranglethorns',
      icon: kitIcon('Zyra', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(CAST, () => {
          const s = sim.state(st);
          s.enrageGrowUntil = sim.t + R_KNOCKUP_AT;
          for (const p of s.plants)
            if (p.until >= sim.t) {
              p.enragedUntil = sim.t + ENRAGE_LIFE;
              p.until = sim.t + PLANT_LIFE;
              p.stopAt = Math.max(p.stopAt, sim.t + uptime(sim));
            }
        });
        sim.schedule(CAST + R_EXPAND, () => {
          if (sim.target.targetable) sim.deal(hit(ID, 'R', 'R · Stranglethorns', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
        sim.schedule(CAST + R_KNOCKUP_AT, () => {
          if (sim.target.targetable) sim.applyCC('knockup', 1);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}, knock-up after ${R_KNOCKUP_AT} s; enrages plants (150% damage)`];
      },
    },
  },
};
