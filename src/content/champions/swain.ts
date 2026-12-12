/**
 * Swain — values from CommunityDragon swain.bin.json (reference/kits/Swain.json, 16.24),
 * mechanics from the League Wiki.
 */
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Swain';

const FRAGMENT_HEALTH = 15;
const Q_BASE = [60, 90, 120, 150, 180];
const Q_AP = 0.45;
const Q_EXTRA = 0.25; // each additional bolt on the same target: 25% of the first bolt
const Q_CD = [7, 6, 5, 4, 3];
const Q_CAST = 0.25;
const Q_BOLT_SPACING = 0.264 / 4; // five bolts over 0.264 s
const W_BASE = [70, 115, 160, 205, 250];
const W_AP = 0.6;
const W_CD = [20, 19, 18, 17, 16]; // Data Dragon (game data lists 22–18)
const W_CAST = 0.25;
const W_DELAY = 1.5;
const E_BASE = [90, 130, 170, 210, 250];
const E_AP = 0.7;
const E_CD = [12, 11.5, 11, 10.5, 10];
const E_CAST = 0.25;
const E_TRAVEL = 0.75; // out to 850 units and back to the target
const E_ROOT = 1.5;
const R_CD = 120;
const R_CAST = 0.5;
const R_TICK = 0.5;
const R_DRAIN = [7.5, 12.5, 17.5]; // per 0.5 s (game data: 15/25/35 + 4% AP per second)
const R_DRAIN_AP = 0.02;
const FLARE_BASE = [150, 250, 350];
const FLARE_AP = 0.4;
const FLARE_UNLOCK = 2; // Demonflare can be cast 2 s after Demonic Ascension
const FLARE_CD = 8; // static
const FLARE_CAST = 0.25;

/** Death's Hand: first bolt, and the bonus of each further bolt on the same target. */
const qFirst = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * s.total.ap;
export const qTotal = (rank: number, s: StatSheet, bolts: number) => qFirst(rank, s) * (1 + Q_EXTRA * (bolts - 1));
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + W_AP * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_AP * s.total.ap;
const drainTick = (rank: number, s: StatSheet) => rankValue(R_DRAIN, rank) + R_DRAIN_AP * s.total.ap;
const flareDamage = (rank: number, s: StatSheet) => rankValue(FLARE_BASE, rank) + FLARE_AP * s.total.ap;

/** Demonic Ascension: when it started and ends, and when Demonflare was last cast. */
const rState = simState(() => ({ start: -Infinity, end: -Infinity, lastFlare: -Infinity }));

function demonflare(sim: SimApi, rank: number) {
  sim.deal(hit(ID, 'R', 'R · Demonflare', 'magic', flareDamage(rank, sim.sheet), ['ability', 'aoe']));
  sim.applyCC('slow', 1.5);
}

const boltsOf = (ctx: AnalyticContext) => Math.max(1, Math.min(5, Math.round(ctx.opt<number>('qBolts'))));
const rDurationOf = (ctx: AnalyticContext) => Math.max(FLARE_UNLOCK, ctx.opt<number>('rDuration'));
/** Demonflares per Demonic Ascension: the recast (2 s in at the earliest), and the one at its end 8 s after it. */
function flares(ctx: AnalyticContext, w: AnalyticWindow) {
  const d = rDurationOf(ctx);
  const rs = w.castTimes?.R;
  const manual = rs && rs.length >= 2 ? Math.max(rs[1] - rs[0], FLARE_UNLOCK) : FLARE_UNLOCK;
  const recast = !rs || rs.length >= 2 ? 1 : 0;
  return recast + (!recast || d - manual >= FLARE_CD - 1e-9 ? 1 : 0);
}

const effect: Effect = {
  id: ID,
  name: 'Swain',
  kind: 'kit',
  options: [
    {
      id: 'fragments',
      label: 'Soul Fragments collected (+15 health each)',
      type: 'number',
      default: 20,
      min: 0,
      max: 300,
      step: 1,
      affects: ['ehp'],
    },
    {
      id: 'qBolts',
      label: "Death's Hand bolts hitting the target",
      type: 'number',
      default: 3,
      min: 1,
      max: 5,
      step: 1,
      affects: ['damage'],
      help: 'Five bolts in a cone: all five hit at point blank, fewer at range.',
    },
    {
      id: 'rDuration',
      label: 'Demonic Ascension duration (s)',
      type: 'number',
      default: 10,
      min: 5,
      max: 30,
      step: 1,
      affects: ['damage'],
      help: 'Lasts as long as Swain keeps draining champions; ends about 5 s after he stops.',
    },
  ],
  notes: [
    'Fragments ripped out during the fight (W, E recast) are not added.',
    'One manual Demonflare per Demonic Ascension, plus the automatic one when it ends.',
  ],
  modifiers: (ctx) => [
    { stat: 'health', op: 'add', value: FRAGMENT_HEALTH * Math.max(0, ctx.opt<number>('fragments')), kind: 'kit', source: 'Ravenous Flock' },
  ],
};

export const swain: ChampionKit = {
  key: 'Swain',
  effect,
  passive: {
    name: 'Ravenous Flock',
    icon: kitIcon('Swain', 'P'),
    describe(sheet) {
      const hp = sheet.flatByKind.kit?.health ?? 0;
      return [`${fmt(hp / FRAGMENT_HEALTH)} Soul Fragments: +${fmt(hp)} health`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'W', 'R', 'Q', 'AA', 'R', 'Q'],
  defaultPriority: ['R', 'E', 'Q', 'W', 'AA'],
  abilities: {
    // Death's Hand: "fires five bolts in a cone, each dealing 60–180 (+45% AP) magic damage;
    // each additional bolt on the same enemy deals 25% of that (max 200% total)."
    Q: {
      slot: 'Q',
      name: "Death's Hand",
      icon: kitIcon('Swain', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: qTotal(rank, ctx.sheet, boltsOf(ctx)) }),
        aoe: true,
        hits: (_rank, ctx) => boltsOf(ctx),
      },
      cast(sim, rank) {
        const bolts = Math.max(1, Math.min(5, Math.round(sim.opt<number>(ID, 'qBolts'))));
        for (let i = 0; i < bolts; i++)
          sim.schedule(Q_CAST + i * Q_BOLT_SPACING, () => {
            if (!sim.target.targetable) return;
            const first = qFirst(rank, sim.sheet);
            sim.deal(hit(ID, 'Q', "Q · Death's Hand", 'magic', i === 0 ? first : Q_EXTRA * first, ['ability', 'aoe']));
          });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(qFirst(rank, sheet))} first bolt, +${fmt(Q_EXTRA * qFirst(rank, sheet))} per further bolt`,
          `All five bolts: ${fmt(qTotal(rank, sheet, 5))}`,
        ];
      },
    },
    // Vision of Empire: "after 1.5 s the eye explodes, dealing 70–250 (+60% AP) magic damage and
    // slowing by 50% for 1.5 s; champions hit are revealed and lose a Soul Fragment."
    W: {
      slot: 'W',
      name: 'Vision of Empire',
      icon: kitIcon('Swain', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.schedule(W_CAST + W_DELAY, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Vision of Empire', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 1.5);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))} after ${W_DELAY} s, 50% slow`];
      },
    },
    // Nevermove: "the wave returns to Swain and detonates on the first enemy hit, dealing 90–250
    // (+70% AP) magic damage and rooting for 1.5 s. Recast: pull rooted champions." The pull deals
    // no damage and isn't modelled.
    E: {
      slot: 'E',
      name: 'Nevermove',
      icon: kitIcon('Swain', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST + E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Nevermove', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('root', E_ROOT);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))} on the return, 1.5 s root`];
      },
    },
    // Demonic Ascension: "drains nearby enemies every 0.5 s for 7.5–17.5 (+2% AP) magic damage.
    // Demonflare (recast, available after 2 s, 8 s static cooldown): 150–350 (+40% AP) magic
    // damage; cast automatically when Demonic Ascension ends."
    R: {
      slot: 'R',
      name: 'Demonic Ascension',
      icon: kitIcon('Swain', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: () => R_CD,
      lockout: () => R_CAST,
      analytic: {
        // A use: the drain for its duration and its Demonflares.
        damage: (rank, ctx, w) => {
          const ticks = Math.floor(rDurationOf(ctx) / R_TICK);
          return [
            { source: 'R · Drain', magic: ticks * drainTick(rank, ctx.sheet), aoe: true },
            { source: 'R · Demonflare', magic: flares(ctx, w) * flareDamage(rank, ctx.sheet), aoe: true },
          ];
        },
        hits: (_rank, ctx) => Math.floor(rDurationOf(ctx) / R_TICK) + 2,
        cc: 2,
        restore: (rank, ctx) => [
          { type: 'heal', amount: Math.floor(rDurationOf(ctx) / R_TICK) * ([15, 30, 45][rank - 1] + 0.05 * ctx.sheet.total.ap + 0.015 * bonus(ctx.sheet, 'health')) * R_TICK },
        ],
      },
      cast(sim, rank) {
        const st = sim.state(rState);
        const duration = Math.max(FLARE_UNLOCK, sim.opt<number>(ID, 'rDuration'));
        st.start = sim.t;
        st.end = sim.t + duration;
        st.lastFlare = -Infinity;
        const ticks = Math.floor(duration / R_TICK);
        for (let i = 1; i <= ticks; i++)
          sim.schedule(
            i * R_TICK,
            () => {
              if (!sim.target.targetable) return;
              sim.deal(hit(ID, 'R', 'R · Drain', 'magic', drainTick(rank, sim.sheet), ['ability', 'aoe', 'dot']));
              heal(sim, 'Swain', 'R', 'R · Drain', ([15, 30, 45][rank - 1] + 0.05 * sim.sheet.total.ap + 0.015 * bonus(sim.sheet, 'health')) * R_TICK);
            },
            'dot',
          );
        const start = st.start;
        // Automatic Demonflare when the form ends, if it is off cooldown.
        sim.schedule(
          duration,
          () => {
            const s = sim.state(rState);
            if (s.start !== start || sim.t - s.lastFlare < FLARE_CD - 1e-9) return;
            if (sim.target.targetable) demonflare(sim, rank);
          },
          'dot',
        );
      },
      recast: {
        window: 30,
        canRecast: (sim) => sim.t < sim.state(rState).end,
        lockout: (_rank, _sheet, sim) => (sim && sim.t < sim.state(rState).start + FLARE_UNLOCK ? 0 : FLARE_CAST),
        cast(sim, rank) {
          const st = sim.state(rState);
          // Pressed before Demonflare unlocks: it goes off as soon as it can.
          const castAt = Math.max(sim.t, st.start + FLARE_UNLOCK);
          st.lastFlare = castAt;
          sim.schedule(castAt - sim.t + FLARE_CAST, () => {
            if (sim.target.targetable) demonflare(sim, rank);
          });
        },
      },
      describe(rank, sheet) {
        return [
          `Drain: ${fmt(drainTick(rank, sheet), 1)} magic damage every 0.5 s (${fmt(2 * drainTick(rank, sheet))}/s)`,
          `Demonflare: ${fmt(flareDamage(rank, sheet))} magic damage (8 s static cooldown)`,
        ];
      },
    },
  },
};
