/**
 * Bard — numbers from CommunityDragon game data (reference/kits/Bard.json, 16.24),
 * mechanics from the League Wiki.
 */
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Bard';

const MEEP_BASE = 30;
const MEEP_PER_5_CHIMES = 6; // game data DamagePerCheckpoint (V26.13: was 10)
const MEEP_AP = 0.4;
/** Meeps stored: 1, +1 at each of these chime counts (wiki table), up to 9. */
const MEEP_CAP_AT = [10, 30, 50, 65, 80, 90, 95, 100];
/** Meep recharge: 8 s (BaseMeepSpawnCD), 7/6/5/4 s at 20/40/55/70 chimes. */
const MEEP_CD_AT: [number, number][] = [
  [70, 4],
  [55, 5],
  [40, 6],
  [20, 7],
  [0, 8],
];

const Q_BASE = [80, 125, 170, 215, 260];
const Q_CD = [11, 10, 9, 8, 7];
const Q_STUN = [1, 1.2, 1.4, 1.6, 1.8];
const Q_TRAVEL = 0.35; // ~500 units at 1500 speed
const E_CD = [22, 20.5, 19, 17.5, 16];
const R_CD = [110, 95, 80];
const CAST = 0.25;
const W_HEAL_MIN = [25, 50, 75, 100, 125]; // + 40% AP
const W_HEAL_MAX = [50, 87.5, 125, 162.5, 200]; // + 70% AP, fully charged

const chimes = (opt: (id: string) => unknown) => Math.max(0, Math.round(Number(opt('chimes')) || 0));
export const meepDamage = (chimeCount: number, s: StatSheet) =>
  MEEP_BASE + MEEP_PER_5_CHIMES * Math.floor(chimeCount / 5) + MEEP_AP * s.total.ap;
export const meepCap = (chimeCount: number) => 1 + MEEP_CAP_AT.filter((c) => chimeCount >= c).length;
export const meepRecharge = (chimeCount: number) => MEEP_CD_AT.find(([c]) => chimeCount >= c)![1];

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + s.total.ap;

/** Stored meeps; one more every recharge interval while below the cap. */
const meeps = simState((sim) => ({ n: meepCap(chimes((id) => sim.opt(ID, id))), nextAt: Infinity }));

function takeMeep(sim: SimApi): boolean {
  const c = chimes((id) => sim.opt(ID, id));
  const cap = meepCap(c);
  const cd = meepRecharge(c);
  const m = sim.state(meeps);
  while (m.n < cap && sim.t >= m.nextAt) {
    m.n++;
    m.nextAt += cd;
  }
  if (m.n <= 0) return false;
  if (m.n >= cap) m.nextAt = sim.t + cd;
  m.n--;
  return true;
}

/** Meeps: the stored ones, then one per recharge. */
const meepHits = (ctx: AnalyticContext, w: AnalyticWindow) => {
  const c = chimes((id) => ctx.opt(id));
  const gained = w.duration / meepRecharge(c);
  return Math.min(w.autos, w.fresh ? meepCap(c) + Math.floor(gained) : gained);
};

const effect: Effect = {
  id: ID,
  name: 'Bard',
  kind: 'kit',
  analytic: {
    onHit: true,
    damage: (ctx, w) => [{ source: 'P · Meep', magic: meepHits(ctx, w) * meepDamage(chimes((id) => ctx.opt(id)), ctx.sheet) }],
    adjust: (ctx, w) => {
      if (chimes((id) => ctx.opt(id)) >= 5) w.cc += meepHits(ctx, w);
    },
  },
  options: [
    {
      id: 'chimes',
      label: 'Chimes collected',
      type: 'number',
      default: 20,
      min: 0,
      max: 150,
      step: 1,
      affects: ['damage'],
      help: 'Meeps: +6 damage per 5 chimes, more meeps stored and faster recharge with more chimes.',
    },
    {
      id: 'qStun',
      label: 'Cosmic Binding stuns (hits a wall or a second enemy)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
  ],
  notes: ['The fight starts with all meeps stored.'],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic || !takeMeep(sim)) return;
      const c = chimes((id) => sim.opt(ID, id));
      h.addOnHit(hit(ID, 'P', 'P · Meep', 'magic', meepDamage(c, sim.sheet), ['ability']));
      if (c >= 5) sim.applyCC('slow', 1);
    },
  },
};

export const bard: ChampionKit = {
  key: 'Bard',
  effect,
  passive: {
    name: "Traveler's Call",
    icon: kitIcon('Bard', 'P'),
    describe(sheet) {
      // Tooltips get no options: show the 0-chime meep and the per-chime growth.
      return [
        `Meep: ${fmt(meepDamage(0, sheet))} magic damage on an attack (+6 per 5 chimes); one meep per attack`,
        'Meeps stored: 1–9 and recharge 8–4 s, by chimes collected.',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['AA', 'Q', 'AA', 'AA', 'AA'],
  defaultPriority: ['Q', 'W', 'AA'],
  abilities: {
    // "Fires a bolt dealing 80–260 (+100% AP) magic damage to the first enemy hit (and the next).
    // If it hits terrain or a second enemy, the target is stunned for 1–1.8 s; otherwise slowed."
    Q: {
      slot: 'Q',
      name: 'Cosmic Binding',
      icon: kitIcon('Bard', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }),
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        sim.schedule(CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Cosmic Binding', 'magic', qDamage(rank, sim.sheet)));
          if (sim.opt<boolean>(ID, 'qStun')) sim.applyCC('stun', rankValue(Q_STUN, rank));
          else sim.applyCC('slow', rankValue(Q_STUN, rank));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}; stun ${fmt(rankValue(Q_STUN, rank), 1)} s on a wall or second enemy`];
      },
    },
    // Healing shrines: no damage.
    W: {
      slot: 'W',
      name: "Caretaker's Shrine",
      icon: kitIcon('Bard', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => 18,
      lockout: () => CAST,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [{ type: 'heal', ally: true, amount: rankValue(W_HEAL_MIN, rank) + 0.4 * ctx.sheet.total.ap }],
      },
      cast(sim, rank) {
        // Cast on an ally: "healed for an amount based on the shrine's power" (the minimum, 25–125 + 40% AP).
        heal(sim, 'Bard', 'W', "W · Caretaker's Shrine", rankValue(W_HEAL_MIN, rank) + 0.4 * sim.sheet.total.ap, { ally: true });
      },
      describe(rank, sheet) {
        return [`Ally heal: ${fmt(rankValue(W_HEAL_MIN, rank) + 0.4 * sheet.total.ap)} (up to ${fmt(rankValue(W_HEAL_MAX, rank) + 0.7 * sheet.total.ap)} once charged)`];
      },
    },
    // Terrain corridor: no damage.
    E: {
      slot: 'E',
      name: 'Magical Journey',
      icon: kitIcon('Bard', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => CAST,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Opens a one-way corridor through terrain.'];
      },
    },
    // "Puts every unit in the area into stasis for 2.5 s." No damage; stasis only makes the
    // target untargetable, so it is never used for damage.
    R: {
      slot: 'R',
      name: 'Tempered Fate',
      icon: kitIcon('Bard', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0.5,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Stasis for 2.5 s on every unit in the area (no damage).'];
      },
    },
  },
};
