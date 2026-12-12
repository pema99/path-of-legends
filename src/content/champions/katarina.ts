/**
 * Katarina — numbers from CommunityDragon game data (reference/kits/Katarina.json, 16.24),
 * mechanics and timings from the League Wiki.
 */
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Katarina';

/** Sinister Steel base damage by level 1..18 (game data ByCharLevelFormulaCalculationPart). */
const P_BASE = [
  68.1846, 72.1385, 76.8615, 82.3538, 88.6154, 95.6462, 103.446, 112.015, 121.354, 131.462, 142.338, 153.985,
  166.4, 179.585, 193.538, 208.262, 223.754, 240.015,
];
const P_BONUS_AD = 0.6;
const DAGGER_DURATION = 4; // seconds a Dagger stays on the ground

const Q_BASE = [80, 115, 150, 185, 220];
const Q_AP = 0.4;
const Q_CD = [11, 10, 9, 8, 7];
const Q_CAST = 0.25;
const Q_TRAVEL = 0.3; // ~500 units at 1600 speed
const Q_LAND = 1.023; // Dagger lands 1.023 s after striking the first target (wiki)

const W_CD = [15, 14, 13, 12, 11];
const W_LAND = 1.25;

const E_BASE = [20, 30, 40, 50, 60];
const E_AD = 0.4;
const E_AP = 0.25;
const E_CD = [12, 11, 10, 9, 8];
const E_CAST = 0.15;

const R_PER_DAGGER = [25, 37.5, 50];
const R_AP = 0.19;
const R_AD = 0.16; // × (1 + 3.125 × bonus attack speed) × bonus AD per dagger
const R_AS_SCALE = 3.125;
const R_ON_HIT = [0.25, 0.3, 0.35];
const R_CD = [75, 60, 45];
const R_RATE = 6; // daggers per second
const R_DURATION = 2.5;

/** Level breakpoints L1/L6/L11/L16. */
const byBreakpoint = (level: number, values: number[]) => values[level >= 16 ? 3 : level >= 11 ? 2 : level >= 6 ? 1 : 0];
const pApRatio = (level: number) => byBreakpoint(level, [0.7, 0.8, 0.9, 1.0]);
/** Shunpo cooldown reduction on Dagger pickup, as a fraction of its total cooldown. */
const pShunpoRefund = (level: number) => byBreakpoint(level, [0.78, 0.84, 0.9, 0.96]);

export const sinisterSteel = (sheet: StatSheet) =>
  P_BASE[Math.min(18, Math.max(1, sheet.level)) - 1] + P_BONUS_AD * bonus(sheet, 'ad') + pApRatio(sheet.level) * sheet.total.ap;

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AD * sheet.total.ad + E_AP * sheet.total.ap;
const rMagic = (rank: number, sheet: StatSheet) => rankValue(R_PER_DAGGER, rank) + R_AP * sheet.total.ap;
const rPhysical = (sheet: StatSheet) =>
  R_AD * (1 + R_AS_SCALE * Math.max(0, sheet.total.attackSpeed) / 100) * bonus(sheet, 'ad');

/** Death Lotus channel end (Daggers can't be picked up while channeling). */
const rState = simState(() => ({ channelUntil: -1 }));

/** A Dagger lands now: Katarina picks it up (at once, or after her Death Lotus channel). */
function daggerLands(sim: SimApi) {
  if (!sim.opt<boolean>(ID, 'pickup')) return;
  const landedAt = sim.t;
  const wait = Math.max(0, sim.state(rState).channelUntil - sim.t);
  sim.schedule(wait, () => {
    if (sim.t - landedAt > DAGGER_DURATION + 1e-9) return;
    if (sim.target.targetable) {
      // Sinister Steel applies on-hit effects to champions.
      sim.strike(hit(ID, 'P', 'P · Sinister Steel', 'magic', sinisterSteel(sim.sheet), ['ability', 'aoe']), { isAttack: false });
    }
    sim.refundCooldown('E', pShunpoRefund(sim.level));
  });
}

const haste = (ctx: AnalyticContext, base: number) => (base * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);
/** Daggers picked up: one per Bouncing Blade and Preparation. */
const daggers = (ctx: AnalyticContext, w: AnalyticWindow) => (ctx.opt<boolean>('pickup') ? (w.castsBySlot.Q ?? 0) + (w.castsBySlot.W ?? 0) : 0);
const channelOf = (ctx: AnalyticContext) => Math.max(0, Math.min(R_DURATION, ctx.opt<number>('rChannel')));

const effect: Effect = {
  id: ID,
  name: 'Katarina',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'P · Sinister Steel', magic: daggers(ctx, w) * sinisterSteel(ctx.sheet), aoe: true, onHit: true }],
    adjust: (ctx, w) => {
      w.attacks += daggers(ctx, w);
    },
  },
  options: [
    {
      id: 'pickup',
      label: 'Katarina picks up her Daggers',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Each pickup slashes for Sinister Steel damage and refunds 78–96% of Shunpo’s cooldown.',
    },
    {
      id: 'rChannel',
      label: 'Death Lotus channel time (s)',
      type: 'number',
      default: R_DURATION,
      min: 0.5,
      max: R_DURATION,
      step: 0.5,
      affects: ['damage'],
      help: 'Full channel: 15 daggers. Cancel earlier to keep comboing.',
    },
  ],
  notes: [
    'Daggers are picked up the moment they land (after the Death Lotus channel if one is running).',
  ],
};

export const katarina: ChampionKit = {
  key: 'Katarina',
  effect,
  passive: {
    name: 'Voracity',
    icon: kitIcon('Katarina', 'P'),
    describe(sheet, level) {
      return [
        `Sinister Steel (Dagger pickup): ${fmt(sinisterSteel(sheet))} magic, applies on-hit`,
        `= ${fmt(P_BASE[Math.min(18, Math.max(1, level)) - 1])} + 60% bonus AD + ${fmt(pApRatio(level) * 100)}% AP; Shunpo cooldown −${fmt(pShunpoRefund(level) * 100)}%`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // E in, W up, Q; pick up the W Dagger (Shunpo refunded), E again, then Death Lotus.
  defaultCombo: ['E', 'W', 'Q', 'AA', 'E', 'R'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Throws a Dagger at the target for 80–220 (+40% AP) magic damage, bouncing to 2 more enemies.
    // The Dagger lands 1.023 s after striking the first target, ~350 units behind it."
    Q: {
      slot: 'Q',
      name: 'Bouncing Blade',
      icon: kitIcon('Katarina', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }),
        // Its dagger, picked up as it lands, cuts Shunpo's cooldown.
        refundsCooldown: (_rank, ctx) => (ctx.opt<boolean>('pickup') ? [{ slot: 'E', fraction: pShunpoRefund(ctx.level), delay: Q_CAST + Q_TRAVEL + Q_LAND }] : []),
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Bouncing Blade', 'magic', qDamage(rank, sim.sheet)));
          sim.schedule(Q_LAND, () => daggerLands(sim));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}; the Dagger lands 1 s later`];
      },
    },
    // "Gains 50–90% decaying move speed and tosses a Dagger above herself; it lands after 1.25 s."
    W: {
      slot: 'W',
      name: 'Preparation',
      icon: kitIcon('Katarina', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        refundsCooldown: (_rank, ctx) => (ctx.opt<boolean>('pickup') ? [{ slot: 'E', fraction: pShunpoRefund(ctx.level), delay: W_LAND }] : []),
      },
      cast(sim) {
        sim.schedule(W_LAND, () => daggerLands(sim));
      },
      describe(_rank, sheet) {
        return [`Dagger lands after 1.25 s: Sinister Steel ${fmt(sinisterSteel(sheet))} magic on pickup`];
      },
    },
    // "Blinks to a unit or Dagger and strikes the nearest enemy for 20–60 (+40% AD) (+25% AP) magic
    // damage, applying on-hit effects. Resets the attack timer."
    E: {
      slot: 'E',
      name: 'Shunpo',
      icon: kitIcon('Katarina', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }),
        attacks: 1,
        dash: 1,
        resets: 1,
        // Each dagger picked up refunds most of its cooldown (about half of it is used: never below ready).
        period: (_rank, ctx, cd) => {
          if (!ctx.opt<boolean>('pickup')) return cd;
          const rate = (ctx.rank('Q') > 0 ? 1 / haste(ctx, rankValue(Q_CD, ctx.rank('Q'))) : 0) + (ctx.rank('W') > 0 ? 1 / haste(ctx, rankValue(W_CD, ctx.rank('W'))) : 0);
          return cd / (1 + 0.5 * pShunpoRefund(ctx.level) * cd * rate);
        },
        // A combo's pickups cut it as they come (refundsCooldown).
        comboCooldown: (rank) => rankValue(E_CD, rank),
      },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => {
          sim.dash();
          sim.resetAttack();
          if (!sim.target.targetable) return;
          sim.strike(hit(ID, 'E', 'E · Shunpo', 'magic', eDamage(rank, sim.sheet)), { isAttack: false });
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))} + on-hit; resets the attack timer`];
      },
    },
    // "Channels for 2.5 s, throwing a dagger every 0.166 s at up to 3 nearby champions: 25/37.5/50 (+19% AP)
    // magic and 16% (+50% per 100% bonus AS) bonus AD physical damage each, applying on-hit and
    // on-attack effects at 25/30/35% effectiveness."
    R: {
      slot: 'R',
      name: 'Death Lotus',
      icon: kitIcon('Katarina', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: (_rank, _sheet, sim) => (sim ? Math.min(R_DURATION, sim.opt<number>(ID, 'rChannel')) : R_DURATION),
      analytic: {
        damage: (rank, ctx) => {
          const n = Math.round(channelOf(ctx) * R_RATE);
          return [
            { source: 'R · Death Lotus', magic: n * rMagic(rank, ctx.sheet), aoe: true },
            { source: 'R · Death Lotus (physical)', physical: n * rPhysical(ctx.sheet), aoe: true },
          ];
        },
        hits: (_rank, ctx) => Math.round(channelOf(ctx) * R_RATE),
        attacks: (_rank, ctx) => Math.round(channelOf(ctx) * R_RATE),
        onHitScale: (rank) => rankValue(R_ON_HIT, rank),
        attackSpacing: 1 / R_RATE,
        lockout: (_rank, ctx) => channelOf(ctx),
      },
      cast(sim, rank) {
        const channel = Math.max(0, Math.min(R_DURATION, sim.opt<number>(ID, 'rChannel')));
        sim.state(rState).channelUntil = sim.t + channel;
        const daggers = Math.round(channel * R_RATE);
        for (let i = 1; i <= daggers; i++)
          sim.schedule(i / R_RATE, () => {
            if (!sim.target.targetable) return;
            // Counts as an attack for on-attack effects (wiki), at reduced effectiveness.
            sim.strike(hit(ID, 'R', 'R · Death Lotus', 'magic', rMagic(rank, sim.sheet), ['ability', 'aoe']), {
              isAttack: true,
              onHitScale: rankValue(R_ON_HIT, rank),
            });
            const phys = rPhysical(sim.sheet);
            if (phys > 0) sim.deal(hit(ID, 'R', 'R · Death Lotus (physical)', 'physical', phys, ['ability', 'aoe']));
          });
      },
      describe(rank, sheet) {
        const n = R_DURATION * R_RATE;
        return [
          `Per dagger: ${fmt(rMagic(rank, sheet), 1)} magic + ${fmt(rPhysical(sheet), 1)} physical + ${fmt(rankValue(R_ON_HIT, rank) * 100)}% on-hit`,
          `Full channel (${n} daggers): ${fmt(n * rMagic(rank, sheet))} magic + ${fmt(n * rPhysical(sheet))} physical`,
        ];
      },
    },
  },
};
