/**
 * Lucian — numbers from CommunityDragon game data (reference/kits/Lucian.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Lucian/*).
 */
import { addStrikes, critFactor, nextAttacks } from '../../engine/analytic';
import { bonus, isImmobilize, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Lucian';

// Lightslinger
const P_WINDOW = 3.5; // PassiveDuration
const P_SHOT_DELAY = 0.25;
const P_E_REFUND = 2; // CDRefundChampion: seconds off Relentless Pursuit per Lightslinger shot
// Vigilance
const V_CHARGES = 2; // NumAuto
const V_MAX = 4; // MaxAutos
const V_DURATION = 6; // OnhitPassiveDuration

const Q_BASE = [90, 130, 170, 210, 250];
const Q_CD = [9, 8, 7, 6, 5];
const W_BASE = [75, 110, 145, 180, 215];
const W_CD = [14, 13, 12, 11, 10];
const W_CAST = 0.25;
const E_CD = [16, 15.5, 15, 14.5, 14];
const E_DASH = 0.25; // 200–425 units at 1350 speed
const R_BASE = [15, 30, 45];
const R_CD = [110, 100, 90];
const R_SHOTS = 22;
const R_DURATION = 3;

/** Lightslinger's second shot: 50/55/60% AD at levels 1/7/13. */
export const secondShotRatio = (level: number) => (level >= 13 ? 0.6 : level >= 7 ? 0.55 : 0.5);
const vigilanceDamage = (sheet: StatSheet) => 5 + 0.15 * sheet.total.ad;
const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + bonus(sheet, 'ad');
/** Piercing Light's cast time: 0.4 → 0.25 s by level (wiki; the bin lists a static 0.35). */
const qCast = (sheet?: StatSheet) => byLevel(0.4, 0.25, sheet?.level ?? 1);
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + 0.9 * sheet.total.ap;
export const rShot = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + 0.25 * sheet.total.ad + 0.15 * sheet.total.ap;

/** Lightslinger ready until; Vigilance charges and their expiry; inside the second shot. */
const st = simState(() => ({ lightslingerUntil: -1, vigilance: 0, vigilanceUntil: -1, inSecondShot: false }));

function grantVigilance(sim: SimApi) {
  const s = sim.state(st);
  if (s.vigilanceUntil < sim.t) s.vigilance = 0;
  s.vigilance = Math.min(V_MAX, s.vigilance + V_CHARGES);
  s.vigilanceUntil = sim.t + V_DURATION;
}

function lightslingerHit(sim: SimApi) {
  sim.setCooldownRemaining('E', sim.cooldownRemaining('E') - P_E_REFUND);
}

/** Lightslinger: the attack after a cast fires a second shot. */
const secondShots = (w: AnalyticWindow) => nextAttacks(w.casts, w);
/** Vigilance: two empowered hits per immobilize (and one pair at the start). */
const vigilance = (ctx: AnalyticContext, w: AnalyticWindow) =>
  Math.min(w.autos + secondShots(w), V_CHARGES * (w.immobilizes + (w.fresh && ctx.opt<boolean>('vigilanceStart') ? 1 : 0)));
const haste = (ctx: AnalyticContext, base: number) => (base * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);

const effect: Effect = {
  id: ID,
  name: 'Lucian',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [
      { source: 'P · Lightslinger', physical: secondShots(w) * secondShotRatio(ctx.level) * ctx.sheet.total.ad * critFactor(ctx.sheet), basic: true, onHit: true },
      { source: 'P · Vigilance', magic: vigilance(ctx, w) * vigilanceDamage(ctx.sheet) },
    ],
    adjust: (_ctx, w) => {
      w.attacks += secondShots(w);
      // A combo's second shots on its attack timeline: each attack landing after a cast (within
      // 3.5 s, a cast at the same moment comes after it) fires one 0.25 s later.
      if (!w.castTimes || !w.attackTimes) return;
      const casts = Object.values(w.castTimes).flatMap((ts) => ts ?? []).sort((a, b) => a - b);
      const autos = new Set(w.autoTimes ?? []);
      let used = -Infinity;
      const shots: [number, number, number][] = [];
      w.attackTimes.forEach((t, i) => {
        if (!autos.has(t)) return;
        const hit = w.attackHits?.[i] ?? t;
        const c = casts.filter((x) => x < hit).at(-1);
        if (c === undefined || c <= used || hit > c + P_WINDOW) return;
        used = c;
        shots.push([hit + P_SHOT_DELAY, 1, hit + P_SHOT_DELAY]);
      });
      addStrikes(w, shots);
    },
  },
  options: [
    {
      id: 'vigilanceStart',
      label: 'Vigilance at fight start (ally shield/heal or CC)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'The first two shots deal 5 (+15% AD) bonus magic damage. Lucian’s own immobilizing effects (items, runes) also grant it.',
    },
    {
      id: 'rShotsHit',
      label: 'The Culling: share of shots that hit (%)',
      type: 'number',
      default: 100,
      min: 0,
      max: 100,
      step: 5,
      affects: ['damage'],
    },
  ],
  notes: [
    'The Culling’s extra shots from crit chance are counted as expected damage on every shot.',
    'No casting during The Culling (in game, Relentless Pursuit can be used).',
  ],
  hooks: {
    init(sim) {
      if (sim.opt<boolean>(ID, 'vigilanceStart')) grantVigilance(sim);
    },
    onCast(sim) {
      sim.state(st).lightslingerUntil = sim.t + P_WINDOW;
    },
    onCC(sim, kind) {
      if (isImmobilize(kind)) grantVigilance(sim);
    },
    onAttack(sim, h) {
      const s = sim.state(st);
      // Vigilance empowers the next shots, the Lightslinger second shot included.
      if (h.basic || s.inSecondShot) {
        if (s.vigilanceUntil < sim.t) s.vigilance = 0;
        if (s.vigilance > 0) {
          s.vigilance--;
          h.addOnHit(hit(ID, 'P', 'P · Vigilance', 'magic', vigilanceDamage(sim.sheet), ['onHit']));
        }
      }
      if (!h.basic || s.lightslingerUntil < sim.t) return;
      s.lightslingerUntil = -1;
      lightslingerHit(sim);
      sim.schedule(P_SHOT_DELAY, () => {
        if (!sim.target.targetable) return;
        s.inSecondShot = true;
        const raw = secondShotRatio(sim.level) * sim.sheet.total.ad * sim.critMultiplier();
        sim.strike(hit(ID, 'P', 'P · Lightslinger', 'physical', raw, ['basic']));
        s.inSecondShot = false;
        lightslingerHit(sim);
      });
    },
  },
};

export const lucian: ChampionKit = {
  key: 'Lucian',
  effect,
  passive: {
    name: 'Lightslinger',
    icon: kitIcon('Lucian', 'P'),
    describe(sheet, level) {
      return [
        `After an ability, the next attack fires a second shot: ${fmt(secondShotRatio(level) * sheet.total.ad)} physical (${fmt(secondShotRatio(level) * 100)}% AD), applies on-hits`,
        `Vigilance: +${fmt(vigilanceDamage(sheet))} magic on 2 shots`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'AA', 'Q', 'AA', 'W', 'AA', 'R'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Fires a laser dealing 90–250 (+100% bonus AD) physical damage. Cast time 0.4–0.25 s."
    Q: {
      slot: 'Q',
      name: 'Piercing Light',
      icon: kitIcon('Lucian', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: (_rank, sheet) => qCast(sheet),
      analytic: { damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }), aoe: true, lockout: (_rank, ctx) => qCast(ctx.sheet) },
      cast(sim, rank) {
        sim.schedule(qCast(sim.sheet), () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Piercing Light', 'physical', qDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // "Fires a missile that explodes in a cross, dealing 75–215 (+90% AP) magic damage."
    W: {
      slot: 'W',
      name: 'Ardent Blaze',
      icon: kitIcon('Lucian', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(W_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Ardent Blaze', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}`];
      },
    },
    // "Dashes; resets the attack timer. Each Lightslinger shot reduces the cooldown by 2 s
    // against champions."
    E: {
      slot: 'E',
      name: 'Relentless Pursuit',
      icon: kitIcon('Lucian', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DASH,
      analytic: {
        damage: () => ({}),
        hits: 0,
        dash: 1,
        // It resets the attack timer, but the dash delays the attack as much: no gain in a rotation.
        resets: 0,
        // Each Lightslinger shot (two per cast) takes 2 s off it.
        period: (_rank, ctx, cd) => {
          const casts = (ctx.rank('Q') > 0 ? 1 / haste(ctx, rankValue(Q_CD, ctx.rank('Q'))) : 0) + (ctx.rank('W') > 0 ? 1 / haste(ctx, rankValue(W_CD, ctx.rank('W'))) : 0);
          return cd / (1 + 2 * P_E_REFUND * casts);
        },
      },
      cast(sim) {
        sim.dash();
        sim.resetAttack();
      },
      describe() {
        return ['Dash, resets the attack timer; −2 s cooldown per Lightslinger shot on a champion'];
      },
    },
    // "Channels for 3 s, firing 22 (+ more with crit chance) shots, each 15/30/45 (+25% AD)
    // (+15% AP) physical damage." Game data: shots = 22 × (1 + crit chance × (crit damage − 1)).
    R: {
      slot: 'R',
      name: 'The Culling',
      icon: kitIcon('Lucian', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_DURATION,
      analytic: {
        damage: (rank, ctx) => ({ physical: R_SHOTS * rShot(rank, ctx.sheet) * critFactor(ctx.sheet) * Math.min(1, Math.max(0, ctx.opt<number>('rShotsHit') / 100)) }),
        hits: R_SHOTS,
      },
      cast(sim, rank) {
        sim.blockAttacks(R_DURATION);
        const share = Math.min(1, Math.max(0, sim.opt<number>(ID, 'rShotsHit') / 100));
        const interval = R_DURATION / R_SHOTS;
        for (let i = 0; i < R_SHOTS; i++)
          sim.schedule((i + 1) * interval, () => {
            if (!sim.target.targetable) return;
            const raw = rShot(rank, sim.sheet) * sim.critMultiplier() * share;
            if (raw > 0) sim.deal(hit(ID, 'R', 'R · The Culling', 'physical', raw));
          });
      },
      describe(rank, sheet) {
        return [`${R_SHOTS} shots × ${fmt(rShot(rank, sheet))} physical = ${fmt(R_SHOTS * rShot(rank, sheet))} (more shots with crit chance)`];
      },
    },
  },
};
