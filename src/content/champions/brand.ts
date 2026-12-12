/**
 * Brand — numbers from CommunityDragon game data (reference/kits/Brand.json, 16.24),
 * mechanics from the League Wiki.
 */
import { stacksOf, uptime } from '../../engine/analytic';
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Brand';

const BLAZE = 'brand.blaze'; // Ablaze stacks on the target
const BLAZE_MAX = 3;
const BLAZE_DURATION = 4;
const BLAZE_PCT = 0.02; // per stack, over 4 s
const BLAZE_TICK = 0.25;
const DETONATE_DELAY = 2;
const DETONATED = 'brand.detonated'; // only one stack for 4 s after a detonation
const DETONATED_DURATION = 4;

const Q_BASE = [70, 100, 130, 160, 190];
const Q_CD = [8, 7.5, 7, 6.5, 6];
const Q_STUN = 1.75;
const Q_TRAVEL = 0.35; // ~550 units at 1600 speed
const W_BASE = [75, 120, 165, 210, 255];
const W_CD = [10, 9.5, 9, 8.5, 8];
const W_DELAY = 0.627; // after the 0.25 s cast (wiki)
const W_ABLAZE = 1.25;
const E_BASE = [55, 80, 105, 130, 155];
const E_CD = [13, 12, 11, 10, 9];
const R_BASE = [100, 175, 250];
const R_CD = [100, 90, 80];
const R_FIRST = 0.4; // cast + travel to the first target
const R_BOUNCE_BACK = 0.6; // target → Brand → target, with the 0.15 s bounce delays
const CAST = 0.25;

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.65 * s.total.ap;
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + 0.7 * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + 0.6 * s.total.ap;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + 0.3 * s.total.ap;
/** Detonation: 6–12% (by level) + 2% per 100 AP of max health (game data ExplosionDamage). */
export const detonationPct = (s: StatSheet) => (byLevel(6, 12, s.level) + 0.02 * s.total.ap) / 100;

/** The Blaze burn ticker (one chain for all stacks; each stack deals its own share). */
const burn = simState(() => ({ ticking: false, detonationPending: false }));

function burnTick(sim: SimApi) {
  const st = sim.state(burn);
  const stacks = sim.target.getStacks(BLAZE);
  if (stacks <= 0) {
    st.ticking = false;
    return;
  }
  if (sim.target.targetable) {
    const raw = stacks * BLAZE_PCT * (BLAZE_TICK / BLAZE_DURATION) * sim.target.maxHp;
    sim.deal(hit(ID, 'P', 'P · Blaze', 'magic', raw, ['ability', 'dot']));
  }
  sim.schedule(BLAZE_TICK, () => burnTick(sim), 'dot');
}

/** An ability hit the target: add a Blaze stack (refreshing all), start the burn, maybe detonate. */
function ablaze(sim: SimApi) {
  const st = sim.state(burn);
  const max = sim.target.hasDebuff(DETONATED) ? 1 : BLAZE_MAX;
  const before = sim.target.getStacks(BLAZE);
  const n = sim.target.addStacks(BLAZE, before >= max ? 0 : 1, BLAZE_MAX, BLAZE_DURATION);
  if (!st.ticking) {
    st.ticking = true;
    sim.schedule(BLAZE_TICK, () => burnTick(sim), 'dot');
  }
  if (n >= BLAZE_MAX && !st.detonationPending) {
    st.detonationPending = true;
    sim.schedule(DETONATE_DELAY, () => {
      st.detonationPending = false;
      sim.target.clearStacks(BLAZE);
      if (!sim.target.targetable) return;
      sim.deal(hit(ID, 'P', 'P · Blaze detonation', 'magic', detonationPct(sim.sheet) * sim.target.maxHp, ['ability', 'aoe']));
      sim.target.setDebuff(DETONATED, DETONATED_DURATION);
      // The blast sets the enemies it hits ablaze (the target included).
      ablaze(sim);
    });
  }
}

const isAblaze = (sim: SimApi) => sim.target.getStacks(BLAZE) > 0;

/**
 * Blaze in closed form. A rotation: 3 stacks detonate 2 s later; for 4 s after, one stack at most;
 * then two more hits rebuild it. A combo: up to one detonation, stacks burning to the end plus 4 s.
 */
function blaze(w: AnalyticWindow) {
  const hits = w.abilityHits;
  if (!(hits > 0)) return { stackSeconds: 0, detonations: 0, ablaze: 0 };
  if (w.fresh) {
    const stacks = Math.min(BLAZE_MAX, hits);
    const detonations = hits >= BLAZE_MAX ? 1 + Math.floor(Math.max(0, w.duration - DETONATE_DELAY - DETONATED_DURATION) / 8) : 0;
    return { stackSeconds: stacks * (w.duration + BLAZE_DURATION) * 0.6, detonations, ablaze: (hits - 1) / hits };
  }
  const rate = hits / w.duration;
  if (rate * BLAZE_DURATION < 1) {
    const avg = stacksOf(hits, w, BLAZE_DURATION, BLAZE_MAX);
    return { stackSeconds: avg * w.duration, detonations: 0, ablaze: uptime(hits, w, BLAZE_DURATION) };
  }
  const cycle = DETONATE_DELAY + DETONATED_DURATION + 2 / rate;
  const avg = (BLAZE_MAX * DETONATE_DELAY + 1 * DETONATED_DURATION + 1.5 * (2 / rate)) / cycle;
  return { stackSeconds: avg * w.duration, detonations: w.duration / cycle, ablaze: 1 };
}

const effect: Effect = {
  id: ID,
  name: 'Brand',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const b = blaze(w);
      return [
        { source: 'P · Blaze', magic: b.stackSeconds * (BLAZE_PCT / BLAZE_DURATION) * ctx.target.maxHealth },
        { source: 'P · Blaze detonation', magic: b.detonations * detonationPct(ctx.sheet) * ctx.target.maxHealth, aoe: true },
      ];
    },
  },
  options: [
    {
      id: 'rHits',
      label: 'Pyroclasm hits on the target',
      type: 'number',
      default: 3,
      min: 1,
      max: 3,
      step: 1,
      affects: ['damage'],
      help: 'Alone, the fireball bounces target → Brand → target: 3 hits. With other enemies nearby, fewer.',
    },
  ],
  notes: [
    'Sear, Conflagration and Pyroclasm travel times are fixed (about 550 units away).',
    'Blaze stacks expire together, 4 s after the latest one (in game each stack keeps its own tick timing).',
  ],
  hooks: {},
};

export const brand: ChampionKit = {
  key: 'Brand',
  effect,
  passive: {
    name: 'Blaze',
    icon: kitIcon('Brand', 'P'),
    describe(sheet) {
      return [
        'Abilities set enemies ablaze: 2% max health magic damage over 4 s per stack (up to 3).',
        `At 3 stacks the target detonates after 2 s for ${fmt(detonationPct(sheet) * 100, 1)}% max health magic damage.`,
      ];
    },
  },
  defaultMaxOrder: ['W', 'Q', 'E'],
  defaultCombo: ['E', 'Q', 'W', 'R', 'AA'],
  defaultPriority: ['R', 'E', 'W', 'Q', 'AA'],
  abilities: {
    // "Brand launches a fireball that deals 70–190 (+65% AP) magic damage to the first enemy hit.
    // If the target is ablaze, it is stunned for 1.75 s."
    Q: {
      slot: 'Q',
      name: 'Sear',
      icon: kitIcon('Brand', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          const stun = isAblaze(sim);
          sim.deal(hit(ID, 'Q', 'Q · Sear', 'magic', qDamage(rank, sim.sheet)));
          if (stun) sim.applyCC('stun', Q_STUN);
          ablaze(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}; stuns for 1.75 s if the target is ablaze`];
      },
    },
    // "After 0.627 s, deals 75–255 (+70% AP) magic damage in an area. Ablaze targets take 25% more."
    W: {
      slot: 'W',
      name: 'Pillar of Flame',
      icon: kitIcon('Brand', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => CAST,
      analytic: { damage: (rank, ctx, w) => ({ magic: wDamage(rank, ctx.sheet) * (1 + (W_ABLAZE - 1) * blaze(w).ablaze) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(CAST + W_DELAY, () => {
          if (!sim.target.targetable) return;
          const mult = isAblaze(sim) ? W_ABLAZE : 1;
          sim.deal(hit(ID, 'W', 'W · Pillar of Flame', 'magic', wDamage(rank, sim.sheet) * mult, ['ability', 'aoe']));
          ablaze(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))} (${fmt(wDamage(rank, sheet) * W_ABLAZE)} if ablaze)`];
      },
    },
    // "Deals 55–155 (+60% AP) magic damage to the target, spreading to nearby enemies (doubled
    // radius if the target is ablaze)."
    E: {
      slot: 'E',
      name: 'Conflagration',
      icon: kitIcon('Brand', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }) },
      cast(sim, rank) {
        sim.schedule(CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Conflagration', 'magic', eDamage(rank, sim.sheet)));
          ablaze(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}`];
      },
    },
    // "A fireball bounces up to 4 times between enemies and Brand, dealing 100/175/250 (+30% AP)
    // magic damage per hit (300/525/750 (+90% AP) to a lone target)."
    R: {
      slot: 'R',
      name: 'Pyroclasm',
      icon: kitIcon('Brand', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) * Math.max(1, Math.min(3, Math.round(ctx.opt<number>('rHits')))) }),
        hits: (_rank, ctx) => Math.max(1, Math.min(3, Math.round(ctx.opt<number>('rHits')))),
      },
      cast(sim, rank) {
        const hits = Math.max(1, Math.min(3, Math.round(sim.opt<number>(ID, 'rHits'))));
        for (let i = 0; i < hits; i++)
          sim.schedule(R_FIRST + i * R_BOUNCE_BACK, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'R', 'R · Pyroclasm', 'magic', rDamage(rank, sim.sheet)));
            if (isAblaze(sim)) sim.applyCC('slow', 0.25);
            ablaze(sim);
          });
      },
      describe(rank, sheet) {
        return [`Magic damage per hit: ${fmt(rDamage(rank, sheet))} (${fmt(3 * rDamage(rank, sheet))} for 3 hits on a lone target)`];
      },
    },
  },
};
