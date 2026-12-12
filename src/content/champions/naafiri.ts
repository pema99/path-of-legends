/**
 * Naafiri — values from CommunityDragon game data (reference/kits/Naafiri.json, 16.24),
 * mechanics from the League Wiki (V26.24). Since V25.06 W is The Call of the Pack and R is
 * Hounds' Pursuit (the game data spell names are still swapped: NaafiriR is W, NaafiriW is R).
 */
import { uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Naafiri';

// Darkin Daggers
const Q_FIRST = [35, 40, 45, 50, 55];
const Q_BLEED = [35, 60, 85, 110, 135];
const Q_SECOND = [30, 42.5, 55, 67.5, 80];
const Q_CD = [9, 8.5, 8, 7.5, 7];
const Q_CAST = 0.25;
const Q_TRAVEL = 0.25; // 1700 speed
const Q_RECAST_WINDOW = 4;
const Q_RECAST_DELAY = 0.5;
const BLEED_TICKS = 10;
const BLEED_TICK = 0.5;
const BLEED = 'naafiri.bleed';

// The Call of the Pack
const W_CD = [26, 24, 22, 20, 18];
const W_CAST = 0.75;
const W_DURATION = 5;
const W_AD = 0.22;
const W_EXTRA_PACKMATES = 2;
const W_SUMMON_DELAY = 1.25;

// Eviscerate
const E_DASH = [15, 25, 35, 45, 55];
const E_FLURRY = [60, 85, 110, 135, 160];
const E_CD = [11, 10, 9, 8, 7];
const E_DASH_TIME = 0.5;

// Hounds' Pursuit
const R_BASE = [125, 200, 275];
const R_CD = [110, 95, 80];
const R_CHANNEL = 0.75;
const R_DASH = 0.25;
const R_PACKMATE = 0.1;

/** Packmate cap by level: 2, +1 at 9, 12 and 15. */
export const packmateCap = (level: number) => 2 + (level >= 9 ? 1 : 0) + (level >= 12 ? 1 : 0) + (level >= 15 ? 1 : 0);
/** Packmate attack: 10–20 by level (+4% bonus AD) physical (game data; the wiki says 10–21.18). */
export const packmateDamage = (s: StatSheet) => byLevel(10, 20, s.level) + 0.04 * bonus(s, 'ad');

const qFirst = (rank: number, s: StatSheet) => rankValue(Q_FIRST, rank) + 0.2 * bonus(s, 'ad');
const bleedTotal = (rank: number, s: StatSheet) => rankValue(Q_BLEED, rank) + 0.8 * bonus(s, 'ad');
/** Second dagger on a bleeding target: base +1% and AD ratio +2.5% per 1% missing health. */
export const qSecond = (rank: number, s: StatSheet, missing: number) =>
  rankValue(Q_SECOND, rank) * (1 + missing) + 0.4 * (1 + 2.5 * missing) * bonus(s, 'ad');
const eDash = (rank: number, s: StatSheet) => rankValue(E_DASH, rank) + 0.4 * bonus(s, 'ad');
const eFlurry = (rank: number, s: StatSheet) => rankValue(E_FLURRY, rank) + 0.8 * bonus(s, 'ad');
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + bonus(s, 'ad');

const st = simState(() => ({
  /** Packmates join once Naafiri first damages the target. */
  engaged: false,
  /** Current bleed: id (a new bleed or consumption cancels the old ticks) and ticks left. */
  bleedId: 0,
  bleedTicksLeft: 0,
  bleedTick: 0,
  /** When the first dagger was thrown (recast after 0.5 s). */
  qCastAt: -Infinity,
  /** Extra packmates from The Call of the Pack: active until. */
  extraUntil: -1,
}));

function basePackmates(sim: SimApi) {
  const v = sim.opt<string>(ID, 'packmates');
  return v === 'full' ? packmateCap(sim.level) : Math.min(packmateCap(sim.level), Number(v));
}
const packmates = (sim: SimApi) =>
  basePackmates(sim) + (sim.t <= sim.state(st).extraUntil + 1e-9 ? W_EXTRA_PACKMATES : 0);

function packLoop(sim: SimApi) {
  const attack = () => {
    const n = packmates(sim);
    if (n > 0 && sim.target.targetable)
      sim.deal(hit(ID, 'P', 'Passive · Packmates', 'physical', n * packmateDamage(sim.sheet), []));
    sim.schedule(1 / attacksPerSecond(sim.sheet), attack, 'periodic');
  };
  attack();
}

function applyBleed(sim: SimApi, rank: number) {
  const s = sim.state(st);
  const id = ++s.bleedId;
  s.bleedTicksLeft = BLEED_TICKS;
  s.bleedTick = bleedTotal(rank, sim.sheet) / BLEED_TICKS;
  sim.target.setDebuff(BLEED, BLEED_TICKS * BLEED_TICK);
  for (let i = 1; i <= BLEED_TICKS; i++)
    sim.schedule(
      i * BLEED_TICK,
      () => {
        if (s.bleedId !== id || !sim.target.targetable) return;
        s.bleedTicksLeft--;
        sim.deal(hit(ID, 'Q', 'Q · Bleed', 'physical', s.bleedTick, ['ability', 'dot']));
      },
      'dot',
    );
}

/** Time left before the second dagger can be thrown (0.5 s after the first). */
const recastWait = (sim: SimApi) => Math.max(0, sim.state(st).qCastAt + Q_RECAST_DELAY - sim.t);

/** One dagger hit: consumes an existing bleed for bonus damage, else applies a bleed. */
function dagger(sim: SimApi, rank: number, second: boolean, wait = 0) {
  sim.schedule(wait + Q_CAST + Q_TRAVEL, () => {
    if (!sim.target.targetable) return;
    const s = sim.state(st);
    if (sim.target.hasDebuff(BLEED) && s.bleedTicksLeft > 0) {
      const remaining = s.bleedTicksLeft * s.bleedTick;
      s.bleedId++;
      s.bleedTicksLeft = 0;
      sim.target.setDebuff(BLEED, 0);
      const missing = Math.min(1, Math.max(0, 1 - sim.target.hp / sim.target.maxHp));
      sim.deal(hit(ID, 'Q', 'Q · Bleed', 'physical', remaining, ['ability', 'dot']));
      sim.deal(hit(ID, 'Q', 'Q · Darkin Daggers (bleeding)', 'physical', qSecond(rank, sim.sheet, missing)));
    } else {
      sim.deal(hit(ID, 'Q', second ? 'Q · Darkin Daggers (second)' : 'Q · Darkin Daggers', 'physical', qFirst(rank, sim.sheet)));
      applyBleed(sim, rank);
    }
  });
}

const baseMates = (ctx: AnalyticContext) => {
  const v = ctx.opt<string>('packmates');
  return v === 'full' ? packmateCap(ctx.level) : Math.min(packmateCap(ctx.level), Number(v));
};
/** Packmates attacking: always out, two more for 3.75 s after The Call of the Pack. */
const matesAvg = (ctx: AnalyticContext, w: AnalyticWindow) => baseMates(ctx) + W_EXTRA_PACKMATES * uptime(w.castsBySlot.W ?? 0, w, W_DURATION - W_SUMMON_DELAY);

const effect: Effect = {
  id: ID,
  name: 'Naafiri',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      // A combo: from the first hit to the end, two more during The Call of the Pack.
      let mateSeconds = w.duration * matesAvg(ctx, w);
      if (w.castTimes) {
        const first = Math.min(...[...(w.autoTimes ?? []), ...(['Q', 'W', 'E', 'R'] as const).flatMap((k) => (w.castTimes?.[k] ?? []).map((t) => t + 0.5))]);
        const from = Number.isFinite(first) ? Math.min(first, w.duration) : w.duration;
        const extra = (w.castTimes.W ?? []).reduce((a, t) => a + Math.max(0, Math.min(w.duration, t + W_DURATION) - Math.max(from, t + W_SUMMON_DELAY)), 0);
        mateSeconds = (w.duration - from) * baseMates(ctx) + W_EXTRA_PACKMATES * extra;
      }
      return [{ source: 'Passive · Packmates', physical: mateSeconds * attacksPerSecond(ctx.sheet) * packmateDamage(ctx.sheet) }];
    },
    stats: (ctx, w) => {
      const up = ctx.rank('W') > 0 ? uptime(w.castsBySlot.W ?? 0, w, W_DURATION) : 0;
      return up > 0 ? [{ stat: 'ad', op: 'mul', value: 1 + W_AD * up, kind: 'buff', source: 'The Call of the Pack' }] : [];
    },
  },
  options: [
    {
      id: 'packmates',
      label: 'Packmates alive',
      type: 'select',
      default: 'full',
      choices: [
        { value: 'full', label: 'Full pack (2–5 by level)' },
        { value: '3', label: '3' },
        { value: '2', label: '2' },
        { value: '1', label: '1' },
        { value: '0', label: 'None' },
      ],
      affects: ['damage'],
      help: 'Packmates attack whatever Naafiri damages, at her attack speed; dead ones respawn every 30–10 s.',
    },
  ],
  notes: [
    'Packmates stay alive the whole fight and attack at Naafiri’s attack speed from her first hit.',
    'Hounds’ Pursuit is cast once (its recast needs a takedown).',
  ],
  hooks: {
    onDamage(sim) {
      const s = sim.state(st);
      if (s.engaged) return;
      s.engaged = true;
      // Packmates leap to Naafiri's target and attack from then on.
      sim.schedule(0, () => packLoop(sim), 'periodic');
    },
  },
};

export const naafiri: ChampionKit = {
  key: 'Naafiri',
  effect,
  passive: {
    name: 'We Are More',
    icon: kitIcon('Naafiri', 'P'),
    describe(sheet, level) {
      return [`${packmateCap(level)} Packmates, each attacking for ${fmt(packmateDamage(sheet), 1)} physical at Naafiri's attack speed`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['Q', 'R', 'W', 'AA', 'E', 'Q', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'E', 'AA'],
  abilities: {
    // Darkin Daggers: "Naafiri hurls a dagger dealing 35–55 (+20% bonus AD) physical damage and a
    // bleed of 35–135 (+80% bonus AD) over 5 s. Recastable after 0.5 s within 4 s. A dagger hitting
    // a bleeding enemy instead deals the remaining bleed plus 30–80 (+40% bonus AD) bonus physical
    // damage, base increased by 1% and ratio by 2.5% per 1% missing health." Post-effect cooldown.
    Q: {
      slot: 'Q',
      name: 'Darkin Daggers',
      icon: kitIcon('Naafiri', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        // The first dagger and its bleed, then the second consuming the bleed for missing-health damage.
        damage: (rank, ctx) => [
          { source: 'Q · Darkin Daggers', physical: qFirst(rank, ctx.sheet) },
          { source: 'Q · Bleed', physical: bleedTotal(rank, ctx.sheet) },
          { source: 'Q · Darkin Daggers (bleeding)', physical: qSecond(rank, ctx.sheet, Math.max(0, 1 - ctx.targetHp)) },
        ],
        hits: 2 + BLEED_TICKS / 2,
        lockout: () => Q_RECAST_DELAY + Q_CAST,
      },
      cast(sim, rank) {
        sim.state(st).qCastAt = sim.t;
        dagger(sim, rank, false);
      },
      recast: {
        window: Q_RECAST_WINDOW,
        cooldownOnRecast: true,
        // Pressed early, the second dagger waits until 0.5 s after the first.
        lockout: (_rank, _sheet, sim) => (sim ? recastWait(sim) : 0) + Q_CAST,
        cast(sim, rank) {
          dagger(sim, rank, true, recastWait(sim));
        },
      },
      describe(rank, sheet) {
        return [
          `Dagger: ${fmt(qFirst(rank, sheet))} physical + ${fmt(bleedTotal(rank, sheet))} bleed over 5 s`,
          `On a bleeding target: remaining bleed + ${fmt(qSecond(rank, sheet, 0))}–${fmt(qSecond(rank, sheet, 1))} (by missing health)`,
        ];
      },
    },
    // The Call of the Pack: "After 0.75 s, Naafiri is untargetable for 1 s and gains 22% AD for 5 s;
    // 2 extra Packmates join after 1.25 s for the rest of the hunt."
    W: {
      slot: 'W',
      name: 'The Call of the Pack',
      icon: kitIcon('Naafiri', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim) {
        sim.setBuff('naafiri.hunt', [{ stat: 'ad', op: 'mul', value: 1 + W_AD, kind: 'buff', source: 'The Call of the Pack' }], W_DURATION);
        sim.schedule(W_SUMMON_DELAY, () => {
          sim.state(st).extraUntil = sim.t + W_DURATION - W_SUMMON_DELAY;
        });
      },
      describe(_rank, sheet) {
        return [`+${fmt(W_AD * sheet.total.ad)} AD (22%) for 5 s; +2 Packmates`];
      },
    },
    // Eviscerate: "Naafiri dashes, dealing 15–55 (+40% bonus AD) physical damage, then 60–160
    // (+80% bonus AD) physical damage around her on arrival."
    E: {
      slot: 'E',
      name: 'Eviscerate',
      icon: kitIcon('Naafiri', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DASH_TIME,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'E · Eviscerate dash', physical: eDash(rank, ctx.sheet), aoe: true },
          { source: 'E · Eviscerate', physical: eFlurry(rank, ctx.sheet), aoe: true },
        ],
        hits: 2,
        dash: 1,
      },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(E_DASH_TIME / 2, () => {
          if (sim.target.targetable) sim.deal(hit(ID, 'E', 'E · Eviscerate dash', 'physical', eDash(rank, sim.sheet), ['ability', 'aoe']));
        });
        sim.schedule(E_DASH_TIME, () => {
          if (sim.target.targetable) sim.deal(hit(ID, 'E', 'E · Eviscerate', 'physical', eFlurry(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDash(rank, sheet))} (dash) + ${fmt(eFlurry(rank, sheet))} (flurry)`];
      },
    },
    // Hounds' Pursuit: "Naafiri and her Packmates channel 0.75 s, then dash to the target: 125/200/275
    // (+100% bonus AD) physical damage; each Packmate deals 10% of that."
    R: {
      slot: 'R',
      name: 'Hounds’ Pursuit',
      icon: kitIcon('Naafiri', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CHANNEL + R_DASH,
      analytic: {
        damage: (rank, ctx, w) => [
          { source: 'R · Hounds’ Pursuit', physical: rDamage(rank, ctx.sheet) },
          { source: 'R · Packmates', physical: matesAvg(ctx, w) * R_PACKMATE * rDamage(rank, ctx.sheet) },
        ],
        cc: 1,
        dash: 1,
      },
      cast(sim, rank) {
        sim.schedule(R_CHANNEL, () => sim.dash());
        sim.schedule(R_CHANNEL + R_DASH, () => {
          if (!sim.target.targetable) return;
          const d = rDamage(rank, sim.sheet);
          sim.deal(hit(ID, 'R', 'R · Hounds’ Pursuit', 'physical', d));
          const n = packmates(sim);
          if (n > 0) sim.deal(hit(ID, 'R', 'R · Packmates', 'physical', n * R_PACKMATE * d, []));
          sim.applyCC('slow', 0.25);
        });
      },
      describe(rank, sheet) {
        const d = rDamage(rank, sheet);
        return [`Physical damage: ${fmt(d)}; each Packmate ${fmt(R_PACKMATE * d)}`];
      },
    },
  },
};
