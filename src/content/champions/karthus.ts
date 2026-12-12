/**
 * Karthus — numbers from CommunityDragon game data (reference/kits/Karthus.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { simState, type ChampionKit, type Effect, type SimApi, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Karthus';

const Q_BASE = [40, 59, 78, 97, 116];
const Q_AP = 0.35;
const Q_CD = 1; // game data: 2 ammo recharging every 1 s (buffering); wiki: cooldown 1
const Q_CAST = 0.25;
const Q_DELAY = 0.53; // detonates 0.528–0.759 s after the cast (wiki)

const W_CD = 15;
const W_CAST = 0.25;
const W_SHRED = 0.25;
const W_DURATION = 5;
const W_DEBUFF = 'karthus.wallOfPain';

const E_DPS = [30, 50, 70, 90, 110];
const E_AP = 0.2;
const E_TICK = 0.25;

const R_BASE = [200, 350, 500];
const R_AP = 0.7;
const R_CD = [200, 180, 160];
const R_CAST = 0.25;
const R_CHANNEL = 3;

const qDamage = (rank: number, ap: number) => rankValue(Q_BASE, rank) + Q_AP * ap;
/** Defile damage per 0.25 s tick. */
export const defileTick = (rank: number, ap: number) => (rankValue(E_DPS, rank) + E_AP * ap) * E_TICK;
const rDamage = (rank: number, ap: number) => rankValue(R_BASE, rank) + R_AP * ap;

/**
 * Defile toggle. A simulation that starts mid-combat (analytical DPS) starts with it on, as in
 * a long fight where it is kept up.
 */
const defile = simState((sim) => ({ on: sim.t > 0 }));

function defileTickFn(sim: SimApi) {
  const rank = sim.rank('E');
  if (rank <= 0 || !sim.state(defile).on || !sim.target.targetable) return;
  sim.deal(hit(ID, 'E', 'E · Defile', 'magic', defileTick(rank, sim.sheet.total.ap), ['ability', 'aoe', 'dot']));
}

/** Defile once toggled stays on: all of a rotation using it; a combo from the start. */
const defileTicks = (ctx: AnalyticContext, w: AnalyticWindow) =>
  ctx.rank('E') > 0 && w.used.has('E') ? (w.fresh ? Math.floor(w.duration / E_TICK) : w.duration / E_TICK) : 0;

const effect: Effect = {
  id: ID,
  name: 'Karthus',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'E · Defile', magic: defileTicks(ctx, w) * defileTick(Math.max(1, ctx.rank('E')), ctx.sheet.total.ap), aoe: true }],
    shred: (_ctx, type, w) => (type === 'magic' ? { pct: W_SHRED * uptime(w.castsBySlot.W ?? 0, w, W_CAST + W_DURATION) } : undefined),
    adjust: (ctx, w) => {
      w.abilityHits += defileTicks(ctx, w);
    },
  },
  options: [
    {
      id: 'qIsolated',
      label: 'Lay Waste hits only the target (double damage)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Lay Waste deals double damage when it hits a single enemy.',
    },
  ],
  notes: [
    'Defile stays on once toggled (mana is not modelled).',
    'Death Defied (casting after death) is not part of any metric.',
  ],
  hooks: {
    init(sim) {
      sim.state(defile); // create the toggle state at the simulation's start time
    },
    periodic: { interval: E_TICK, fn: defileTickFn },
    resistReduction(sim, type) {
      if (type === 'magic' && sim.target.hasDebuff(W_DEBUFF)) return { pct: W_SHRED };
      return undefined;
    },
  },
};

export const karthus: ChampionKit = {
  key: 'Karthus',
  effect,
  passive: {
    name: 'Death Defied',
    icon: kitIcon('Karthus', 'P'),
    describe() {
      return ['After dying, Karthus keeps casting abilities for 7 s.'];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'W', 'Q', 'Q', 'Q', 'R'],
  defaultPriority: ['E', 'W', 'R', 'Q', 'AA'],
  abilities: {
    // "After a delay, deals 40–116 (+35% AP) magic damage in an area; doubled to 80–232 (+70% AP)
    // when it hits a single enemy." Cast time 0.25 s.
    Q: {
      slot: 'Q',
      name: 'Lay Waste',
      icon: kitIcon('Karthus', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet.total.ap) * (ctx.opt<boolean>('qIsolated') ? 2 : 1) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_DELAY, () => {
          if (!sim.target.targetable) return;
          const isolated = sim.opt<boolean>(ID, 'qIsolated');
          const raw = qDamage(rank, sim.sheet.total.ap) * (isolated ? 2 : 1);
          // Single-target hits count as spell damage, multi-target hits as area damage (wiki).
          sim.deal(hit(ID, 'Q', 'Q · Lay Waste', 'magic', raw, isolated ? ['ability'] : ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet.total.ap);
        return [`Magic damage: ${fmt(d)} (${fmt(2 * d)} on a single target)`];
      },
    },
    // "Creates a wall for 5 s; enemies passing through lose 25% magic resistance for 5 s and are
    // slowed by 40–80%." Cast time 0.25 s.
    W: {
      slot: 'W',
      name: 'Wall of Pain',
      icon: kitIcon('Karthus', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => W_CAST,
      analytic: { damage: () => ({}), hits: 0, cc: 1 },
      cast(sim) {
        sim.schedule(W_CAST, () => {
          sim.target.setDebuff(W_DEBUFF, W_DURATION);
          sim.applyCC('slow', W_DURATION);
        });
      },
      describe() {
        return ['Enemies crossing the wall lose 25% magic resistance for 5 s.'];
      },
    },
    // "Toggle: deals 30–110 (+20% AP) magic damage per second to nearby enemies (every 0.25 s)."
    E: {
      slot: 'E',
      name: 'Defile',
      icon: kitIcon('Karthus', 'E'),
      maxRank: 5,
      // Its damage comes from the toggle's ticks (a periodic effect), not from the cast.
      targetsEnemy: false,
      cooldown: () => 0.5,
      noHaste: true,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0, period: () => Infinity },
      // Toggling doesn't count as an ability cast (no Spellblade, wiki).
      isCast: false,
      canCast: (sim) => !sim.state(defile).on,
      cast(sim) {
        sim.state(defile).on = true;
      },
      describe(rank, sheet) {
        const t = defileTick(rank, sheet.total.ap);
        return [`Magic damage per second: ${fmt(4 * t)} (${fmt(t, 1)} every 0.25 s)`];
      },
    },
    // "After channelling for 3 s, deals 200/350/500 (+70% AP) magic damage to all enemy champions."
    R: {
      slot: 'R',
      name: 'Requiem',
      icon: kitIcon('Karthus', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST + R_CHANNEL,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet.total.ap) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(R_CAST + R_CHANNEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Requiem', 'magic', rDamage(rank, sim.sheet.total.ap), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage after a 3 s channel: ${fmt(rDamage(rank, sheet.total.ap))}`];
      },
    },
  },
};
