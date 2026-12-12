/**
 * Ashe — values from CommunityDragon game data (reference/kits/Ashe.json, 16.24), mechanics
 * from the League Wiki (V26.x).
 */
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Ashe';

// Frost Shot
const FROST_DURATION = 2;

// Ranger's Focus
const FOCUS_MAX = 4;
const FOCUS_DURATION = 4;
const Q_BUFF = 'ashe.rangersFocus';
const Q_DURATION = 6;
const Q_AS = [20, 30, 40, 50, 60];
/** DamagePerStrike: the whole 5-arrow flurry, as a fraction of AD. */
const Q_FLURRY = [1.1, 1.15, 1.2, 1.25, 1.3];
/** The first flurry fires a sixth arrow: 20% more total damage. */
const Q_FIRST_FLURRY = 1.2;

// Volley
const W_BASE = [60, 95, 130, 165, 200];
const W_CD = [18, 14.5, 11, 7.5, 4];
const W_CAST = 0.25;
const W_TRAVEL = 0.3; // speed 2000 over ~600 units

// Enchanted Crystal Arrow
const R_BASE = [200, 400, 600];
const R_CD = [100, 80, 60];
const R_CAST = 0.25;
const R_SPEED = 1600; // 1500–2100, accelerating
const R_STUN_MIN = 1;
const R_STUN_MAX = 3.5;
const R_STUN_FULL_DISTANCE = 1500;

/**
 * Frost Shot: basic attacks deal 0–100% (+ bonus crit damage, e.g. Infinity Edge's 30%) more
 * damage based on crit chance; crits deal no extra damage (CDragon DamageBonus:
 * 1 + (1 + bonus crit damage) × crit chance).
 */
export const frostShotMultiplier = (sheet: StatSheet) =>
  1 + Math.min(1, Math.max(0, sheet.total.critChance) / 100) * (1 + sheet.total.critDamage / 100);

const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + bonus(sheet, 'ad');
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + 1.2 * sheet.total.ap;
const rStun = (distance: number) =>
  R_STUN_MIN + (R_STUN_MAX - R_STUN_MIN) * Math.min(1, Math.max(0, distance) / R_STUN_FULL_DISTANCE);

/** Focus stacks (with the time the last one was gained) and the active flurry. */
const st = simState((sim) => ({
  focus: Math.max(0, Math.min(FOCUS_MAX, Math.round(sim.opt<number>(ID, 'focusStart')))),
  focusAt: sim.t,
  flurryUntil: -1,
  firstFlurry: false,
}));

/** Focus stacks right now: they last 4 s after the last attack, then fall off one per second. */
function focusNow(sim: SimApi) {
  const s = sim.state(st);
  const idle = sim.t - s.focusAt - FOCUS_DURATION;
  return idle <= 0 ? s.focus : Math.max(0, s.focus - Math.ceil(idle));
}

const qActive = (sim: SimApi) => sim.t <= sim.state(st).flurryUntil + 1e-9;

/** Ranger's Focus in use: in a DPS rotation, cycles of 4 attacks building Focus then a 6 s flurry; in a combo, the attacks after casting it. */
const qUsed = (ctx: AnalyticContext, w: AnalyticWindow) => ctx.rank('Q') > 0 && w.used.has('Q');
/** Share of time in the flurry (DPS), from the attack rate without it. */
const flurryTime = (ctx: AnalyticContext, w: AnalyticWindow) => {
  if (!qUsed(ctx, w)) return 0;
  if (w.fresh) return 1;
  const aps = attacksPerSecond(ctx.sheet);
  return Q_DURATION / (Q_DURATION + FOCUS_MAX / aps);
};

const effect: Effect = {
  id: ID,
  name: 'Ashe',
  kind: 'kit',
  analytic: {
    // Frost Shot: no crits, crit chance raises every attack instead; the flurry multiplies it.
    autoAttack: (ctx, w) => {
      const base = ctx.sheet.total.ad * frostShotMultiplier(ctx.sheet);
      if (!qUsed(ctx, w)) return base;
      const flurry = rankValue(Q_FLURRY, ctx.rank('Q'));
      if (w.fresh) return base * flurry * (1 + (Q_FIRST_FLURRY - 1) / Math.max(1, w.autos));
      // Attacks in a flurry: at the flurry's attack speed (the sheet has it averaged over the cycle).
      const bonusAs = rankValue(Q_AS, ctx.rank('Q'));
      const now = 100 + ctx.sheet.total.attackSpeed;
      const perCycle = Q_DURATION * attacksPerSecond(ctx.sheet) * ((now + bonusAs * (1 - flurryTime(ctx, w))) / now);
      const f = perCycle / (perCycle + FOCUS_MAX);
      return base * (1 + f * (flurry - 1) + (flurry * (Q_FIRST_FLURRY - 1)) / (perCycle + FOCUS_MAX));
    },
    stats: (ctx, w) => {
      const up = flurryTime(ctx, w);
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: rankValue(Q_AS, ctx.rank('Q')) * up, kind: 'buff', source: 'Ranger’s Focus' }] : [];
    },
    adjust: (ctx, w) => {
      // Casting Ranger's Focus resets the attack timer once per cycle.
      if (!w.fresh && qUsed(ctx, w) && w.autos > 0) {
        const extra = (0.8 * flurryTime(ctx, w)) / Q_DURATION;
        w.autos += extra;
        w.attacks += extra;
      }
      w.cc += w.attacks;
    },
  },
  options: [
    {
      id: 'focusStart',
      label: 'Focus stacks at fight start (4 = Ranger’s Focus ready)',
      type: 'number',
      default: 4,
      min: 0,
      max: 4,
      step: 1,
      affects: ['damage'],
    },
    {
      id: 'rDistance',
      label: 'Enchanted Crystal Arrow travel distance (units)',
      type: 'number',
      default: 1000,
      min: 0,
      max: 3000,
      step: 100,
      affects: ['damage'],
      help: 'Sets the arrow’s travel time and its stun: 1 s, up to 3.5 s at 1500 units.',
    },
  ],
  notes: [
    'Frost Shot’s crit-chance bonus also applies to the Ranger’s Focus flurry.',
    'The flurry is one hit per attack (its arrows land together).',
  ],
  hooks: {
    onAttack(sim, h) {
      sim.applyCC('slow', FROST_DURATION); // Frost Shot
      if (!h.basic) return;
      const s = sim.state(st);
      h.basic.canCrit = false;
      h.basic.multiplier = frostShotMultiplier(sim.sheet);
      if (qActive(sim)) {
        h.basic.multiplier *= rankValue(Q_FLURRY, sim.rank('Q')) * (s.firstFlurry ? Q_FIRST_FLURRY : 1);
        h.basic.source = 'Q · Ranger’s Focus flurry';
        s.firstFlurry = false;
      } else {
        // No Focus is gained while Ranger's Focus is active.
        s.focus = Math.min(FOCUS_MAX, focusNow(sim) + 1);
        s.focusAt = sim.t;
      }
    },
  },
};

export const ashe: ChampionKit = {
  key: 'Ashe',
  effect,
  passive: {
    name: 'Frost Shot',
    icon: kitIcon('Ashe', 'P'),
    describe(sheet) {
      return [
        `Attacks slow and deal ${fmt((frostShotMultiplier(sheet) - 1) * 100)}% bonus damage (by crit chance); crits deal no extra damage.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['R', 'W', 'Q', 'AA', 'AA', 'AA', 'AA'],
  defaultPriority: ['Q', 'R', 'W', 'AA'],
  abilities: {
    /**
     * Ranger's Focus: attacks grant Focus (4 s, max 4) while inactive. At 4 Focus: for 6 s gain
     * 20–60% bonus attack speed and attacks fire a flurry of 5 arrows dealing 110–130% AD in
     * total (the first flurry 6 arrows, +20%); on-hit applies once. Resets the attack timer.
     */
    Q: {
      slot: 'Q',
      name: 'Ranger’s Focus',
      icon: kitIcon('Ashe', 'Q'),
      maxRank: 5,
      targetsEnemy: false,
      // No cooldown in game: the buff lasts 6 s, then 4 attacks rebuild Focus (wiki "downtime").
      // ENGINE-GAP: analytical DPS credits one flurry per cast (the [Q, AA] term), not 6 s of
      // flurries and attack speed, so it undercounts Ashe there; the simulation is exact.
      noHaste: true,
      cooldown: (_rank, sheet) => Q_DURATION + FOCUS_MAX / (sheet ? attacksPerSecond(sheet) : 0.658),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0, period: () => Infinity },
      canCast: (sim) => !qActive(sim) && focusNow(sim) >= FOCUS_MAX,
      cast(sim, rank) {
        const s = sim.state(st);
        s.focus = 0;
        s.flurryUntil = sim.t + Q_DURATION;
        s.firstFlurry = true;
        sim.setBuff(
          Q_BUFF,
          [{ stat: 'attackSpeed', op: 'add', value: rankValue(Q_AS, rank), kind: 'buff', source: 'Ranger’s Focus' }],
          Q_DURATION,
        );
        sim.resetAttack();
      },
      describe(rank, sheet) {
        const m = frostShotMultiplier(sheet) * rankValue(Q_FLURRY, rank);
        return [
          `+${rankValue(Q_AS, rank)}% attack speed for 6 s; flurry ${fmt(m * sheet.total.ad)} physical per attack (first: ${fmt(m * Q_FIRST_FLURRY * sheet.total.ad)})`,
          'Needs 4 Focus (one per basic attack).',
        ];
      },
    },
    /** Volley: arrows in a cone, 60–200 (+100% bonus AD) physical damage; applies Frost Shot. */
    W: {
      slot: 'W',
      name: 'Volley',
      icon: kitIcon('Ashe', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: wDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.schedule(W_CAST + W_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Volley', 'physical', wDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', FROST_DURATION);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(wDamage(rank, sheet))}`];
      },
    },
    /** Hawkshot: scouting only. */
    E: {
      slot: 'E',
      name: 'Hawkshot',
      icon: kitIcon('Ashe', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => 5,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Reveals an area. No damage.'];
      },
    },
    /**
     * Enchanted Crystal Arrow: 200/400/600 (+120% AP) magic damage to the first champion hit,
     * stunning for 1–3.5 s by distance traveled; nearby enemies take the same damage.
     */
    R: {
      slot: 'R',
      name: 'Enchanted Crystal Arrow',
      icon: kitIcon('Ashe', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), cc: 2, immobilize: 1 },
      cast(sim, rank) {
        const distance = Math.max(0, sim.opt<number>(ID, 'rDistance'));
        sim.schedule(R_CAST + distance / R_SPEED, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Enchanted Crystal Arrow', 'magic', rDamage(rank, sim.sheet)));
          sim.applyCC('stun', rStun(distance));
          sim.applyCC('slow', FROST_DURATION);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}; stun 1–3.5 s by distance`];
      },
    },
  },
};
