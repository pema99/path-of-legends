/**
 * Twitch — numbers from CommunityDragon game data (reference/kits/Twitch.json, 16.24),
 * mechanics from the League Wiki.
 */
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Twitch';
const VENOM = 'twitch.venom';

const P_MAX = 6;
const P_DURATION = 6 + 1e-6; // (epsilon: the 6th tick lands exactly at expiry)
const P_TICK = 1;
const P_AP = 0.03;

const Q_CD = 16;
const Q_AS = [40, 45, 50, 55, 60];
const Q_DURATION = 6;
const Q_BUFF = 'twitch.ambush';

const W_CD = [13, 12, 11, 10, 9];
const W_CAST = 0.25;
const W_TRAVEL = 0.3; // ~450 units at 1400 units/s
const W_POOL = 3;
const W_MAX_STACKS = 4; // per cast: 1 on impact, 1 per second in the pool

const E_CD = [12, 11, 10, 9, 8];
const E_CAST = 0.25;
const E_BASE = [20, 30, 40, 50, 60];
const E_PER_STACK = [15, 20, 25, 30, 35];
const E_BAD = 0.35; // per stack
const E_AP = 0.35; // per stack, magic

const R_CD = 90;
const R_AD = [30, 45, 60];
const R_DURATION = 6;
const R_BUFF = 'twitch.spray';

/** Deadly Venom true damage per stack per second: 1 / 2 / 3 / 4 / 5 at levels 1 / 5 / 9 / 13 / 17, + 3% AP. */
export const venomPerStack = (s: StatSheet) => 1 + Math.floor((Math.min(18, Math.max(1, s.level)) - 1) / 4) + P_AP * s.total.ap;

const ePhysical = (rank: number, stacks: number, s: StatSheet) =>
  rankValue(E_BASE, rank) + stacks * (rankValue(E_PER_STACK, rank) + E_BAD * bonus(s, 'ad'));
const eMagic = (stacks: number, s: StatSheet) => stacks * E_AP * s.total.ap;

/**
 * `steady`: the simulation starts mid-combat (analytical long-run DPS): the target is assumed at
 * 6 stacks and the venom is a periodic 6-stack tick. Otherwise stacks build from hits and tick
 * every second from the first application while any remain.
 */
const st = simState((sim) => ({ steady: sim.t > 0, ticking: false }));

function venomTick(sim: SimApi) {
  const s = sim.state(st);
  const n = sim.target.getStacks(VENOM);
  if (n <= 0) {
    s.ticking = false;
    return;
  }
  sim.deal(hit(ID, 'P', 'P · Deadly Venom', 'true', n * venomPerStack(sim.sheet), ['dot']));
  sim.schedule(P_TICK, () => venomTick(sim), 'dot');
}

function applyVenom(sim: SimApi) {
  const s = sim.state(st);
  if (s.steady) return;
  sim.target.addStacks(VENOM, 1, P_MAX, P_DURATION);
  if (!s.ticking) {
    s.ticking = true;
    sim.schedule(P_TICK, () => venomTick(sim), 'dot');
  }
}

const effect: Effect = {
  id: ID,
  name: 'Twitch',
  kind: 'kit',
  options: [
    {
      id: 'wStacks',
      label: 'Venom Cask stacks applied',
      type: 'number',
      default: 2,
      min: 1,
      max: W_MAX_STACKS,
      step: 1,
      affects: ['damage'],
      help: '1 on impact, then 1 per second while the target stays in the pool (up to 4).',
    },
  ],
  notes: [
    "Ambush's attack speed starts on cast (in game, when Twitch leaves camouflage).",
    'Long-run analytical DPS assumes 6 Deadly Venom stacks at all times.',
  ],
  hooks: {
    init(sim) {
      if (sim.state(st).steady) sim.target.setStacks(VENOM, P_MAX, Infinity);
    },
    onAttack(sim) {
      // After this hit: the stack applies on hit.
      sim.schedule(0, () => applyVenom(sim));
    },
    periodic: {
      interval: P_TICK,
      fn(sim) {
        if (!sim.state(st).steady) return;
        sim.deal(hit(ID, 'P', 'P · Deadly Venom', 'true', P_MAX * venomPerStack(sim.sheet), ['dot']));
      },
    },
  },
};

export const twitch: ChampionKit = {
  key: 'Twitch',
  effect,
  passive: {
    name: 'Deadly Venom',
    icon: kitIcon('Twitch', 'P'),
    describe(sheet) {
      const d = venomPerStack(sheet);
      return [`Attacks apply venom for 6 s (up to 6 stacks): ${fmt(d, 1)} true damage per stack per second (${fmt(d * P_MAX, 1)} at 6 stacks)`];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['Q', 'W', 'AA', 'AA', 'AA', 'AA', 'R', 'AA', 'AA', 'AA', 'E'],
  defaultPriority: ['R', 'Q', 'W', 'AA', 'E'],
  abilities: {
    // "Twitch becomes camouflaged; on leaving camouflage he gains 40–60% attack speed for 6 s."
    Q: {
      slot: 'Q',
      name: 'Ambush',
      icon: kitIcon('Twitch', 'Q'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => Q_CD,
      lockout: () => 0,
      cast(sim, rank) {
        sim.setBuff(Q_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(Q_AS, rank), kind: 'buff', source: 'Ambush' }], Q_DURATION);
      },
      describe(rank) {
        return [`+${fmt(rankValue(Q_AS, rank))}% attack speed for 6 s after leaving camouflage`];
      },
    },
    // "Hurls a cask that applies Deadly Venom and leaves a pool for 3 s that slows and applies a
    // stack per second (up to 4 stacks per cast)." No damage itself.
    W: {
      slot: 'W',
      name: 'Venom Cask',
      icon: kitIcon('Twitch', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      cast(sim) {
        const n = Math.min(W_MAX_STACKS, Math.max(1, Math.round(sim.opt<number>(ID, 'wStacks'))));
        const impact = W_CAST + W_TRAVEL;
        sim.schedule(impact, () => {
          if (sim.target.targetable) sim.applyCC('slow', W_POOL);
        });
        for (let i = 0; i < n; i++)
          sim.schedule(impact + i, () => {
            if (sim.target.targetable) applyVenom(sim);
          });
      },
      describe() {
        return ['Applies Deadly Venom (1 on impact + 1 per second in the pool, up to 4) and slows'];
      },
    },
    // "Deals 20–60 physical damage plus 15–35 (+35% bonus AD) physical and 35% AP magic damage per
    // Deadly Venom stack (counted at the start of the cast)."
    E: {
      slot: 'E',
      name: 'Contaminate',
      icon: kitIcon('Twitch', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      canCast: (sim) => sim.target.getStacks(VENOM) > 0,
      cast(sim, rank) {
        const stacks = sim.target.getStacks(VENOM);
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Contaminate', 'physical', ePhysical(rank, stacks, sim.sheet), ['ability', 'aoe']));
          const magic = eMagic(stacks, sim.sheet);
          if (magic > 0) sim.deal(hit(ID, 'E', 'E · Contaminate (AP)', 'magic', magic, ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [
          `At 6 stacks: ${fmt(ePhysical(rank, P_MAX, sheet))} physical + ${fmt(eMagic(P_MAX, sheet))} magic`,
          `Per stack: ${fmt(rankValue(E_PER_STACK, rank) + E_BAD * bonus(sheet, 'ad'))} physical (base ${fmt(rankValue(E_BASE, rank))})`,
        ];
      },
    },
    // "For 6 s, Twitch gains 30/45/60 AD and 300 range; attacks pierce all enemies in a line
    // (on-hit, can crit)."
    R: {
      slot: 'R',
      name: 'Spray and Pray',
      icon: kitIcon('Twitch', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: () => R_CD,
      lockout: () => 0,
      cast(sim, rank) {
        sim.setBuff(R_BUFF, [{ stat: 'ad', op: 'add', value: rankValue(R_AD, rank), kind: 'buff', source: 'Spray and Pray' }], R_DURATION);
      },
      describe(rank) {
        return [`+${fmt(rankValue(R_AD, rank))} AD and piercing attacks for 6 s`];
      },
    },
  },
};
