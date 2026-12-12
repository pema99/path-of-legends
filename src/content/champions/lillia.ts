/**
 * Lillia — values from CommunityDragon game data (reference/kits/Lillia.json, patch 16.24),
 * mechanics from the League Wiki.
 */
import { covered } from '../../engine/analytic';
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Lillia';

// Dream-Laden Bough: 5% (+1.25% per 100 AP) max health over 3 s, 6 ticks
const P_PCT = 0.05;
const P_AP_PCT = 0.000125;
const P_DURATION = 3;
const P_TICKS = 6;
const P_INTERVAL = P_DURATION / P_TICKS;

// Blooming Blows
const Q_BASE = [35, 45, 55, 65, 75]; // magic, + the same as true damage on the outer edge
const Q_AP = 0.35;
const Q_CD = [6, 5.5, 5, 4.5, 4];
const Q_CAST = 0.25;

// Watch Out! Eep!
const W_BASE = [80, 100, 120, 140, 160];
const W_AP = 0.35;
const W_SWEET_SPOT = 3; // SweetSpotBonus: 200% more in the center
const W_CD = [14, 13, 12, 11, 10];
const W_DELAY = 0.767;

// Swirlseed
const E_BASE = [60, 85, 110, 135, 160];
const E_AP = 0.5;
const E_CD = 12;
const E_CAST = 0.35; // CDragon castTime (wiki: 0.4)

// Lilting Lullaby
const R_BASE = [100, 150, 200];
const R_AP = 0.4;
const R_CD = [150, 130, 110];
const R_CAST = 0.4;
const R_TRAVEL = 0.3;
const R_DROWSY = 1.5;
const R_SLEEP = [2.5, 2.75, 3];

export const dustTotalPct = (sheet: StatSheet) => P_PCT + P_AP_PCT * sheet.total.ap;
const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + W_AP * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AP * sheet.total.ap;

/** Dream Dust expiry and ticker; the pending sleep (wake-up damage not yet dealt). */
const st = simState(() => ({
  dustUntil: -1,
  ticking: false,
  sleep: null as null | { from: number; until: number; rank: number },
}));

const WAKE_SOURCE = 'R · Lilting Lullaby';

/** Apply (or refresh) Dream Dust; it ticks every 0.5 s until it expires. */
function applyDust(sim: SimApi) {
  const s = sim.state(st);
  s.dustUntil = sim.t + P_DURATION;
  if (s.ticking) return;
  s.ticking = true;
  const tick = () => {
    if (sim.t > s.dustUntil + 1e-9) {
      s.ticking = false;
      return;
    }
    if (sim.target.targetable) {
      const raw = (dustTotalPct(sim.sheet) / P_TICKS) * sim.target.maxHp;
      sim.deal(hit(ID, 'P', 'Passive · Dream Dust', 'magic', raw, ['ability', 'dot']));
      const x = Math.min(18, sim.level) - 1;
      heal(sim, 'Lillia', 'P', 'Passive · Dream Dust', (6 + (84 / 17) * x * (0.7025 + 0.0175 * x) + 0.3 * sim.sheet.total.ap) / P_TICKS);
    }
    if (sim.t + 1e-9 >= s.dustUntil) s.ticking = false;
    else sim.schedule(P_INTERVAL, tick, 'dot');
  };
  sim.schedule(P_INTERVAL, tick, 'dot');
}

/** Damage from one of Lillia's area abilities. */
function abilityHit(sim: SimApi, slot: 'Q' | 'W' | 'E', source: string, raw: number, type: 'magic' | 'true' = 'magic') {
  sim.deal(hit(ID, slot, source, type, raw, ['ability', 'aoe']));
}

function wake(sim: SimApi) {
  const s = sim.state(st);
  const sl = s.sleep;
  if (!sl) return;
  s.sleep = null;
  if (!sim.target.targetable) return;
  sim.deal(hit(ID, 'R', WAKE_SOURCE, 'magic', rDamage(sl.rank, sim.sheet)));
  applyDust(sim); // the Lullaby's triggered damage applies Dream Dust
}

/** Dream Dust: 3 s burns, refreshed by each ability hit (and the Lullaby's wake-up). */
const dustTime = (w: AnalyticWindow) => covered(w.casts, w, P_DURATION);
const dustHeal = (ctx: AnalyticContext) => {
  const x = Math.min(18, ctx.level) - 1;
  return 6 + (84 / 17) * x * (0.7025 + 0.0175 * x) + 0.3 * ctx.sheet.total.ap;
};

const effect: Effect = {
  id: ID,
  name: 'Lillia',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · Dream Dust', magic: (dustTime(w) / P_DURATION) * dustTotalPct(ctx.sheet) * ctx.target.maxHealth }],
    restore: (ctx, w) => [{ type: 'heal', source: 'Passive · Dream Dust', amount: (dustTime(w) / P_DURATION) * dustHeal(ctx) }],
    adjust: (_ctx, w) => {
      w.abilityHits += (dustTime(w) / P_DURATION) * P_TICKS;
    },
  },
  options: [
    {
      id: 'qOuter',
      label: 'Blooming Blows hits with its outer edge (bonus true damage)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'wCenter',
      label: 'Watch Out! Eep! hits its center (triple damage)',
      type: 'boolean',
      default: false,
      affects: ['damage'],
    },
  ],
  notes: [
    'Dream Dust refreshes on reapplication rather than stacking.',
    'If nothing hits the sleeping target, Lilting Lullaby’s wake-up damage is counted when the sleep ends.',
  ],
  hooks: {
    onDamage(sim, dealt) {
      // Lilting Lullaby: the next non-persistent damage wakes the target for bonus damage.
      const sl = sim.state(st).sleep;
      if (!sl || sim.t < sl.from || dealt.source === WAKE_SOURCE || dealt.tags.includes('dot')) return;
      wake(sim);
    },
  },
};

export const lillia: ChampionKit = {
  key: 'Lillia',
  effect,
  passive: {
    name: 'Dream-Laden Bough',
    icon: kitIcon('Lillia', 'P'),
    describe(sheet) {
      return [`Abilities apply Dream Dust: ${fmt(dustTotalPct(sheet) * 100, 2)}% of max health as magic damage over 3 s.`];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  // Lullaby is cast on a dusted target; the second Blooming Blows wakes it.
  defaultCombo: ['E', 'Q', 'W', 'AA', 'R', 'AA', 'Q', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    /**
     * Blooming Blows: 35–75 (+35% AP) magic damage around Lillia; enemies on the outer edge take
     * the same again as true damage.
     */
    Q: {
      slot: 'Q',
      name: 'Blooming Blows',
      icon: kitIcon('Lillia', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet), true: ctx.opt<boolean>('qOuter') ? qDamage(rank, ctx.sheet) : 0 }),
        aoe: true,
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          const d = qDamage(rank, sim.sheet);
          abilityHit(sim, 'Q', 'Q · Blooming Blows', d);
          if (sim.opt<boolean>(ID, 'qOuter')) abilityHit(sim, 'Q', 'Q · Blooming Blows (outer edge)', d, 'true');
          applyDust(sim);
        });
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet);
        return [`Magic damage: ${fmt(d)}, + ${fmt(d)} true damage on the outer edge`];
      },
    },
    /** Watch Out! Eep!: after ~0.77 s, 80–160 (+35% AP) magic damage; triple in the center. */
    W: {
      slot: 'W',
      name: 'Watch Out! Eep!',
      icon: kitIcon('Lillia', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_DELAY,
      analytic: {
        damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) * (ctx.opt<boolean>('wCenter') ? W_SWEET_SPOT : 1) }),
        aoe: true,
        dash: 1,
      },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(W_DELAY, () => {
          if (!sim.target.targetable) return;
          const center = sim.opt<boolean>(ID, 'wCenter');
          const d = wDamage(rank, sim.sheet) * (center ? W_SWEET_SPOT : 1);
          abilityHit(sim, 'W', center ? 'W · Watch Out! Eep! (center)' : 'W · Watch Out! Eep!', d);
          applyDust(sim);
        });
      },
      describe(rank, sheet) {
        const d = wDamage(rank, sheet);
        return [`Magic damage: ${fmt(d)} (${fmt(d * W_SWEET_SPOT)} in the center)`];
      },
    },
    /** Swirlseed: 60–160 (+50% AP) magic damage and a 40% slow for 3 s to the first enemy hit. */
    E: {
      slot: 'E',
      name: 'Swirlseed',
      icon: kitIcon('Lillia', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          abilityHit(sim, 'E', 'E · Swirlseed', eDamage(rank, sim.sheet));
          sim.applyCC('slow', 3);
          applyDust(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}`];
      },
    },
    /**
     * Lilting Lullaby: enemies with Dream Dust become drowsy for 1.5 s, then sleep for 2.5–3 s.
     * The next non-persistent damage wakes them for 100–200 (+40% AP) bonus magic damage.
     */
    R: {
      slot: 'R',
      name: 'Lilting Lullaby',
      icon: kitIcon('Lillia', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), cc: 2, immobilize: 1 },
      canCast: (sim) => sim.state(st).dustUntil >= sim.t,
      cast(sim, rank) {
        sim.schedule(R_CAST + R_TRAVEL, () => {
          if (!sim.target.targetable) return;
          const s = sim.state(st);
          const sleep = rankValue(R_SLEEP, rank);
          sim.applyCC('slow', R_DROWSY);
          const sl = { from: sim.t + R_DROWSY, until: sim.t + R_DROWSY + sleep, rank };
          s.sleep = sl;
          sim.schedule(R_DROWSY, () => {
            if (s.sleep === sl) sim.applyCC('sleep', sleep);
          });
          sim.schedule(R_DROWSY + sleep, () => {
            if (s.sleep === sl) wake(sim);
          });
        });
      },
      describe(rank, sheet) {
        return [
          `Wake-up damage: ${fmt(rDamage(rank, sheet))} magic`,
          `Sleep: ${fmt(rankValue(R_SLEEP, rank), 2)} s after 1.5 s drowsy; requires Dream Dust`,
        ];
      },
    },
  },
};
