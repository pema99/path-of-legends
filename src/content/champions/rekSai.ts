/**
 * Rek'Sai — numbers from CommunityDragon game data (reference/kits/RekSai.json, 16.24),
 * mechanics from the League Wiki.
 *
 * Two forms share Q/W/E: Unburrowed (Queen's Wrath, Burrow, Furious Bite) and Burrowed (Prey
 * Seeker, Unburrow, Tunnel). Each form keeps its own Q/E cooldowns (saved as absolute ready
 * times while the other form is active, as in Jayce's kit). Burrowed, a basic attack command
 * triggers Unburrow first. Fury (0–100) is tracked per run: at 100, Furious Bite deals 120%
 * as true damage.
 */
import { attacksPerSecond, bonus, simState, type AbilityDef, type AnalyticContext, type AnalyticWindow, type ChampionKit, type Effect, type SimApi, type StatSheet } from '../../engine/types';
import { critFactor, uptime } from '../../engine/analytic';
import { fmt, rankValue } from '../util';
import { formIcon, hit, kitIcon } from './shared';

const ID = 'kit:RekSai';
type Form = 'up' | 'burrowed';

const FURY_MAX = 100;
const FURY_PER_HIT = 25; // attacks, and abilities other than Queen's Wrath

const Q_CD = [4, 3.5, 3, 2.5, 2];
const Q_RATIO = [0.3, 0.35, 0.4, 0.45, 0.5]; // bonus damage, total AD (game data: no base damage)
const Q_AS = 35;
const Q_DURATION = 3;
const Q_ATTACKS = 3;
const PQ_BASE = [50, 80, 110, 140, 170];
// The wiki gives a flat 10 s; game data BurrowedCooldown is 12–10 (wiki used, as for cooldowns).
const PQ_CD = 10;
const PQ_CAST = 0.125;
const W_CD = 4; // Burrow
const UNBURROW_CD = 1; // static
const UW_BASE = [30, 55, 80, 105, 130];
const UW_IMMUNITY = [10, 9, 8, 7, 6];
const UW_LOCK = 0.15;
const UW_KNOCKUP = 1;
const E_BASE = [70, 95, 120, 145, 170];
const E_RATIO = 0.6;
const E_MAX_FURY = 1.2;
const E_CAST = 0.25;
const TUNNEL_CD = [18, 17, 16, 15, 14];
const R_CD = [120, 100, 80];
const R_BASE = [150, 250, 350];
const R_PCT = [0.15, 0.2, 0.25]; // of the target's maximum health (since V25.15)
const R_CAST = 0.25;
const R_VANISH = 0.9;
const PREY = 'reksai.prey';
const PREY_DURATION = 5;
const Q_BUFF = 'reksai.queensWrath';

const bonusAd = (s: StatSheet) => bonus(s, 'ad');
const qBonus = (rank: number, s: StatSheet) => rankValue(Q_RATIO, rank) * s.total.ad;
const pqDamage = (rank: number, s: StatSheet) => rankValue(PQ_BASE, rank) + 0.25 * bonusAd(s) + 0.7 * s.total.ap;
const uwDamage = (rank: number, s: StatSheet) => rankValue(UW_BASE, rank) + 0.8 * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_RATIO * bonusAd(s);
const rBase = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + bonusAd(s);

const rekState = simState((sim) => ({
  form: (sim.opt<boolean>(ID, 'startBurrowed') && sim.rank('W') > 0 ? 'burrowed' : 'up') as Form,
  fury: Math.min(FURY_MAX, Math.max(0, sim.opt<number>(ID, 'startFury'))),
  /** Absolute times the inactive form's Q/E come off cooldown. */
  readyAt: { up: { Q: 0, E: 0 }, burrowed: { Q: 0, E: 0 } } as Record<Form, Record<'Q' | 'E', number>>,
  qLeft: 0,
  qUntil: -1,
  qCastId: 0,
  qUsedBy: -1,
  /** Unburrow can't hit the same target again until this time. */
  knockupImmuneUntil: -1,
}));
type St = ReturnType<typeof rekState.init>;

const gainFury = (st: St, n = FURY_PER_HIT) => {
  st.fury = Math.min(FURY_MAX, st.fury + n);
};

function setForm(sim: SimApi, st: St, to: Form) {
  if (st.form === to) return;
  for (const s of ['Q', 'E'] as const) {
    st.readyAt[st.form][s] = sim.t + sim.cooldownRemaining(s);
    sim.setCooldownRemaining(s, Math.max(0, st.readyAt[to][s] - sim.t));
  }
  st.form = to;
}

/** Burrow's cooldown (4 s, after haste): it starts when Rek'Sai surfaces (wiki). */
const burrowCooldown = (sim: SimApi) => (W_CD * 100) / (100 + sim.sheet.total.abilityHaste + sim.sheet.total.basicAbilityHaste);

/** Surface. With effects (W, or an attack command while Burrowed): knock-up and damage. */
function unburrow(sim: SimApi, st: St, rank: number, effects: boolean) {
  setForm(sim, st, 'up');
  sim.setCooldownRemaining('W', burrowCooldown(sim));
  if (!effects || !sim.target.targetable || sim.t < st.knockupImmuneUntil) return;
  st.knockupImmuneUntil = sim.t + rankValue(UW_IMMUNITY, rank);
  sim.deal(hit(ID, 'W', 'W · Unburrow', 'magic', uwDamage(rank, sim.sheet)));
  sim.applyCC('knockup', UW_KNOCKUP);
  gainFury(st);
}

function endQ(sim: SimApi, st: St) {
  st.qLeft = 0;
  sim.clearBuff(Q_BUFF);
}

const effect: Effect = {
  id: ID,
  name: "Rek'Sai",
  kind: 'kit',
  options: [
    {
      id: 'startBurrowed',
      label: 'Start the fight Burrowed',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Opens with Prey Seeker and Unburrow (knock-up).',
    },
    {
      id: 'reburrow',
      label: 'Burrow again mid-fight',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'Off: W is only used to Unburrow. On: the rotation re-Burrows for Prey Seeker and another Unburrow.',
    },
    {
      id: 'startFury',
      label: 'Fury at the start of the fight',
      type: 'number',
      default: 0,
      min: 0,
      max: FURY_MAX,
      step: 25,
      affects: ['damage'],
      help: 'Burrowed, Rek\'Sai consumes Fury to heal, so she usually starts a gank at 0.',
    },
  ],
  notes: [
    'Fury decay and the Burrowed heal are ignored; Furious Bite at max Fury does not consume Fury.',
    'Prey Seeker and Void Rush hit at the end of their cast (no travel time).',
  ],
  hooks: {
    onAttack(sim, h) {
      const st = sim.state(rekState);
      if (h.basic) {
        // An attack command while Burrowed triggers Unburrow first.
        if (st.form === 'burrowed') unburrow(sim, st, sim.rank('W'), true);
        if (st.qLeft > 0 && sim.t <= st.qUntil) {
          // Bonus damage to the primary target is ability damage; crits affect it.
          h.addOnHit(hit(ID, 'Q', "Q · Queen's Wrath", 'physical', qBonus(sim.rank('Q'), sim.sheet) * sim.critMultiplier()));
          st.qUsedBy = st.qCastId;
          if (--st.qLeft === 0) endQ(sim, st);
          else {
            st.qUntil = sim.t + Q_DURATION;
            sim.setBuff(Q_BUFF, [{ stat: 'attackSpeed', op: 'add', value: Q_AS, kind: 'buff', source: "Queen's Wrath" }], Q_DURATION);
          }
        }
      }
      gainFury(st);
    },
    onDamage(sim, dealt) {
      // Any of Rek'Sai's damage marks the target as Prey for Void Rush.
      if (dealt.final > 0) sim.target.setDebuff(PREY, PREY_DURATION);
    },
  },
};

/** One form's version of Q or E. */
interface FormSpell {
  name: string;
  cooldown(rank: number): number;
  lockout: number;
  canCast?(sim: SimApi, st: St): boolean;
  cast(sim: SimApi, rank: number, st: St): void;
  describe(rank: number, sheet: StatSheet): string;
}

function formAbility(slot: 'Q' | 'E', up: FormSpell, burrowed: FormSpell): AbilityDef {
  const of = (st: St) => (st.form === 'up' ? up : burrowed);
  const current = (sim?: SimApi) => (sim ? of(sim.state(rekState)) : up);
  const icon = kitIcon('RekSai', slot);
  return {
    slot,
    name: `${up.name} / ${burrowed.name}`,
    icon,
    forms: [
      { name: up.name, icon },
      { name: burrowed.name, icon: formIcon('RekSai', `RekSai_${slot}2`) },
    ],
    maxRank: 5,
    targetsEnemy: true,
    cooldown: (rank, _s, sim) => current(sim).cooldown(rank),
    lockout: (_r, _s, sim) => current(sim).lockout,
    canCast(sim) {
      const st = sim.state(rekState);
      return of(st).canCast?.(sim, st) ?? true;
    },
    cast(sim, rank) {
      const st = sim.state(rekState);
      of(st).cast(sim, rank, st);
    },
    describe(rank, sheet) {
      return [`${up.describe(rank, sheet)} (cooldown ${fmt(up.cooldown(rank), 1)} s)`, `Burrowed · ${burrowed.describe(rank, sheet)}`];
    },
  };
}

const furiousBite: FormSpell = {
  name: 'Furious Bite',
  cooldown: () => 6,
  lockout: E_CAST,
  cast(sim, rank, st) {
    sim.schedule(E_CAST, () => {
      if (!sim.target.targetable) return;
      const full = st.fury >= FURY_MAX;
      const raw = eDamage(rank, sim.sheet) * (full ? E_MAX_FURY : 1);
      sim.deal(hit(ID, 'E', full ? 'E · Furious Bite (max Fury)' : 'E · Furious Bite', full ? 'true' : 'physical', raw));
      gainFury(st);
    });
  },
  describe: (rank, sheet) =>
    `Furious Bite: ${fmt(eDamage(rank, sheet))} physical; at max Fury ${fmt(eDamage(rank, sheet) * E_MAX_FURY)} true`,
};

export const rekSai: ChampionKit = {
  key: 'RekSai',
  effect,
  passive: {
    name: "Fury of the Xer'Sai",
    icon: kitIcon('RekSai', 'P'),
    describe() {
      return [
        `Attacks and ability hits (except Queen's Wrath) generate ${FURY_PER_HIT} Fury. At ${FURY_MAX} Fury, Furious Bite deals true damage.`,
        'Burrowed, Rek\'Sai consumes Fury to heal.',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // Burrowed gank: Prey Seeker, Unburrow, Queen's Wrath attacks, Furious Bite at max Fury, Void Rush.
  defaultCombo: ['Q', 'W', 'AA', 'Q', 'AA', 'AA', 'E', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    Q: formAbility(
      'Q',
      // Queen's Wrath: "Rek'Sai's next 3 basic attacks within 3 s gain 35% attack speed and deal
      // 30–50% AD bonus physical damage to the target and nearby enemies. Resets the attack timer."
      {
        name: "Queen's Wrath",
        cooldown: (rank) => rankValue(Q_CD, rank),
        lockout: 0,
        cast(sim, rank, st) {
          st.qLeft = Q_ATTACKS;
          st.qUntil = sim.t + Q_DURATION;
          const id = ++st.qCastId;
          sim.setBuff(Q_BUFF, [{ stat: 'attackSpeed', op: 'add', value: Q_AS, kind: 'buff', source: "Queen's Wrath" }], Q_DURATION);
          sim.resetAttack();
          // No attack follows (combo of Q alone, analytical mode): count one empowered hit.
          sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
            if (st.qCastId !== id || st.qUsedBy === id || !sim.target.targetable) return;
            st.qUsedBy = id;
            if (--st.qLeft <= 0) endQ(sim, st);
            sim.deal(hit(ID, 'Q', "Q · Queen's Wrath", 'physical', qBonus(rank, sim.sheet)));
          });
        },
        describe: (rank, sheet) =>
          `Queen's Wrath: 3 attacks +${fmt(qBonus(rank, sheet))} physical each, +${Q_AS}% attack speed`,
      },
      // Prey Seeker: "fires a void bolt dealing 50–170 (+25% bonus AD) (+70% AP) magic damage to
      // enemies near the first enemy hit."
      {
        name: 'Prey Seeker',
        cooldown: () => PQ_CD,
        lockout: PQ_CAST,
        cast(sim, rank, st) {
          sim.schedule(PQ_CAST, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'Q', 'Q · Prey Seeker', 'magic', pqDamage(rank, sim.sheet), ['ability', 'aoe']));
            gainFury(st);
          });
        },
        describe: (rank, sheet) => `Prey Seeker: ${fmt(pqDamage(rank, sheet))} magic (cooldown ${PQ_CD} s)`,
      },
    ),
    // Burrow: "Rek'Sai burrows; she can't attack." Unburrow: "deals 30–130 (+80% AP) magic damage
    // and knocks up for 1 s; the same target can't be hit again for 10–6 s. Triggers on an attack
    // command." Burrow cooldown 4 s; Unburrow 1 s (static).
    W: {
      slot: 'W',
      name: 'Burrow / Unburrow',
      icon: kitIcon('RekSai', 'W'),
      forms: [
        { name: 'Burrow', icon: kitIcon('RekSai', 'W') },
        { name: 'Unburrow', icon: formIcon('RekSai', 'RekSai_W2') },
      ],
      maxRank: 5,
      // Burrow needs no target; Unburrow checks for one itself.
      targetsEnemy: false,
      // Neither Burrow nor Unburrow counts as an ability cast (no Spellblade, no on-cast effects).
      isCast: false,
      cooldown: () => W_CD,
      lockout: (_r, _s, sim) => (sim && sim.state(rekState).form === 'burrowed' ? UW_LOCK : 0),
      canCast(sim) {
        return sim.state(rekState).form === 'burrowed' || sim.opt<boolean>(ID, 'reburrow');
      },
      cast(sim, rank) {
        const st = sim.state(rekState);
        if (st.form === 'burrowed') {
          unburrow(sim, st, rank, true);
          return;
        }
        endQ(sim, st);
        setForm(sim, st, 'burrowed');
        sim.setCooldownRemaining('W', UNBURROW_CD);
      },
      describe(rank, sheet) {
        return [
          `Unburrow: ${fmt(uwDamage(rank, sheet))} magic, knock-up ${UW_KNOCKUP} s (same target again after ${rankValue(UW_IMMUNITY, rank)} s)`,
        ];
      },
    },
    E: formAbility('E', furiousBite, {
      // Tunnel deals no damage. Forced while Burrowed (analytical mode), Rek'Sai surfaces and bites.
      name: 'Tunnel',
      cooldown: (rank) => rankValue(TUNNEL_CD, rank),
      lockout: E_CAST,
      canCast: () => false,
      cast(sim, rank, st) {
        unburrow(sim, st, sim.rank('W'), false);
        furiousBite.cast(sim, rank, st);
      },
      describe: () => 'Tunnel: dash and tunnel (no damage)',
    }),
    // "Passive: damaging an enemy champion marks it as Prey for 5 s. Active: Rek'Sai vanishes, then
    // after 0.9 s pounces on a marked target for 150/250/350 (+100% bonus AD) (+15/20/25% of its
    // maximum health) physical damage." Cast while Burrowed, she surfaces without Unburrow's effects.
    R: {
      slot: 'R',
      name: 'Void Rush',
      icon: kitIcon('RekSai', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST + R_VANISH,
      canCast: (sim) => sim.target.hasDebuff(PREY),
      cast(sim, rank) {
        const st = sim.state(rekState);
        sim.schedule(R_CAST, () => {
          if (st.form === 'burrowed') unburrow(sim, st, sim.rank('W'), false);
        });
        sim.schedule(R_CAST + R_VANISH, () => {
          sim.dash();
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Void Rush', 'physical', rBase(rank, sim.sheet) + rankValue(R_PCT, rank) * sim.target.maxHp));
        });
      },
      describe(rank, sheet, target) {
        const raw = rBase(rank, sheet) + rankValue(R_PCT, rank) * target.maxHealth;
        return [
          `${fmt(rBase(rank, sheet))} + ${fmt(rankValue(R_PCT, rank) * 100)}% max health = ${fmt(raw)} physical`,
          'Requires a target damaged in the last 5 s.',
        ];
      },
    },
  },
};

/** Whether Rek'Sai is still burrowed at t in a combo: until Unburrow (casts at the same moment come first), her first attack, or Void Rush. */
function burrowedAt(ctx: AnalyticContext, w: AnalyticWindow, t: number) {
  if (!ctx.opt<boolean>('startBurrowed') || ctx.rank('W') <= 0) return false;
  return t <= (w.castTimes?.W?.[0] ?? Infinity) && t <= (w.autoTimes?.[0] ?? Infinity) && t < (w.castTimes?.R?.[0] ?? Infinity) + R_CAST;
}
const surfaces = (ctx: AnalyticContext) => ctx.opt<boolean>('startBurrowed') && ctx.rank('W') > 0;

/** Q casts: Prey Seeker while still burrowed, then Queen's Wrath, with the attacks it empowers per cast. */
function qSplit(ctx: AnalyticContext, w: AnalyticWindow) {
  const qs = w.castTimes?.Q;
  if (!qs) {
    const n = w.castsBySlot.Q ?? 0;
    return { prey: 0, wrath: 1, hits: n > 0 ? Math.min(Q_ATTACKS, Math.max(1, w.autos / n)) : 1, wraths: n };
  }
  const autos = w.autoTimes ?? [];
  let prey = 0;
  let wraths = 0;
  let hits = 0;
  qs.forEach((t, i) => {
    if (burrowedAt(ctx, w, t)) return void prey++;
    wraths++;
    const end = Math.min(qs[i + 1] ?? Infinity, t + Q_DURATION);
    hits += Math.max(1, Math.min(Q_ATTACKS, autos.filter((a) => a >= t && a < end).length));
  });
  const n = Math.max(1, qs.length);
  return { prey: prey / n, wrath: wraths / n, hits: wraths ? hits / wraths : 0, wraths };
}

/** Share of Furious Bites at max Fury (25 per attack and per ability hit; it doesn't decay or get spent). */
function fullFury(ctx: AnalyticContext, w: AnalyticWindow) {
  const es = w.castTimes?.E;
  if (!es) return 1;
  const start = Math.min(FURY_MAX, Math.max(0, ctx.opt<number>('startFury')));
  const up = Math.min(w.castTimes?.W?.[0] ?? Infinity, w.autoTimes?.[0] ?? Infinity);
  const before = (t: number) => {
    const hits =
      (w.autoTimes ?? []).filter((a) => a < t).length +
      es.filter((e) => e < t).length +
      (w.castTimes?.Q ?? []).filter((q) => q < t && burrowedAt(ctx, w, q)).length +
      (surfaces(ctx) && up < t ? 1 : 0);
    return start + FURY_PER_HIT * hits >= FURY_MAX;
  };
  return es.filter(before).length / Math.max(1, es.length);
}

effect.analytic = {
  // Unburrowing from the start (once a fight: nothing in steady state), and Queen's Wrath's attack speed.
  damage: (ctx, w) => {
    const n = w.fresh && ctx.opt<boolean>('startBurrowed') && ctx.rank('W') > 0 ? 1 : 0;
    return [{ source: 'W · Unburrow', magic: n * uwDamage(ctx.rank('W'), ctx.sheet) }];
  },
  adjust: (ctx, w) => {
    if (w.fresh && ctx.opt<boolean>('startBurrowed') && ctx.rank('W') > 0) {
      w.cc += 1;
      w.immobilizes += 1;
    }
  },
  stats: (ctx, w) => {
    if (ctx.rank('Q') <= 0) return [];
    // Recast before its three attacks are used, it stays up.
    const lasts = Math.min(Q_DURATION, Q_ATTACKS / attacksPerSecond(ctx.sheet));
    const n = qSplit(ctx, w).wraths;
    const up = w.fresh ? uptime(n, w, lasts) : Math.min(1, (n * lasts) / Math.max(1e-9, w.duration));
    return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: Q_AS * up, kind: 'buff', source: "Queen's Wrath" }] : [];
  },
};
rekSai.abilities.Q.analytic = {
  damage: (rank, ctx, w) => {
    const q = qSplit(ctx, w);
    return [
      { source: 'Q · Prey Seeker', magic: q.prey * pqDamage(rank, ctx.sheet), aoe: true },
      { source: "Q · Queen's Wrath", physical: q.wrath * q.hits * qBonus(rank, ctx.sheet) * critFactor(ctx.sheet) },
    ];
  },
  lockout: () => 0,
  // Each form keeps its own cooldown.
  charges: 2,
  presses: 1,
  // It resets the attack timer, but comes up every two or three attacks: about half a reset.
  resets: 0.5,
};
rekSai.abilities.W.analytic = {
  damage: () => ({}),
  hits: 0,
  lockout: () => 0,
  // Only surfacing, unless reburrowing is on.
  period: (_rank, ctx, cd) => (ctx.opt<boolean>('reburrow') ? cd : 1e9),
};
rekSai.abilities.E.analytic = {
  damage: (rank, ctx, w) => {
    const f = fullFury(ctx, w);
    const d = eDamage(rank, ctx.sheet);
    return [
      { source: 'E · Furious Bite', physical: (1 - f) * d },
      { source: 'E · Furious Bite (max Fury)', true: f * E_MAX_FURY * d },
    ];
  },
  presses: 1,
};
rekSai.abilities.R.analytic = {
  damage: (rank, ctx) => ({ physical: rBase(rank, ctx.sheet) + rankValue(R_PCT, rank) * ctx.target.maxHealth }),
  dash: 1,
};
