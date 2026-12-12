/**
 * Nami — numbers from CommunityDragon game data (reference/kits/Nami.json, 16.24),
 * mechanics from the League Wiki.
 */
import { simState, type ChampionKit, type Effect, type SimApi, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Nami';

const Q_BASE = [90, 145, 200, 255, 310];
const Q_AP = 0.5;
const Q_CD = [12, 11, 10, 9, 8];
const Q_CAST = 0.25;
const Q_LAND = 0.99; // the bubble lands 0.99 s after the cast starts (wiki)
const Q_STUN = 1.5;

const W_BASE = [60, 95, 130, 165, 200];
const W_AP = 0.5;
const W_CD = 10;
const W_CAST = 0.25;
const W_TRAVEL = 0.25; // ~500 units at 2000 missile speed

const E_BASE = [20, 35, 50, 65, 80];
const E_AP = 0.2;
const E_CD = 11;
const E_HITS = 3;
const E_DURATION = 6;

const R_BASE = [150, 250, 350];
const R_AP = 0.6;
const R_CD = [120, 110, 100];
const R_CAST = 0.5;
const R_TRAVEL = 0.7; // ~600 units at 850 wave speed

const qDamage = (rank: number, ap: number) => rankValue(Q_BASE, rank) + Q_AP * ap;
const wDamage = (rank: number, ap: number) => rankValue(W_BASE, rank) + W_AP * ap;
export const blessingDamage = (rank: number, ap: number) => rankValue(E_BASE, rank) + E_AP * ap;
const rDamage = (rank: number, ap: number) => rankValue(R_BASE, rank) + R_AP * ap;

/** Tidecaller's Blessing on Nami herself: empowered attacks/abilities left, and expiry. */
const eState = simState(() => ({ charges: 0, until: -1 }));

/** Consume one Blessing charge if active; returns the bonus damage instance's raw value or 0. */
function takeBlessing(sim: SimApi): number {
  const st = sim.state(eState);
  if (st.charges <= 0 || sim.t > st.until) return 0;
  st.charges--;
  return blessingDamage(sim.rank('E'), sim.sheet.total.ap);
}

/** An ability hit: deal it, then the Blessing's bonus damage if a charge is left. */
function abilityHit(sim: SimApi, slot: 'Q' | 'W' | 'R', source: string, raw: number) {
  sim.deal(hit(ID, slot, source, 'magic', raw, slot === 'W' ? ['ability'] : ['ability', 'aoe']));
  const bonus = takeBlessing(sim);
  if (bonus > 0) {
    sim.deal(hit(ID, 'E', 'E · Tidecaller’s Blessing', 'magic', bonus));
    sim.applyCC('slow', 1);
  }
}

/** Tidecaller's Blessing on herself: the next 3 attacks or ability hits within 6 s. */
const blessings = (ctx: AnalyticContext, w: AnalyticWindow) => {
  const e = ctx.opt<boolean>('eSelf') ? (w.castsBySlot.E ?? 0) : 0;
  if (!(e > 0)) return 0;
  const hits = w.autos + (w.castsBySlot.Q ?? 0) + (w.castsBySlot.W ?? 0) + (w.castsBySlot.R ?? 0);
  const perWindow = w.fresh ? hits : (hits / w.duration) * E_DURATION;
  return e * Math.min(E_HITS, perWindow / (w.fresh ? e : 1));
};

const effect: Effect = {
  id: ID,
  name: 'Nami',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'E · Tidecaller’s Blessing', magic: blessings(ctx, w) * blessingDamage(Math.max(1, ctx.rank('E')), ctx.sheet.total.ap) }],
    adjust: (ctx, w) => {
      w.cc += blessings(ctx, w);
    },
  },
  options: [
    {
      id: 'eSelf',
      label: 'Tidecaller’s Blessing (E) cast on Nami herself',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Blessing an ally adds nothing to Nami’s own damage.',
    },
  ],
  notes: [
    'Ebb and Flow hits the target once (cast directly on it); bounces to other enemies are ignored.',
  ],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      const bonus = takeBlessing(sim);
      if (bonus <= 0) return;
      h.addOnHit(hit(ID, 'E', 'E · Tidecaller’s Blessing', 'magic', bonus, ['onHit']));
      sim.applyCC('slow', 1);
    },
  },
};

export const nami: ChampionKit = {
  key: 'Nami',
  effect,
  passive: {
    name: 'Surging Tides',
    icon: kitIcon('Nami', 'P'),
    describe(sheet) {
      return [`Allies hit by Nami’s abilities gain ${fmt(100 + 0.25 * sheet.total.ap)} move speed (no damage).`];
    },
  },
  defaultMaxOrder: ['W', 'E', 'Q'],
  defaultCombo: ['E', 'Q', 'AA', 'W', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Nami sends a bubble that lands after a delay, dealing 90–310 (+50% AP) magic damage and
    // suspending enemies for 1.5 s."
    Q: {
      slot: 'Q',
      name: 'Aqua Prison',
      icon: kitIcon('Nami', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet.total.ap) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(Q_LAND, () => {
          if (!sim.target.targetable) return;
          abilityHit(sim, 'Q', 'Q · Aqua Prison', qDamage(rank, sim.sheet.total.ap));
          sim.applyCC('knockup', Q_STUN);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet.total.ap))}; suspends for 1.5 s`];
      },
    },
    // "Unleashes a stream of water that bounces between allied and enemy champions: 60–200 (+50% AP)
    // magic damage to enemies; each bounce changes the next by −20% (+15% per 100 AP)."
    W: {
      slot: 'W',
      name: 'Ebb and Flow',
      icon: kitIcon('Nami', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet.total.ap) }),
        restore: (rank, ctx) => [{ type: 'heal', amount: [55, 80, 105, 130, 155][rank - 1] + 0.4 * ctx.sheet.total.ap, ally: true }],
      },
      cast(sim, rank) {
        sim.schedule(W_CAST + W_TRAVEL, () => {
          if (!sim.target.targetable) return;
          abilityHit(sim, 'W', 'W · Ebb and Flow', wDamage(rank, sim.sheet.total.ap));
          heal(sim, 'Nami', 'W', 'W · Ebb and Flow', [55, 80, 105, 130, 155][rank - 1] + 0.4 * sim.sheet.total.ap, { ally: true });
        });
      },
      describe(rank, sheet) {
        return [`Magic damage (direct hit): ${fmt(wDamage(rank, sheet.total.ap))}`];
      },
    },
    // "Empowers an allied champion (or Nami) for 6 s: the next 3 basic attacks or abilities deal
    // 20–80 (+20% AP) bonus magic damage and slow." No cast time (wiki).
    E: {
      slot: 'E',
      name: 'Tidecaller’s Blessing',
      icon: kitIcon('Nami', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => E_CD,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: (sim) => sim.opt<boolean>(ID, 'eSelf'),
      cast(sim) {
        if (!sim.opt<boolean>(ID, 'eSelf')) return;
        const st = sim.state(eState);
        st.charges = E_HITS;
        st.until = sim.t + E_DURATION;
      },
      describe(rank, sheet) {
        const d = blessingDamage(rank, sheet.total.ap);
        return [`Next 3 attacks or ability hits: +${fmt(d)} magic each (${fmt(3 * d)} total) within 6 s`];
      },
    },
    // "Summons a Tidal Wave dealing 150/250/350 (+60% AP) magic damage, knocking up for 0.5 s and
    // slowing by 70%."
    R: {
      slot: 'R',
      name: 'Tidal Wave',
      icon: kitIcon('Nami', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet.total.ap) }), aoe: true, cc: 2, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(R_CAST + R_TRAVEL, () => {
          if (!sim.target.targetable) return;
          abilityHit(sim, 'R', 'R · Tidal Wave', rDamage(rank, sim.sheet.total.ap));
          sim.applyCC('knockup', 0.5);
          sim.applyCC('slow', 2);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet.total.ap))}; 0.5 s knockup`];
      },
    },
  },
};
