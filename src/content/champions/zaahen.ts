/**
 * Zaahen — numbers from CommunityDragon game data (reference/kits/Zaahen.json, 16.24), mechanics
 * from the League Wiki (Template:Data_Zaahen/*).
 */
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Zaahen';

// Cultivation of War
const P_MAX = 12;
const P_DURATION = 5;
const P_BUFF = 'zaahen.determination';
const P_REVIVE = [0.3, 0.45, 0.6, 0.75]; // levels 1 / 6 / 11 / 16

// The Darkin Glaive
const Q_CD = [8, 7.5, 7, 6.5, 6];
const Q1_BASE = [15, 30, 45, 60, 75];
const Q2_BASE = [30, 60, 90, 120, 150];
const Q_RATIO = [0.2, 0.25, 0.3, 0.35, 0.4]; // QCoeff, of bonus AD
const Q_WINDOW = 4;
const Q_RECAST_DELAY = 1.5;
const Q_KNOCKUP = 0.75;

// Dreaded Return
const W_CD = [14, 13.5, 13, 12.5, 12];
const W_BASE1 = [40, 60, 80, 100, 120];
const W_BASE2 = [30, 50, 70, 90, 110];
const W_CAST = 0.5;
const W_OUT = 850 / 2900; // the glaive reaches max range, then pulls

// Aureate Rush
const E_CD = [10, 9.5, 9, 8.5, 8];
const E_BASE = [40, 60, 80, 100, 120];
const E_SWEET = 1.5; // SweetSpotDamageMod
const E_PCT = [0.04, 0.045, 0.05, 0.055, 0.06];
const E_DASH = 350 / 900;

// Grim Deliverance
const R_CD = [110, 95, 80];
const R_BASE = [250, 400, 550];
const R_ARMOR_PEN = [10, 20, 30];
const R_LOCKOUT = 0.5 + 600 / 2800 + 0.6; // cast time + dash + slam delay

/** Bonus AD per Determination stack, as a fraction of AD: 1.5% → 2.8% over levels 1–18. */
export const determinationPerStack = (level: number) => byLevel(1.5, 2.8, level) / 100;
/** Total AD multiplier at `stacks` stacks (doubled at 12). */
export const determinationMult = (level: number, stacks: number) =>
  1 + determinationPerStack(level) * stacks * (stacks >= P_MAX ? 2 : 1);

const revivePct = (level: number) => P_REVIVE[level >= 16 ? 3 : level >= 11 ? 2 : level >= 6 ? 1 : 0];

const q1Bonus = (rank: number, sheet: StatSheet) => rankValue(Q1_BASE, rank) + rankValue(Q_RATIO, rank) * bonus(sheet, 'ad');
const q2Bonus = (rank: number, sheet: StatSheet) => rankValue(Q2_BASE, rank) + rankValue(Q_RATIO, rank) * bonus(sheet, 'ad');
const eDamage = (rank: number, sheet: StatSheet, sweet: boolean) =>
  (rankValue(E_BASE, rank) + 0.5 * bonus(sheet, 'ad')) * (sweet ? E_SWEET : 1);
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + 2 * bonus(sheet, 'ad');

/**
 * Determination stacks; the pending empowered attack ('q1' / 'q2', with its cast time); when the
 * recast opens (1.5 s after the first empowered attack) and closes.
 */
const st = simState((sim) => ({
  stacks: 0,
  start: sim.opt<number>(ID, 'startStacks'),
  pending: '' as '' | 'q1' | 'q2',
  pendingAt: -1,
  q2From: Infinity,
  q2Until: -1,
}));

function addStacks(sim: SimApi, n: number) {
  const s = sim.state(st);
  // Stacks expire together 5 s after the last refresh (in game they then fall off gradually).
  if (!sim.hasBuff(P_BUFF)) s.stacks = 0;
  s.stacks = Math.min(P_MAX, s.stacks + n);
  const mult = determinationMult(sim.level, s.stacks);
  sim.setBuff(P_BUFF, [{ stat: 'ad', op: 'mul', value: mult, kind: 'buff', source: 'Determination' }], P_DURATION);
}

/** The first-cast attack heals 5–9% of Zaahen's max health (on-attack). */
const qHeal = (sim: SimApi, rank: number) =>
  heal(sim, 'Zaahen', 'Q', 'Q · The Darkin Glaive', [0.05, 0.06, 0.07, 0.08, 0.09][rank - 1] * sim.sheet.total.health);

/** Second strike of the first-cast attack: 50% AD (crits) + half the bonus, applies on-hit. */
function secondStrike(sim: SimApi, rank: number) {
  sim.schedule(0, () => {
    if (!sim.target.targetable) return;
    const raw = 0.5 * sim.sheet.total.ad * sim.critMultiplier() + q1Bonus(rank, sim.sheet) / 2;
    sim.strike(hit(ID, 'Q', 'Q · The Darkin Glaive', 'physical', raw, ['basic', 'ability']), { isAttack: false });
  });
}

/** If no attack consumes the empowerment, count its bonus damage anyway (combos without AA, analytical mode). */
function fallback(sim: SimApi, rank: number, kind: 'q1' | 'q2') {
  const s = sim.state(st);
  const castAt = sim.t;
  sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
    if (s.pending !== kind || s.pendingAt !== castAt) return;
    s.pending = '';
    if (!sim.target.targetable) return;
    if (kind === 'q1') {
      sim.deal(hit(ID, 'Q', 'Q · The Darkin Glaive', 'physical', q1Bonus(rank, sim.sheet), ['basic', 'ability']));
      qHeal(sim, rank);
      addStacks(sim, 1);
      s.q2From = sim.t + Q_RECAST_DELAY;
      s.q2Until = s.q2From + Q_WINDOW;
    } else {
      sim.deal(hit(ID, 'Q', 'Q · The Darkin Glaive (recast)', 'physical', q2Bonus(rank, sim.sheet), ['basic', 'ability']));
      sim.applyCC('knockup', Q_KNOCKUP);
      addStacks(sim, 1);
    }
  });
}

/**
 * Determination along a combo: attacks add a stack, The Darkin Glaive's first attack two, Dreaded
 * Return two, Aureate Rush and Grim Deliverance one (up to 12, 5 s). Its AD multiplier averaged over
 * the window; full stacks in a rotation.
 */
function determination(ctx: AnalyticContext, w: AnalyticWindow) {
  if (!w.castTimes) return determinationMult(ctx.level, P_MAX);
  const ev: { t: number; n: number }[] = (w.autoTimes ?? []).map((t) => ({ t, n: 1 }));
  (w.castTimes.Q ?? []).forEach((t, i) => i % 2 === 0 && ev.push({ t, n: 1 }));
  for (const t of w.castTimes.W ?? []) ev.push({ t: t + W_CAST + W_OUT / 2, n: 1 }, { t: t + W_CAST + W_OUT, n: 1 });
  for (const t of w.castTimes.E ?? []) ev.push({ t: t + E_DASH, n: 1 });
  for (const t of w.castTimes.R ?? []) ev.push({ t: t + R_LOCKOUT, n: 1 });
  ev.sort((a, b) => a.t - b.t);
  let stacks = Math.min(P_MAX, Math.max(0, ctx.opt<number>('startStacks')));
  let until = stacks > 0 ? P_DURATION : -1;
  let last = 0;
  let area = 0;
  for (const e of ev) {
    area += (e.t <= until ? determinationMult(ctx.level, stacks) : 1) * (e.t - last);
    last = e.t;
    if (e.t > until) stacks = 0;
    stacks = Math.min(P_MAX, stacks + e.n);
    until = e.t + P_DURATION;
  }
  area += determinationMult(ctx.level, stacks) * Math.max(0, Math.min(w.duration, until) - last) + Math.max(0, w.duration - Math.max(last, until));
  return w.duration > 0 ? area / w.duration : 1;
}

const effect: Effect = {
  id: ID,
  name: 'Zaahen',
  kind: 'kit',
  analytic: {
    stats: (ctx, w) => {
      const m = determination(ctx, w);
      return m > 1 ? [{ stat: 'ad', op: 'mul', value: m, kind: 'buff', source: 'Determination' }] : [];
    },
  },
  options: [
    {
      id: 'startStacks',
      label: 'Determination stacks at the start of the fight',
      type: 'number',
      default: 0,
      min: 0,
      max: P_MAX,
      step: 1,
      affects: ['damage'],
    },
    {
      id: 'eSweetSpot',
      label: 'Aureate Rush hits with the outer edge',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: '+50% physical damage and 4–6% of the target’s max health as magic damage.',
    },
    {
      id: 'revive',
      label: 'Cultivation of War resurrection in eHP',
      type: 'boolean',
      default: false,
      affects: ['ehp'],
      help: 'At 12 stacks, lethal damage instead restores 30–75% (by level) of max health. Counted as extra health.',
    },
  ],
  notes: [
    'Determination stacks expire all at once 5 s after the last refresh (in game: gradually).',
    'The Darkin Glaive’s recast cooldown starts when it is recast, not when its attack lands.',
  ],
  modifiers(ctx) {
    const r = ctx.rank('R');
    return r > 0 ? [{ stat: 'armorPenPct', op: 'add', value: rankValue(R_ARMOR_PEN, r), kind: 'kit', source: 'Grim Deliverance' }] : [];
  },
  hooks: {
    init(sim) {
      const s = sim.state(st);
      if (s.start > 0) {
        const mult = determinationMult(sim.level, Math.min(P_MAX, s.start));
        s.stacks = Math.min(P_MAX, s.start);
        sim.setBuff(P_BUFF, [{ stat: 'ad', op: 'mul', value: mult, kind: 'buff', source: 'Determination' }], P_DURATION);
      }
    },
    onAttack(sim, h) {
      if (!h.basic) return; // sim.strike (the glaive's second strike) adds its stack itself
      const s = sim.state(st);
      const rank = sim.rank('Q');
      if (s.pending === 'q1') {
        // "He strikes the target twice": each strike is 50% AD (+ half the bonus), applies on-hit
        // and can crit; one crit roll for both (same expected value).
        s.pending = '';
        h.basic.multiplier = 0.5;
        h.basic.flat += q1Bonus(rank, sim.sheet) / 2;
        h.basic.source = 'Q · The Darkin Glaive';
        secondStrike(sim, rank);
        qHeal(sim, rank);
        addStacks(sim, 2);
        s.q2From = sim.t + Q_RECAST_DELAY;
        s.q2Until = s.q2From + Q_WINDOW;
        return;
      }
      if (s.pending === 'q2') {
        s.pending = '';
        h.basic.flat += q2Bonus(rank, sim.sheet);
        h.basic.source = 'Q · The Darkin Glaive (recast)';
        sim.applyCC('knockup', Q_KNOCKUP);
      }
      addStacks(sim, 1);
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('revive')) return undefined;
    const pct = revivePct(ctx.sheet.level);
    return { healthPoolMultiplier: pct, describe: () => [`Resurrection: +${fmt(pct * 100)}% of max health`] };
  },
};

export const zaahen: ChampionKit = {
  key: 'Zaahen',
  effect,
  passive: {
    name: 'Cultivation of War',
    icon: kitIcon('Zaahen', 'P'),
    describe(sheet, level) {
      const per = determinationPerStack(level) * 100;
      return [
        `Each attack or ability hit on a champion: +1 Determination (5 s, up to 12): +${fmt(per, 2)}% AD per stack, doubled at 12 (+${fmt(per * 24, 1)}%).`,
        `At 12 stacks, lethal damage triggers a 4 s resurrection restoring ${fmt(revivePct(level) * 100)}% max health (${fmt(revivePct(level) * sheet.total.health)}).`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'Q', 'AA', 'W', 'AA', 'Q', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Next attack within 4 s strikes twice, dealing 15–75 (+100% AD) (+20–40% bonus AD) total
    // physical damage; each strike applies on-hit and can crit. After 1.5 s, recast within 4 s: next
    // attack deals 30–150 (+20–40% bonus AD) bonus physical damage and knocks up for 0.75 s.
    // Both casts reset the attack timer." Cooldown 8–6 s, post-effect.
    Q: {
      slot: 'Q',
      name: 'The Darkin Glaive',
      icon: kitIcon('Zaahen', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0,
      analytic: {
        // A use: the first attack (split in two strikes) and the recast's attack, each with bonus damage.
        damage: (rank, ctx) => [
          { source: 'Q · The Darkin Glaive', physical: q1Bonus(rank, ctx.sheet), basic: true },
          { source: 'Q · The Darkin Glaive (recast)', physical: q2Bonus(rank, ctx.sheet), basic: true },
        ],
        attacks: 1,
        cc: 1,
        immobilize: 1,
        cycleExtra: () => Q_RECAST_DELAY,
        restore: (rank, ctx) => [{ type: 'heal', amount: [0.05, 0.06, 0.07, 0.08, 0.09][rank - 1] * ctx.sheet.total.health }],
      },
      cast(sim, rank) {
        const s = sim.state(st);
        s.pending = 'q1';
        s.pendingAt = sim.t;
        s.q2From = Infinity;
        sim.resetAttack();
        fallback(sim, rank, 'q1');
      },
      recast: {
        window: Q_WINDOW + Q_RECAST_DELAY + Q_WINDOW,
        cooldownOnRecast: true,
        canRecast: (sim) => sim.t >= sim.state(st).q2From - 1e-9 && sim.t <= sim.state(st).q2Until,
        cast(sim, rank) {
          const s = sim.state(st);
          // Analytical mode recasts right away: the first cast's bonus still counts.
          if (s.pending === 'q1' && sim.target.targetable) {
            sim.deal(hit(ID, 'Q', 'Q · The Darkin Glaive', 'physical', q1Bonus(rank, sim.sheet), ['basic', 'ability']));
            qHeal(sim, rank);
          }
          s.pending = 'q2';
          s.pendingAt = sim.t;
          s.q2From = Infinity;
          sim.resetAttack();
          fallback(sim, rank, 'q2');
        },
      },
      describe(rank, sheet) {
        return [
          `Next attack strikes twice: ${fmt(sheet.total.ad)} (100% AD, can crit) + ${fmt(q1Bonus(rank, sheet))} physical`,
          `Recast: next attack +${fmt(q2Bonus(rank, sheet))} physical and a 0.75 s knock-up`,
        ];
      },
    },
    // "Extends his glaive: 40–120 (+50% bonus AD) physical damage; at max range, 30–110 (+30% bonus AD)
    // physical damage, 0.25 s stun and a pull." Cast time 0.5 s.
    W: {
      slot: 'W',
      name: 'Dreaded Return',
      icon: kitIcon('Zaahen', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'W · Dreaded Return', physical: rankValue(W_BASE1, rank) + 0.5 * bonus(ctx.sheet, 'ad'), aoe: true },
          { source: 'W · Dreaded Return (return)', physical: rankValue(W_BASE2, rank) + 0.3 * bonus(ctx.sheet, 'ad'), aoe: true },
        ],
        hits: 2,
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        sim.schedule(W_CAST + W_OUT / 2, () => {
          if (!sim.target.targetable) return;
          const raw = rankValue(W_BASE1, rank) + 0.5 * bonus(sim.sheet, 'ad');
          sim.deal(hit(ID, 'W', 'W · Dreaded Return', 'physical', raw, ['ability', 'aoe']));
          addStacks(sim, 1);
        });
        sim.schedule(W_CAST + W_OUT, () => {
          if (!sim.target.targetable) return;
          const raw = rankValue(W_BASE2, rank) + 0.3 * bonus(sim.sheet, 'ad');
          sim.deal(hit(ID, 'W', 'W · Dreaded Return (return)', 'physical', raw, ['ability', 'aoe']));
          sim.applyCC('stun', 0.25);
          addStacks(sim, 1);
        });
      },
      describe(rank, sheet) {
        const a = rankValue(W_BASE1, rank) + 0.5 * bonus(sheet, 'ad');
        const b = rankValue(W_BASE2, rank) + 0.3 * bonus(sheet, 'ad');
        return [`Physical damage: ${fmt(a)} + ${fmt(b)} on the pull = ${fmt(a + b)}`];
      },
    },
    // "Dashes to a location, then deals 40–120 (+50% bonus AD) physical damage around him. The outer
    // edge deals 50% increased physical damage and 4–6% of max health bonus magic damage."
    E: {
      slot: 'E',
      name: 'Aureate Rush',
      icon: kitIcon('Zaahen', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      // No attacks while dashing; The Darkin Glaive stays castable (wiki).
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => {
          const sweet = ctx.opt<boolean>('eSweetSpot');
          return [
            { source: 'E · Aureate Rush', physical: eDamage(rank, ctx.sheet, sweet), aoe: true },
            { source: 'E · Aureate Rush (edge)', magic: sweet ? rankValue(E_PCT, rank) * ctx.target.maxHealth : 0, aoe: true },
          ];
        },
        dash: 1,
        lockout: () => E_DASH,
      },
      cast(sim, rank) {
        sim.dash();
        sim.blockAttacks(E_DASH);
        sim.schedule(E_DASH, () => {
          if (!sim.target.targetable) return;
          const sweet = sim.opt<boolean>(ID, 'eSweetSpot');
          sim.deal(hit(ID, 'E', 'E · Aureate Rush', 'physical', eDamage(rank, sim.sheet, sweet), ['ability', 'aoe']));
          if (sweet)
            sim.deal(hit(ID, 'E', 'E · Aureate Rush (edge)', 'magic', rankValue(E_PCT, rank) * sim.target.maxHp, ['ability', 'aoe']));
          addStacks(sim, 1);
        });
      },
      describe(rank, sheet, target) {
        return [
          `Physical damage: ${fmt(eDamage(rank, sheet, false))}`,
          `Outer edge: ${fmt(eDamage(rank, sheet, true))} physical + ${fmt(rankValue(E_PCT, rank) * 100, 1)}% max health (${fmt(rankValue(E_PCT, rank) * target.maxHealth)}) magic`,
        ];
      },
    },
    // "Passive: 10/20/30% armor penetration. Active: rises, dashes and after 0.6 s slams for
    // 250/400/550 (+200% bonus AD) physical damage. 50% damage reduction and unable to act throughout."
    R: {
      slot: 'R',
      name: 'Grim Deliverance',
      icon: kitIcon('Zaahen', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_LOCKOUT,
      analytic: {
        damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet) }),
        aoe: true,
        dash: 1,
        restore: (rank, ctx) => [{ type: 'heal', amount: 0.33 * rDamage(rank, ctx.sheet) }],
      },
      cast(sim, rank) {
        sim.schedule(0.5, () => sim.dash());
        sim.schedule(R_LOCKOUT, () => {
          if (!sim.target.targetable) return;
          const raw = rDamage(rank, sim.sheet);
          sim.deal(hit(ID, 'R', 'R · Grim Deliverance', 'physical', raw, ['ability', 'aoe']));
          // Heals 33% of the damage numbers (not the damage dealt) per champion hit.
          heal(sim, 'Zaahen', 'R', 'R · Grim Deliverance', 0.33 * raw);
          addStacks(sim, 1);
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(rDamage(rank, sheet))}`,
          `Passive: ${fmt(rankValue(R_ARMOR_PEN, rank))}% armor penetration`,
        ];
      },
    },
  },
};
