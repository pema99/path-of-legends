/**
 * Irelia — numbers from CommunityDragon game data (reference/kits/Irelia.json, 16.24),
 * mechanics from the League Wiki.
 */
import { stacksOf } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type Modifier, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Irelia';

const FERVOR = 'irelia.fervor';
const FERVOR_MAX = 4;
const FERVOR_DURATION = 6;
const MARK = 'irelia.unsteady';
const MARK_DURATION = 5;

const Q_BASE = [5, 25, 45, 65, 85];
const Q_CD = [10, 9, 8, 7, 6];
const Q_MARK_CD = 0.2;
const Q_DASH = 0.2; // ~400 units at 1400 + move speed

const W_MIN = [10, 20, 30, 40, 50];
const W_CD = [20, 18, 16, 14, 12];
const W_FULL_CHARGE = 0.75;
const W_MAX_CHARGE = 1.5;

const E_BASE = [70, 110, 150, 190, 230];
const E_CD = [16, 14.5, 13, 11.5, 10];
const E_WINDOW = 3.5;
const E_RECAST_DELAY = 0.15;
const E_CONVERGE = 0.25;
const E_STUN = 0.75;

const R_BASE = [125, 200, 275];
const R_CD = [125, 105, 85];
const R_CAST = 0.4;
const R_TRAVEL = 0.25;

/** Ionian Fervor attack speed per stack: 10–25% by level. */
export const fervorAS = (level: number) => byLevel(10, 25, level);
/** On-hit at 4 stacks: 10 + 3 per level above 1 (10–61) + 20% bonus AD, magic. */
export const fervorOnHit = (sheet: StatSheet) => 10 + 3 * (sheet.level - 1) + 0.2 * bonus(sheet, 'ad');

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.8 * s.total.ad;
/** Defiant Dance: the minimum damage, +0–200% over the first 0.75 s of charge. */
export const wDamage = (rank: number, s: StatSheet, charge: number) =>
  (rankValue(W_MIN, rank) + 0.4 * s.total.ad + 0.5 * s.total.ap) * (1 + 2 * Math.min(1, Math.max(0, charge) / W_FULL_CHARGE));
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + s.total.ap;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + s.total.ap;
/** Defiant Dance physical damage reduction: 40–70% (by level) + 8% per 100 AP; magic is half. */
const wReduction = (s: StatSheet) => Math.min(1, (byLevel(40, 70, s.level) + 0.08 * s.total.ap) / 100);

const st = simState(() => ({ stacks: 0, eCastAt: -1 }));

const fervorMods = (level: number, stacks: number): Modifier[] => [
  { stat: 'attackSpeed', op: 'add', value: fervorAS(level) * stacks, kind: 'buff', source: 'Ionian Fervor' },
];

/** An ability hit the enemy champion: +1 Ionian Fervor stack (refreshes all). */
function addFervor(sim: SimApi, n = 1) {
  const s = sim.state(st);
  s.stacks = Math.min(FERVOR_MAX, (sim.hasBuff(FERVOR) ? s.stacks : 0) + n);
  sim.setBuff(FERVOR, fervorMods(sim.level, s.stacks), FERVOR_DURATION);
}

/** Bladesurge on an Unsteady target: consume the mark, cooldown becomes 0.2 s. */
function markHit(sim: SimApi) {
  sim.target.setStacks(MARK, 1, MARK_DURATION);
}

const haste = (ctx: AnalyticContext, base: number, ult = false) =>
  (base * 100) / (100 + ctx.sheet.total.abilityHaste + (ult ? ctx.sheet.total.ultimateHaste : ctx.sheet.total.basicAbilityHaste));
/** Ionian Fervor stacks: a stack per ability hit, kept up by attacks (6 s). */
const fervor = (ctx: AnalyticContext, w: AnalyticWindow) => {
  const hits = (w.castsBySlot.Q ?? 0) + (w.castsBySlot.W ?? 0) + (w.castsBySlot.E ?? 0) + (w.castsBySlot.R ?? 0);
  if (!w.fresh) return hits > 0 ? FERVOR_MAX : 0;
  return stacksOf(hits + w.autos, w, FERVOR_DURATION, FERVOR_MAX, Math.round(ctx.opt<number>('fervorStart'))) * (hits > 0 ? 1 : 0);
};
/**
 * A combo's attacks (weighted by on-hit effectiveness) at full Ionian Fervor: ability hits stack it,
 * attacks refresh it (an attack before its own ability's stack).
 */
function fullFervorHits(ctx: AnalyticContext, w: AnalyticWindow) {
  const c = w.castTimes ?? {};
  const stacks: number[] = [
    ...(c.Q ?? []).map((t) => t + Q_DASH),
    ...(c.W ?? []).map((t) => t + wChargeOf(ctx)),
    ...(c.E ?? []).filter((_, i) => i % 2 === 1).map((t) => t + E_CONVERGE),
    ...(c.R ?? []).map((t) => t + R_CAST + R_TRAVEL),
  ];
  const ev: [number, number][] = (w.attackTimes ?? []).map((t, i) => [w.attackHits?.[i] ?? t, w.attackWeights?.[i] ?? 1]);
  for (const t of stacks) ev.push([t, 0]);
  ev.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let n = Math.round(ctx.opt<number>('fervorStart'));
  let until = n > 0 ? FERVOR_DURATION : -1;
  let full = 0;
  for (const [t, weight] of ev) {
    if (t > until) n = 0;
    if (weight === 0) n = Math.min(FERVOR_MAX, n + 1);
    else if (n === 0) continue;
    else if (n >= FERVOR_MAX) full += weight;
    until = t + FERVOR_DURATION;
  }
  return full;
}
const wChargeOf = (ctx: AnalyticContext) => Math.min(W_MAX_CHARGE, Math.max(0, ctx.opt<number>('wCharge')));

const effect: Effect = {
  id: ID,
  name: 'Irelia',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      if (w.castTimes && w.attackTimes) return [{ source: 'P · Ionian Fervor', magic: fullFervorHits(ctx, w) * fervorOnHit(ctx.sheet), onHit: true }];
      const n = fervor(ctx, w);
      const full = w.fresh ? Math.max(0, n - (FERVOR_MAX - 1)) : n >= FERVOR_MAX ? 1 : 0;
      return [{ source: 'P · Ionian Fervor', magic: w.attacks * full * fervorOnHit(ctx.sheet), onHit: true }];
    },
    stats: (ctx, w) => {
      const n = fervor(ctx, w);
      return n > 0 ? fervorMods(ctx.level, n) : [];
    },
  },
  options: [
    {
      id: 'fervorStart',
      label: 'Ionian Fervor stacks at fight start',
      type: 'number',
      default: 0,
      min: 0,
      max: FERVOR_MAX,
      step: 1,
      affects: ['damage'],
      help: 'Stacks built on minions before the all-in (4 = full attack speed and on-hit damage).',
    },
    {
      id: 'wCharge',
      label: 'Defiant Dance charge time (s)',
      type: 'number',
      default: W_FULL_CHARGE,
      min: 0,
      max: W_MAX_CHARGE,
      step: 0.05,
      affects: ['damage'],
      help: 'Damage grows up to triple over the first 0.75 s. Irelia can’t attack while charging.',
    },
    {
      id: 'rWall',
      label: 'Target crosses the Vanguard’s Edge blade wall',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'Enemies passing through the wall take the damage again.',
    },
    {
      id: 'wReduction',
      label: 'Defiant Dance damage reduction in eHP',
      type: 'boolean',
      default: false,
      affects: ['ehp'],
      help: 'Only while charging (up to 1.5 s) and 0.5 s after.',
    },
  ],
  notes: [
    'Bladesurge’s dash takes a fixed 0.2 s.',
    'Ionian Fervor’s timer keeps running during Defiant Dance (in game it pauses).',
  ],
  hooks: {
    init(sim) {
      const n = Math.round(sim.opt<number>(ID, 'fervorStart'));
      if (n > 0) addFervor(sim, n);
    },
    onAttack(sim, h) {
      if (!sim.hasBuff(FERVOR)) return;
      const s = sim.state(st);
      sim.setBuff(FERVOR, fervorMods(sim.level, s.stacks), FERVOR_DURATION); // attacks refresh stacks
      if (s.stacks >= FERVOR_MAX)
        h.addOnHit(hit(ID, 'P', 'P · Ionian Fervor', 'magic', fervorOnHit(sim.sheet), ['onHit']));
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('wReduction') || ctx.rank('W') <= 0) return undefined;
    const r = wReduction(ctx.sheet);
    return {
      reduction: { physical: r, magic: r / 2 },
      describe: () => [`Defiant Dance: ${fmt(r * 100)}% physical, ${fmt((r / 2) * 100)}% magic damage reduction`],
    };
  },
};

export const irelia: ChampionKit = {
  key: 'Irelia',
  effect,
  passive: {
    name: 'Ionian Fervor',
    icon: kitIcon('Irelia', 'P'),
    describe(sheet, level) {
      return [
        `+${fmt(fervorAS(level), 1)}% attack speed per stack (max 4) for 6 s, one per ability hitting a champion`,
        `At 4 stacks: +${fmt(fervorOnHit(sheet))} magic damage on-hit`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // Flawless Duet marks the target, so the following Bladesurges reset.
  defaultCombo: ['E', 'E', 'Q', 'AA', 'R', 'Q', 'AA', 'AA', 'W'],
  defaultPriority: ['R', 'E', 'Q', 'AA', 'W'],
  abilities: {
    // "Irelia dashes to the target, dealing 5–85 (+80% AD) physical damage. Applies on-hit
    // effects. Colliding with an Unsteady target reduces the cooldown to 0.2 s."
    Q: {
      slot: 'Q',
      name: 'Bladesurge',
      icon: kitIcon('Irelia', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_DASH,
      analytic: {
        damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }),
        attacks: 1,
        attackDelay: Q_DASH,
        dash: 1,
        restore: (rank, ctx) => [{ type: 'heal', amount: [0.09, 0.1, 0.11, 0.12, 0.13][rank - 1] * ctx.sheet.total.ad }],
        // In a combo: reset when a mark (each Flawless Duet, each Vanguard's Edge) is there at the hit.
        comboCooldown: (rank, _ctx, use, t, casts) => {
          const hit = t + Q_DASH;
          const marks =
            (casts.E ?? []).filter((x, i) => i % 2 === 1 && x + E_CONVERGE <= hit).length +
            (casts.R ?? []).filter((x) => x + R_CAST + R_TRAVEL <= hit).length;
          return marks > use ? Q_MARK_CD : rankValue(Q_CD, rank);
        },
        // Hitting a target marked by Flawless Duet or Vanguard's Edge resets it.
        period: (_rank, ctx, cd) => {
          const e = ctx.rank('E') > 0 ? 1 / haste(ctx, rankValue(E_CD, ctx.rank('E'))) : 0;
          const r = ctx.rank('R') > 0 ? 1 / haste(ctx, rankValue(R_CD, ctx.rank('R')), true) : 0;
          return 1 / (1 / cd + e + r);
        },
      },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(Q_DASH, () => {
          if (!sim.target.targetable) return;
          sim.strike(hit(ID, 'Q', 'Q · Bladesurge', 'physical', qDamage(rank, sim.sheet)), { isAttack: false });
          heal(sim, 'Irelia', 'Q', 'Q · Bladesurge', [0.09, 0.1, 0.11, 0.12, 0.13][rank - 1] * sim.sheet.total.ad);
          addFervor(sim);
          if (sim.target.getStacks(MARK) > 0) {
            sim.target.clearStacks(MARK);
            sim.setCooldownRemaining('Q', Math.min(sim.cooldownRemaining('Q'), Q_MARK_CD));
          }
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet))} (applies on-hit)`, 'Unsteady target: cooldown becomes 0.2 s.'];
      },
    },
    // "Irelia charges for up to 1.5 s, reducing physical damage taken by 40–70% (+8% per 100 AP)
    // and magic damage by half that. Releasing deals 10–50 (+40% AD) (+50% AP) physical damage,
    // increased by up to 200% over the first 0.75 s."
    W: {
      slot: 'W',
      name: 'Defiant Dance',
      icon: kitIcon('Irelia', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: (_rank, _sheet, sim) => (sim ? Math.min(W_MAX_CHARGE, Math.max(0, sim.opt<number>(ID, 'wCharge'))) : W_FULL_CHARGE),
      analytic: {
        damage: (rank, ctx) => ({ physical: wDamage(rank, ctx.sheet, wChargeOf(ctx)) }),
        aoe: true,
        lockout: (_rank, ctx) => wChargeOf(ctx),
        cycleExtra: (_rank, ctx) => wChargeOf(ctx),
      },
      cast(sim, rank) {
        const charge = Math.min(W_MAX_CHARGE, Math.max(0, sim.opt<number>(ID, 'wCharge')));
        sim.setCooldownRemaining('W', sim.cooldownRemaining('W') + charge); // cooldown starts on release
        sim.schedule(charge, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Defiant Dance', 'physical', wDamage(rank, sim.sheet, charge), ['ability', 'aoe']));
          addFervor(sim);
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(wDamage(rank, sheet, 0))}–${fmt(wDamage(rank, sheet, W_FULL_CHARGE))} (full after 0.75 s)`,
          `Damage reduction while charging: ${fmt(wReduction(sheet) * 100)}% physical, ${fmt((wReduction(sheet) / 2) * 100)}% magic`,
        ];
      },
    },
    // "Irelia places a blade; recast (after 0.15 s, within 3.5 s) places a second one. They
    // converge, dealing 70–230 (+100% AP) magic damage, stunning for 0.75 s and marking
    // enemies Unsteady for 5 s." Cooldown starts on the recast.
    E: {
      slot: 'E',
      name: 'Flawless Duet',
      icon: kitIcon('Irelia', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_RECAST_DELAY,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1, lockout: () => E_RECAST_DELAY + E_CONVERGE },
      cast(sim) {
        sim.state(st).eCastAt = sim.t;
      },
      recast: {
        window: E_WINDOW,
        cooldownOnRecast: true,
        // Irelia could act while the blades converge, but players wait for the stun (and mark)
        // before Bladesurge.
        lockout: () => E_CONVERGE,
        canRecast: (sim) => sim.t >= sim.state(st).eCastAt + E_RECAST_DELAY - 1e-9,
        cast(sim, rank) {
          sim.schedule(E_CONVERGE, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'E', 'E · Flawless Duet', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
            sim.applyCC('stun', E_STUN);
            markHit(sim);
            addFervor(sim);
          });
        },
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}, stun 0.75 s, marks Unsteady (recast places the second blade)`];
      },
    },
    // "After 0.4 s, Irelia fires blades that deal 125/200/275 (+100% AP) magic damage and mark
    // enemies Unsteady for 5 s, then form a wall for 2.5 s: enemies crossing it take the same
    // damage and are slowed by 90%."
    R: {
      slot: 'R',
      name: 'Vanguard’s Edge',
      icon: kitIcon('Irelia', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) * (ctx.opt<boolean>('rWall') ? 2 : 1) }),
        aoe: true,
        hits: (_rank, ctx) => (ctx.opt<boolean>('rWall') ? 2 : 1),
        cc: 1,
      },
      cast(sim, rank) {
        sim.schedule(R_CAST + R_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Vanguard’s Edge', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          markHit(sim);
          addFervor(sim);
          if (sim.opt<boolean>(ID, 'rWall'))
            sim.schedule(1, () => {
              if (!sim.target.targetable) return;
              sim.deal(hit(ID, 'R', 'R · Blade wall', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
              sim.applyCC('slow', 1.5);
            });
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}, marks Unsteady; again if the target crosses the wall`];
      },
    },
  },
};
