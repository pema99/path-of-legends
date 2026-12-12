/**
 * Illaoi — numbers from CommunityDragon game data (reference/kits/Illaoi.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon, missingHealth } from './shared';

const ID = 'kit:Illaoi';

/** Each slam in the last 0.66 s reduces the next one's damage by 50%, at most 75%. */
const SLAM_WINDOW = 0.66;
const SLAM_REDUCTION = 0.5;
const SLAM_REDUCTION_MAX = 0.75;
const TENTACLE_WINDUP = 0.5;

const Q_AMP = [0.1, 0.15, 0.2, 0.25, 0.3];
const Q_CD = [10, 9, 8, 7, 6];
const Q_CAST = 0.75;

const W_MIN = [20, 30, 40, 50, 60];
const W_PCT = [3, 3.5, 4, 4.5, 5];
const W_CD = 4;
const W_CD_DURING_R = 2;

const E_CD = [16, 15, 14, 13, 12];
const E_CAST = 0.25;
const E_TRAVEL = 0.4; // ~750 units at 1900
const E_PULL = 0.75;

const R_BASE = [150, 250, 350];
const R_CD = [120, 95, 70];
const R_CAST = 0.5;
const R_DURATION = 8;

/** Tentacle slam: 9–180 (by level) + 110% AD + 40% AP, +10–30% from Tentacle Smash's rank. */
export const tentacleDamage = (sheet: StatSheet, qRank: number) =>
  (byLevel(9, 180, sheet.level) + 1.1 * sheet.total.ad + 0.4 * sheet.total.ap) * (1 + (qRank > 0 ? rankValue(Q_AMP, qRank) : 0));

/** Harsh Lesson: 3–5% (+3.5% per 100 AD) of the target's max health, at least 20–60. */
export const harshLesson = (rank: number, sheet: StatSheet, maxHp: number) =>
  Math.max(rankValue(W_MIN, rank), ((rankValue(W_PCT, rank) + 0.035 * sheet.total.ad) / 100) * maxHp);

const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + 0.5 * bonus(s, 'ad');

/** Vessel Tentacles slam every 4 / 3.5 / 3 s at levels 1 / 7 / 13 (game data; the wiki says 4.5 / 4 / 3.5). */
const vesselInterval = (level: number) => 4 - (level >= 7 ? 0.5 : 0) - (level >= 13 ? 0.5 : 0);

const st = simState(() => ({ slams: [] as number[], wPending: false, wCastAt: -1, rUntil: -1 }));

/** One Tentacle slam on the target, with the repeated-slam reduction. */
function slam(sim: SimApi, slot: string, source: string, raw: number, tags: ('ability' | 'aoe')[] = ['ability']) {
  if (!sim.target.targetable) return;
  const s = sim.state(st);
  s.slams = s.slams.filter((t) => t > sim.t - SLAM_WINDOW - 1e-9);
  const mult = 1 - Math.min(SLAM_REDUCTION_MAX, SLAM_REDUCTION * s.slams.length);
  s.slams.push(sim.t);
  sim.deal(hit(ID, slot, source, 'physical', raw * mult, tags));
  heal(sim, 'Illaoi', 'P', 'P · Prophet of an Elder God', 0.05 * missingHealth(sim));
}

/** Tentacles near Illaoi: the option, plus the one Leap of Faith spawns on the champion it hits. */
const tentacles = (sim: SimApi) =>
  Math.max(0, Math.round(sim.opt<number>(ID, 'tentacles'))) + (sim.state(st).rUntil > sim.t ? 1 : 0);

/** The empowered attack (or the fallback) landed: Tentacles nearby slam the target. */
function commandTentacles(sim: SimApi) {
  const n = tentacles(sim);
  sim.schedule(TENTACLE_WINDUP, () => {
    for (let i = 0; i < n; i++) slam(sim, 'W', 'W · Tentacle', tentacleDamage(sim.sheet, sim.rank('Q')));
  });
}

/** Slams within 0.66 s of each other deal less: 100%, 50%, then 25% each. */
const slamSum = (n: number) => (n <= 0 ? 0 : n === 1 ? 1 : 1.5 + 0.25 * (n - 2));
const tentaclesOf = (ctx: AnalyticContext) => Math.max(0, Math.round(ctx.opt<number>('tentacles')));
const eSlamsOf = (ctx: AnalyticContext) => Math.max(0, Math.round(ctx.opt<number>('eSlams')));
const rUp = (ctx: AnalyticContext, w: AnalyticWindow) => (ctx.rank('R') > 0 ? uptime(w.castsBySlot.R ?? 0, w, R_DURATION) : 0);
/** Tentacle slams over the window (each heals 5% of missing health). */
/**
 * A slam's share after the overlap reduction (50% if another slammed in the last 0.66 s). A
 * combo: Tentacle Smash after a Harsh Lesson's slams; a rotation: by the slam rate.
 */
function overlap(ctx: AnalyticContext, w: AnalyticWindow, slot: 'Q' | 'E') {
  if (w.fresh && slot === 'Q' && w.castTimes?.Q?.length) {
    const land = w.castTimes.Q[0] + Q_CAST;
    const lesson = 1 / attacksPerSecond(ctx.sheet) + TENTACLE_WINDUP;
    return (w.castTimes.W ?? []).some((t) => land - (t + lesson) >= 0 && land - (t + lesson) <= SLAM_WINDOW) ? 1 - SLAM_REDUCTION : 1;
  }
  if (w.fresh) return 1;
  const rate = slams(ctx, w) / w.duration;
  return 1 - SLAM_REDUCTION * (1 - Math.exp(-rate * SLAM_WINDOW));
}
const slams = (ctx: AnalyticContext, w: AnalyticWindow) =>
  (w.castsBySlot.Q ?? 0) + (w.castsBySlot.W ?? 0) * (tentaclesOf(ctx) + rUp(ctx, w)) + (w.castsBySlot.E ?? 0) * eSlamsOf(ctx);

const effect: Effect = {
  id: ID,
  name: 'Illaoi',
  kind: 'kit',
  analytic: {
    restore: (ctx, w) => [
      { type: 'heal', source: 'P · Prophet of an Elder God', amount: slams(ctx, w) * 0.05 * Math.max(0, 1 - ctx.setting<number>('selfHealthPct') / 100) * ctx.sheet.total.health },
    ],
  },
  options: [
    {
      id: 'tentacles',
      label: 'Tentacles in range of the target',
      type: 'number',
      default: 1,
      min: 0,
      max: 6,
      step: 1,
      affects: ['damage'],
      help: 'Each slams the target with Harsh Lesson. Leap of Faith adds one for 8 s.',
    },
    {
      id: 'eSlams',
      label: 'Tentacle slams on the Test of Spirit target',
      type: 'number',
      default: 1,
      min: 0,
      max: 4,
      step: 1,
      affects: ['damage'],
      help: 'Tentacles slam Spirits and Vessels on their own (a Vessel spawns one every 4–3 s).',
    },
  ],
  notes: [
    'Test of Spirit’s Spirit and echo aren’t modelled: it adds Tentacle slams on the target as on a Vessel.',
    'Tentacles slam 0.5 s after being commanded.',
  ],
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(st);
      if (!s.wPending || !h.basic) return;
      s.wPending = false;
      sim.restartCooldown('W'); // cooldown starts after the empowered attack (post-effect)
      h.basic.spell = true; // the attack is also spell damage (wiki)
      h.addOnHit(hit(ID, 'W', 'W · Harsh Lesson', 'physical', harshLesson(sim.rank('W'), sim.sheet, sim.target.maxHp)));
      commandTentacles(sim);
    },
  },
};

export const illaoi: ChampionKit = {
  key: 'Illaoi',
  effect,
  passive: {
    name: 'Prophet of an Elder God',
    icon: kitIcon('Illaoi', 'P'),
    describe(sheet, level) {
      return [
        `Tentacle slam: ${fmt(tentacleDamage(sheet, 0))} physical (before Tentacle Smash's bonus)`,
        `Spawns a Tentacle every ${fmt(byLevel(18, 7, level), 1)} s; repeated slams within 0.66 s deal 50% less (max 75%).`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'W', 'AA', 'R', 'W', 'AA', 'Q', 'AA', 'W', 'AA'],
  defaultPriority: ['R', 'W', 'E', 'Q', 'AA'],
  abilities: {
    // "Passive: Tentacles deal 10–30% increased damage. Active: after 0.75 s, Illaoi slams a
    // Tentacle forward, dealing the Tentacle's damage (counts as a slam)."
    Q: {
      slot: 'Q',
      name: 'Tentacle Smash',
      icon: kitIcon('Illaoi', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx, w) => ({ physical: tentacleDamage(ctx.sheet, rank) * overlap(ctx, w, 'Q') }), aoe: true },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => slam(sim, 'Q', 'Q · Tentacle Smash', tentacleDamage(sim.sheet, rank), ['ability', 'aoe']));
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(tentacleDamage(sheet, rank))}`, `Tentacles deal ${fmt(rankValue(Q_AMP, rank) * 100)}% more damage.`];
      },
    },
    // "Illaoi's next attack within 6 s leaps to the target, deals 3–5% (+3.5% per 100 AD) of its
    // max health as additional physical damage (at least 20–60) and commands nearby Tentacles to
    // slam it. Resets the attack timer." Cooldown halved during Leap of Faith.
    W: {
      slot: 'W',
      name: 'Harsh Lesson',
      icon: kitIcon('Illaoi', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (_rank, _sheet, sim) => (sim && sim.state(st).rUntil > sim.t ? W_CD_DURING_R : W_CD),
      lockout: () => 0,
      analytic: {
        // The empowered attack, and the tentacles it commands slamming together.
        damage: (rank, ctx, w) => [
          { source: 'W · Harsh Lesson', physical: harshLesson(rank, ctx.sheet, ctx.target.maxHealth) },
          { source: 'W · Tentacle', physical: slamSum(tentaclesOf(ctx) + rUp(ctx, w)) * tentacleDamage(ctx.sheet, ctx.rank('Q')) },
        ],
        resets: 1,
        cycleExtra: (_rank, ctx) => 0.25 / attacksPerSecond(ctx.sheet),
        // Its cooldown halves during Leap of Faith.
        period: (_rank, ctx, cd) => {
          const r = ctx.rank('R');
          const up = r > 0 ? Math.min(1, (R_DURATION * (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.ultimateHaste)) / (100 * rankValue(R_CD, r))) : 0;
          return cd / (1 + up);
        },
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const castAt = sim.t;
        s.wPending = true;
        s.wCastAt = castAt;
        sim.resetAttack();
        // Without a following attack (combo without AA, analytical mode), count it anyway.
        sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
          if (!s.wPending || s.wCastAt !== castAt) return;
          s.wPending = false;
          sim.restartCooldown('W');
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Harsh Lesson', 'physical', harshLesson(rank, sim.sheet, sim.target.maxHp)));
          commandTentacles(sim);
        });
      },
      describe(rank, sheet, target) {
        return [
          `Next attack: +${fmt(harshLesson(rank, sheet, target.maxHealth))} physical (${fmt(rankValue(W_PCT, rank) + 0.035 * sheet.total.ad, 2)}% max health)`,
          'Nearby Tentacles slam the target.',
        ];
      },
    },
    // "Illaoi pulls out the target's Spirit for 7 s; damage to it is echoed to the champion. When
    // the Spirit dies or the link breaks, the target becomes a Vessel: Tentacles spawn near it and
    // slam it every 4–3 s. Tentacles attack Spirits and Vessels on their own."
    E: {
      slot: 'E',
      name: 'Test of Spirit',
      icon: kitIcon('Illaoi', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: {
        damage: (_rank, ctx, w) => ({ physical: eSlamsOf(ctx) * tentacleDamage(ctx.sheet, ctx.rank('Q')) * overlap(ctx, w, 'E') }),
        hits: (_rank, ctx) => eSlamsOf(ctx),
      },
      cast(sim) {
        const n = Math.max(0, Math.round(sim.opt<number>(ID, 'eSlams')));
        const first = E_CAST + E_TRAVEL + E_PULL + TENTACLE_WINDUP;
        const every = vesselInterval(sim.level);
        for (let i = 0; i < n; i++)
          sim.schedule(first + i * every, () => slam(sim, 'E', 'E · Tentacle', tentacleDamage(sim.sheet, sim.rank('Q'))), i ? 'dot' : 'hit');
      },
      describe(_rank, sheet) {
        return [`Tentacles slam the Spirit or Vessel: ${fmt(tentacleDamage(sheet, 0))}+ physical each`];
      },
    },
    // "Illaoi slams down, dealing 150/250/350 (+50% bonus AD) physical damage to nearby enemies.
    // A Tentacle spawns per champion hit for 8 s; Harsh Lesson's cooldown is halved meanwhile."
    R: {
      slot: 'R',
      name: 'Leap of Faith',
      icon: kitIcon('Illaoi', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          sim.state(st).rUntil = sim.t + R_DURATION;
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Leap of Faith', 'physical', rDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(rDamage(rank, sheet))}; +1 Tentacle for 8 s, Harsh Lesson cooldown 2 s`];
      },
    },
  },
};
