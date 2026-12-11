/**
 * Yorick — numbers from CommunityDragon game data (reference/kits/Yorick.json, 16.24),
 * mechanics from the League Wiki.
 */
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet } from '../../engine/types';
import { byLevelGrowth, fmt, rankValue } from '../util';
import { heal, hit, kitIcon, missingHealth } from './shared';

const ID = 'kit:Yorick';

// Shepherd of Souls: Mist Walkers
const MAX_GRAVES = 4;
const MAX_WALKERS = 4; // per summoner: Yorick's own, and the Maiden's
const AWAKEN_GRAVES = 3;
const SPAWN_DELAY = 1;
/**
 * Mist Walker attack speed: 0.5 base, 0.5 ratio, +8–80% bonus attack speed on the stat growth
 * curve (V25.12; game data BonusAttackSpeed): 0.54 at level 1, 0.90 at 18.
 */
const walkerAS = (level: number) => 0.5 + 0.5 * byLevelGrowth(0.08, 0.8, level);
/** Mist Walker AD: 15 → 100 by level (+20% bonus AD) (game data; the wiki lists 15–113). */
export const walkerAD = (s: StatSheet) => byLevelGrowth(15, 100, s.level) + 0.2 * bonus(s, 'ad');

// Last Rites / Awakening
const Q_BASE = [30, 50, 70, 90, 110];
const Q_AD = 0.5;
const Q_CD = [6, 5.5, 5, 4.5, 4];

// Dark Procession (wall): no damage
const W_CD = [20, 18, 16, 14, 12];

// Mourning Mist
const E_MAX_HP = [0.06, 0.065, 0.07, 0.075, 0.08];
const E_AP = 0.03 / 100; // +3% max health per 100 AP
const E_SHRED = [0.13, 0.16, 0.19, 0.22, 0.25];
const E_CD = [12, 11, 10, 9, 8];
const E_CAST = 0.25;
const E_TRAVEL = 0.35; // ≈ 600 units at 1800 speed
const E_MARK = 4;
const CURSED = 'yorick.cursed';

// Eulogy of the Isles: Maiden of the Mist
const R_WALKERS = [2, 3, 4];
const R_MAIDEN_AD = [50, 75, 100];
const R_MARK = [0.02, 0.025, 0.03];
const R_CD = [160, 130, 100];
const R_CAST = 0.5;
const MAIDEN_AS = 1;
const MAIDEN_MARK = 'yorick.maidenMark';

const qBonus = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AD * s.total.ad;
const ePct = (rank: number, s: StatSheet) => rankValue(E_MAX_HP, rank) + E_AP * s.total.ap;
const maidenHit = (rank: number, s: StatSheet) => rankValue(R_MAIDEN_AD, rank) + 0.3 * bonus(s, 'ad');

const st = simState((sim) => ({
  graves: Math.max(0, Math.min(MAX_GRAVES, Math.round(sim.opt<number>(ID, 'graves')))),
  /** Expiry times of Yorick's own Mist Walkers and of the Maiden's. */
  walkers: [] as number[],
  maidenWalkers: [] as number[],
  /** Last Rites empowerment waiting for the next attack (by cast). */
  qPending: false,
  qCast: 0,
}));

const alive = (list: number[], t: number) => list.filter((until) => until > t + 1e-9).length;

/** Mist Walkers attack the target until `until` (physical damage, no on-hits). */
function summonWalker(sim: SimApi, list: number[], label: string) {
  const until = sim.t + SPAWN_DELAY + sim.opt<number>(ID, 'walkerUptime');
  list.push(until);
  const attack = () => {
    if (sim.t > until + 1e-9) return;
    if (sim.target.targetable) sim.deal(hit(ID, 'P', label, 'physical', walkerAD(sim.sheet), ['proc']));
    sim.schedule(1 / walkerAS(sim.level), attack, 'dot');
  };
  // Scheduled as 'dot' so the "damage after the combo" setting covers summons.
  sim.schedule(SPAWN_DELAY, attack, 'dot');
}

/** Awakening: with 3+ graves, each raises a Mist Walker (up to 4 alive). */
function awaken(sim: SimApi) {
  const s = sim.state(st);
  if (s.graves < AWAKEN_GRAVES) return;
  const n = Math.min(s.graves, MAX_WALKERS - alive(s.walkers, sim.t));
  s.graves = 0;
  for (let i = 0; i < n; i++) summonWalker(sim, s.walkers, 'Passive · Mist Walkers');
}

/** Last Rites hit a champion: a grave; Awakening as soon as there are 3. */
function lastRitesHit(sim: SimApi) {
  const s = sim.state(st);
  s.graves = Math.min(MAX_GRAVES, s.graves + 1);
  if (sim.opt<boolean>(ID, 'autoAwaken')) awaken(sim);
}

/** Touch of the Maiden: Yorick's next attack or Mourning Mist hit consumes the mark. */
function consumeMaidenMark(sim: SimApi, add: (inst: ReturnType<typeof hit>) => void) {
  if (!sim.target.hasDebuff(MAIDEN_MARK) || sim.rank('R') <= 0) return;
  sim.target.setDebuff(MAIDEN_MARK, -1);
  add(hit(ID, 'R', 'R · Touch of the Maiden', 'magic', rankValue(R_MARK, sim.rank('R')) * sim.target.maxHp, ['proc']));
}

const effect: Effect = {
  id: ID,
  name: 'Yorick',
  kind: 'kit',
  options: [
    {
      id: 'graves',
      label: 'Graves at fight start',
      type: 'number',
      default: AWAKEN_GRAVES,
      min: 0,
      max: MAX_GRAVES,
      step: 1,
      affects: ['damage'],
      help: 'Graves come from nearby deaths (minions) and from Last Rites hits on champions.',
    },
    {
      id: 'autoAwaken',
      label: 'Raise Mist Walkers when Last Rites hits with 3+ graves',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Awakening (Q recast) consumes the graves; each raises a Mist Walker after 1 s.',
    },
    {
      id: 'walkerUptime',
      label: 'Mist Walkers attack the target for (s)',
      type: 'number',
      default: 5,
      min: 0,
      max: 30,
      step: 1,
      affects: ['damage'],
      help: 'Mist Walkers are fragile (100–330 health): how long each keeps attacking.',
    },
    {
      id: 'maidenUptime',
      label: 'Maiden of the Mist attacks the target for (s)',
      type: 'number',
      default: 10,
      min: 0,
      max: 60,
      step: 1,
      affects: ['damage'],
    },
  ],
  notes: [
    'Awakening is cast right after Last Rites hits once 3+ graves are up.',
    'Summons stay on the target for the chosen time: no chasing or retargeting.',
    'Mist Walker attack speed follows the wiki (0.54–0.96 by level).',
  ],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      const s = sim.state(st);
      if (s.qPending) {
        s.qPending = false;
        sim.restartCooldown('Q'); // cooldown starts after the empowered attack (wiki: post-effect)
        h.basic.flat += qBonus(sim.rank('Q'), sim.sheet);
        h.basic.source = 'Q · Last Rites';
        lastRitesHit(sim);
      }
      consumeMaidenMark(sim, (inst) => h.addOnHit(inst));
    },
    resistReduction(sim, type) {
      if (type === 'physical' && sim.target.hasDebuff(CURSED)) return { pct: rankValue(E_SHRED, sim.rank('E')) };
      return undefined;
    },
  },
};

export const yorick: ChampionKit = {
  key: 'Yorick',
  effect,
  passive: {
    name: 'Shepherd of Souls',
    icon: kitIcon('Yorick', 'P'),
    describe(sheet) {
      return [
        `Mist Walkers: ${fmt(walkerAD(sheet))} physical per attack, ${fmt(walkerAS(sheet.level), 2)} attacks/s`,
        'Up to 4 graves; Awakening raises one Mist Walker per grave (up to 4).',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'Q', 'AA', 'R', 'AA', 'AA', 'Q', 'AA', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'AA'],
  abilities: {
    // "Yorick's next attack within 5 s deals 30–110 (+50% AD) bonus physical damage. Resets the
    // attack timer. Hitting a champion raises a grave. Awakening (recast, 3+ graves): each grave
    // raises a Mist Walker."
    Q: {
      slot: 'Q',
      name: 'Last Rites',
      icon: kitIcon('Yorick', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0,
      cast(sim, rank) {
        const s = sim.state(st);
        const id = ++s.qCast;
        s.qPending = true;
        sim.resetAttack();
        // If no attack consumes it within one attack period (analytical mode), count it anyway.
        sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
          if (!s.qPending || s.qCast !== id) return;
          s.qPending = false;
          sim.restartCooldown('Q'); // cooldown starts after the empowered attack (wiki: post-effect)
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Last Rites', 'physical', qBonus(rank, sim.sheet), ['basic']));
          const L = Math.min(18, sim.level);
          const base = 10 + 2 * (Math.min(L, 6) - 1) + 3 * Math.max(0, Math.min(L, 12) - 6) + 5 * Math.max(0, L - 12);
          heal(sim, 'Yorick', 'Q', 'Q · Last Rites', base + ([6, 7, 8, 9, 10][rank - 1] / 100) * missingHealth(sim));
          lastRitesHit(sim);
        });
      },
      describe(rank, sheet) {
        return [`Next attack: +${fmt(qBonus(rank, sheet))} physical (${fmt(rankValue(Q_BASE, rank))} + 50% AD), resets the attack timer`];
      },
    },
    // "Summons a wall of Mist Walkers that blocks enemy movement." No damage.
    W: {
      slot: 'W',
      name: 'Dark Procession',
      icon: kitIcon('Yorick', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      canCast: () => false,
      cast() {},
      describe() {
        return ['Wall that traps enemies (no damage).'];
      },
    },
    // "Deals 6–8% (+3% per 100 AP) of the target's max health magic damage, slows 30%, and
    // Curses for 4 s: Cursed enemies lose 13–25% armor."
    E: {
      slot: 'E',
      name: 'Mourning Mist',
      icon: kitIcon('Yorick', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      cast(sim, rank) {
        sim.schedule(E_CAST + E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Mourning Mist', 'magic', ePct(rank, sim.sheet) * sim.target.maxHp, ['ability', 'aoe']));
          consumeMaidenMark(sim, (inst) => sim.deal(inst));
          sim.target.setDebuff(CURSED, E_MARK);
          sim.applyCC('slow', 1.5);
        });
      },
      describe(rank, sheet, target) {
        const pct = ePct(rank, sheet);
        return [
          `Magic damage: ${fmt(pct * 100, 2)}% max health (${fmt(pct * target.maxHealth)})`,
          `Cursed 4 s: −${fmt(rankValue(E_SHRED, rank) * 100)}% armor`,
        ];
      },
    },
    // "Summons the Maiden of the Mist and 2/3/4 Mist Walkers. The Maiden attacks for 50/75/100
    // (+30% bonus AD) magic damage and marks champions; Yorick's next attack or Mourning Mist
    // hit on the mark deals 2/2.5/3% max health magic damage."
    R: {
      slot: 'R',
      name: 'Eulogy of the Isles',
      icon: kitIcon('Yorick', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          const s = sim.state(st);
          const n = Math.min(rankValue(R_WALKERS, rank), MAX_WALKERS - alive(s.maidenWalkers, sim.t));
          for (let i = 0; i < n; i++) summonWalker(sim, s.maidenWalkers, 'R · Mist Walkers');
          const until = sim.t + SPAWN_DELAY + sim.opt<number>(ID, 'maidenUptime');
          const attack = () => {
            if (sim.t > until + 1e-9) return;
            if (sim.target.targetable) {
              sim.deal(hit(ID, 'R', 'R · Maiden of the Mist', 'magic', maidenHit(rank, sim.sheet), ['proc']));
              sim.target.setDebuff(MAIDEN_MARK, 3600);
            }
            sim.schedule(1 / MAIDEN_AS, attack, 'dot');
          };
          sim.schedule(SPAWN_DELAY, attack, 'dot');
        });
      },
      describe(rank, sheet, target) {
        return [
          `Maiden: ${fmt(maidenHit(rank, sheet))} magic per attack (1 attack/s) + ${rankValue(R_WALKERS, rank)} Mist Walkers`,
          `Touch of the Maiden: ${fmt(rankValue(R_MARK, rank) * 100, 1)}% max health (${fmt(rankValue(R_MARK, rank) * target.maxHealth)}) magic`,
        ];
      },
    },
  },
};
