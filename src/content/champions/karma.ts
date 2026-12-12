/**
 * Karma — numbers from CommunityDragon game data (reference/kits/Karma.json, 16.24),
 * mechanics from the League Wiki.
 */
import { simState, type ChampionKit, type Effect, type SimApi, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Karma';

const MANTRA_REFUND = 4; // Gathering Fire: seconds off Mantra per champion hit by a damaging ability

const Q_BASE = [60, 110, 160, 210, 260];
const Q_AP = 0.7;
const Q_CD = [9, 8, 7, 6, 5];
const Q_CAST = 0.25;
const Q_TRAVEL = 600 / 1700; // ~600 units at 1700 missile speed
const RQ_IMPACT = [40, 100, 160, 220];
const RQ_IMPACT_AP = 0.3;
const RQ_FIELD = [40, 130, 220, 310];
const RQ_FIELD_AP = 0.5;
const RQ_FIELD_DELAY = 1.5;

const W_BASE = [40, 65, 90, 115, 140];
const W_AP = 0.45;
const W_CD = 12;
const W_CAST = 0.25;
const W_TETHER = 2;
const W_ROOT = [1.6, 1.7, 1.8, 1.9, 2];

const E_SHIELD = [80, 130, 180, 230, 280];
const E_SHIELD_AP = 0.6;
const E_CD = [10, 9.5, 9, 8.5, 8];
const RE_SHIELD = [45, 85, 125, 165];
const RE_SHIELD_AP = 0.45;

const R_CD = [40, 38, 36, 34];
const R_WINDOW = 8;

const qDamage = (rank: number, ap: number) => rankValue(Q_BASE, rank) + Q_AP * ap;
const rqImpact = (rRank: number, ap: number) => rankValue(RQ_IMPACT, rRank) + RQ_IMPACT_AP * ap;
const rqField = (rRank: number, ap: number) => rankValue(RQ_FIELD, rRank) + RQ_FIELD_AP * ap;
const wDamage = (rank: number, ap: number) => rankValue(W_BASE, rank) + W_AP * ap;
const eShield = (rank: number, ap: number) => rankValue(E_SHIELD, rank) + E_SHIELD_AP * ap;
const reShield = (rRank: number, ap: number) => rankValue(RE_SHIELD, rRank) + RE_SHIELD_AP * ap;

/** Mantra empowerment: active until this time. */
const mantra = simState(() => ({ until: -1 }));

/** Gathering Fire: a damaging ability hit an enemy champion. */
function gatheringFire(sim: SimApi) {
  sim.setCooldownRemaining('R', Math.max(0, sim.cooldownRemaining('R') - MANTRA_REFUND));
}

const haste = (ctx: AnalyticContext, base: number) => (base * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);
/** Damaging hits a second (Gathering Fire takes 4 s off Mantra per hit). */
const hitRate = (ctx: AnalyticContext) =>
  (ctx.rank('Q') > 0 ? (ctx.opt<boolean>('soulflareField') ? 1.2 : 1) / haste(ctx, rankValue(Q_CD, ctx.rank('Q'))) : 0) +
  (ctx.rank('W') > 0 ? (ctx.opt<boolean>('tetherHolds') ? 2 : 1) / haste(ctx, W_CD) : 0);
/** Share of Inner Flames empowered by Mantra: one per Mantra (in a combo, a Q cast after it). */
const soulflare = (ctx: AnalyticContext, w: AnalyticWindow) => {
  const q = w.castsBySlot.Q ?? 0;
  const r = w.castsBySlot.R ?? 0;
  if (!(q > 0) || ctx.rank('R') <= 0) return 0;
  return Math.min(1, r / q);
};

const effect: Effect = {
  id: ID,
  name: 'Karma',
  kind: 'kit',
  options: [
    {
      id: 'soulflareField',
      label: 'Target stays in the Soulflare field (Mantra Q detonation)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'The field slows by 50% and ruptures after 1.5 s.',
    },
    {
      id: 'tetherHolds',
      label: 'Focused Resolve tether holds for 2 s (second hit and root)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'inspire',
      label: 'Inspire shield on Karma in eHP',
      type: 'select',
      default: 'base',
      choices: [
        { value: 'off', label: 'Not counted' },
        { value: 'base', label: 'Inspire' },
        { value: 'mantra', label: 'Mantra-empowered Inspire' },
      ],
      affects: ['ehp'],
    },
  ],
  notes: [
    'Mantra is always spent on Inner Flame (Mantra W and E add no damage).',
    'Inner Flame hits after a fixed ~0.35 s of travel.',
  ],
  defense(ctx) {
    const mode = ctx.opt<string>('inspire');
    const rank = ctx.rank('E');
    if (mode === 'off' || rank <= 0) return undefined;
    const ap = ctx.sheet.total.ap;
    const base = eShield(rank, ap);
    const bonusShield = mode === 'mantra' && ctx.rank('R') > 0 ? reShield(ctx.rank('R'), ap) : 0;
    return {
      shield: base + bonusShield,
      describe: () => [`Inspire: ${fmt(base + bonusShield)} shield` + (bonusShield ? ` (incl. Mantra +${fmt(bonusShield)})` : '')],
    };
  },
};

export const karma: ChampionKit = {
  key: 'Karma',
  // The first Mantra rank (level 1) is free (19 points at 18).
  ranks: { ultLevels: [1, 6, 11, 16], freeUltRanks: 1 },
  effect,
  passive: {
    name: 'Gathering Fire',
    icon: kitIcon('Karma', 'P'),
    describe() {
      return [`Each damaging ability hit on an enemy champion reduces Mantra’s cooldown by ${MANTRA_REFUND} s.`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['R', 'Q', 'W', 'AA', 'AA', 'Q'],
  defaultPriority: ['R', 'Q', 'W', 'AA', 'E'],
  abilities: {
    // "Fires a bolt dealing 60–260 (+70% AP) magic damage. Mantra (Soulflare): +40/100/160/220
    // (+30% AP) on impact and leaves a field that ruptures after 1.5 s for 40/130/220/310 (+50% AP)."
    Q: {
      slot: 'Q',
      name: 'Inner Flame',
      icon: kitIcon('Karma', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx, w) => {
          const ap = ctx.sheet.total.ap;
          const k = soulflare(ctx, w);
          const r = Math.max(1, ctx.rank('R'));
          return [
            { source: 'Q · Inner Flame', magic: qDamage(rank, ap) + k * rqImpact(r, ap) },
            { source: 'Q · Soulflare (field)', magic: ctx.opt<boolean>('soulflareField') ? k * rqField(r, ap) : 0 },
          ];
        },
        aoe: true,
        cc: 1,
      },
      cast(sim, rank) {
        const m = sim.state(mantra);
        const rRank = sim.rank('R');
        const empowered = m.until >= sim.t && rRank > 0;
        if (empowered) m.until = -1;
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          const ap = sim.sheet.total.ap;
          const raw = qDamage(rank, ap) + (empowered ? rqImpact(rRank, ap) : 0);
          sim.deal(hit(ID, 'Q', empowered ? 'Q · Soulflare' : 'Q · Inner Flame', 'magic', raw, ['ability', 'aoe']));
          sim.applyCC('slow', 1.5);
          gatheringFire(sim);
          if (!empowered || !sim.opt<boolean>(ID, 'soulflareField')) return;
          sim.schedule(RQ_FIELD_DELAY, () => {
            if (!sim.target.targetable) return;
            const fieldAp = sim.sheet.total.ap;
            sim.deal(hit(ID, 'Q', 'Q · Soulflare (field)', 'magic', rqField(rRank, fieldAp), ['ability', 'aoe']));
            gatheringFire(sim);
          });
        });
      },
      describe(rank, sheet) {
        const ap = sheet.total.ap;
        return [
          `Magic damage: ${fmt(qDamage(rank, ap))}`,
          `With Mantra (rank 4): +${fmt(rqImpact(4, ap))} on impact, ${fmt(rqField(4, ap))} field rupture`,
        ];
      },
    },
    // "Tethers an enemy, dealing 40–140 (+45% AP) magic damage. If the tether holds for 2 s, the
    // target takes the damage again and is rooted for 1.6–2 s."
    W: {
      slot: 'W',
      name: 'Focused Resolve',
      icon: kitIcon('Karma', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet.total.ap) * (ctx.opt<boolean>('tetherHolds') ? 2 : 1) }),
        hits: (_rank, ctx) => (ctx.opt<boolean>('tetherHolds') ? 2 : 1),
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        sim.schedule(W_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Focused Resolve', 'magic', wDamage(rank, sim.sheet.total.ap)));
          gatheringFire(sim);
          if (!sim.opt<boolean>(ID, 'tetherHolds')) return;
          sim.schedule(W_TETHER, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'W', 'W · Focused Resolve', 'magic', wDamage(rank, sim.sheet.total.ap)));
            sim.applyCC('root', rankValue(W_ROOT, rank));
            gatheringFire(sim);
          });
        });
      },
      describe(rank, sheet) {
        const d = wDamage(rank, sheet.total.ap);
        return [`Magic damage: ${fmt(d)} on cast + ${fmt(d)} after 2 s (root ${fmt(rankValue(W_ROOT, rank), 1)} s)`];
      },
    },
    // "Shields an ally or Karma for 80–280 (+60% AP) for 2.5 s. Mantra: +45/85/125/165 (+45% AP)."
    E: {
      slot: 'E',
      name: 'Inspire',
      icon: kitIcon('Karma', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [{ type: 'shield', amount: eShield(rank, ctx.sheet.total.ap), ally: true }],
      },
      cast(sim, rank) {
        shield(sim, 'Karma', 'E', 'E · Inspire', eShield(rank, sim.sheet.total.ap), { ally: true });
      },
      describe(rank, sheet) {
        const ap = sheet.total.ap;
        return [`Shield: ${fmt(eShield(rank, ap))} for 2.5 s (Mantra rank 4: +${fmt(reShield(4, ap))})`];
      },
    },
    // "Empowers Karma's next basic ability within 8 s." Rank 1 at level 1.
    R: {
      slot: 'R',
      name: 'Mantra',
      icon: kitIcon('Karma', 'R'),
      maxRank: 4,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        // Gathering Fire: 4 s off per damaging hit.
        period: (_rank, _ctx, cd) => cd / (1 + MANTRA_REFUND * hitRate(_ctx)),
      },
      canCast: (sim) => sim.state(mantra).until < sim.t,
      cast(sim) {
        sim.state(mantra).until = sim.t + R_WINDOW;
      },
      describe() {
        return ['Empowers the next basic ability within 8 s (here: Inner Flame).'];
      },
    },
  },
};

