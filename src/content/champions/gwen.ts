/**
 * Gwen — numbers from CommunityDragon game data (reference/kits/Gwen.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Gwen';

// A Thousand Cuts: 1% (+0.6% per 100 AP) of the target's max health.
const P_BASE = 0.01;
const P_AP = 0.006;

const Q_CD = [6.5, 5.75, 5, 4.25, 3.5];
const Q_CAST = 0.5;
const Q_FINAL = [60, 85, 110, 135, 160];
const Q_MINI = [10, 14, 18, 22, 26];
const Q_MAX_STACKS = 4;
const Q_STACK_DURATION = 6;
const Q_TRUE = 0.5;
/** Snip times: the first mini snip at 0.13 s, the stack snips at 0.23–0.45 s, the final at the end. */
const Q_FIRST_SNIP = 0.13;
const Q_STACK_SNIPS = [0.23, 0.35, 0.4, 0.45];

const W_CD = [22, 21, 20, 19, 18];
const W_RESISTS = [22, 24, 26, 28, 30];

const E_CD = [13, 12.5, 12, 11.5, 11];
const E_AS = [30, 42.5, 55, 67.5, 80];
const E_REFUND = [0.25, 0.35, 0.45, 0.55, 0.65];
const E_DURATION = 4;
const E_DASH = 350 / 800; // DashRange / DashSpeed
const E_BUFF = 'gwen.e';

const R_BASE = [30, 50, 70];
const R_CD = [120, 100, 80];
const R_CAST = 0.25;
const R_RECAST_CAST = 0.5;
const R_GAP = 1; // static cooldown between casts
const R_WINDOW = 8;
const R_NEEDLES = [1, 3, 5];

export const thousandCuts = (sheet: StatSheet, maxHp: number) => (P_BASE + (P_AP * sheet.total.ap) / 100) * maxHp;
const qMini = (rank: number, s: StatSheet) => rankValue(Q_MINI, rank) + 0.05 * s.total.ap;
const qFinal = (rank: number, s: StatSheet) => rankValue(Q_FINAL, rank) + 0.35 * s.total.ap;
const eOnHit = (s: StatSheet) => 15 + 0.2 * s.total.ap;
const rNeedle = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + 0.1 * s.total.ap;

/** Snippy stacks (on Gwen), Skip 'n Slash window and refund, Needlework timing. */
const st = simState((sim) => ({
  // Mid-combat (analytical) runs: in a long fight Gwen attacks enough between Snip Snips to stack fully.
  qStacks: sim.t > 0 ? Q_MAX_STACKS : Math.min(Q_MAX_STACKS, Math.max(0, Math.round(sim.opt<number>(ID, 'qStartStacks')))),
  qStacksUntil: Infinity,
  eUntil: -1,
  eRefund: false,
  rAt: -Infinity,
}));

const passiveHit = (sim: SimApi, slot: string, source: string, tags: ('ability' | 'onHit')[]) =>
  sim.deal(hit(ID, slot, source, 'magic', thousandCuts(sim.sheet, sim.target.maxHp), tags));

/** One snip: in the center, half its damage is true damage and A Thousand Cuts applies. */
function snip(sim: SimApi, raw: number, final: boolean) {
  if (!sim.target.targetable) return;
  const label = final ? 'Q · Snip Snip! (final)' : 'Q · Snip Snip!';
  if (!sim.opt<boolean>(ID, 'qCenter')) {
    sim.deal(hit(ID, 'Q', label, 'magic', raw, ['ability', 'aoe']));
    return;
  }
  sim.deal(hit(ID, 'Q', label, 'magic', raw * (1 - Q_TRUE), ['ability', 'aoe']));
  sim.deal(hit(ID, 'Q', `${label} true`, 'true', raw * Q_TRUE, ['ability', 'aoe']));
  passiveHit(sim, 'Q', 'Q · A Thousand Cuts', ['ability']);
}

/** One Needlework cast: 1 / 3 / 5 needles, each applying A Thousand Cuts. */
function needles(sim: SimApi, rank: number, cast: number) {
  if (!sim.target.targetable) return;
  const n = R_NEEDLES[cast - 1];
  for (let i = 0; i < n; i++) {
    sim.deal(hit(ID, 'R', 'R · Needlework', 'magic', rNeedle(rank, sim.sheet)));
    passiveHit(sim, 'R', 'R · A Thousand Cuts', ['ability']);
  }
  sim.applyCC('slow', 1.5);
}

const rGapLeft = (sim: SimApi) => Math.max(0, sim.state(st).rAt + R_GAP - sim.t);

const rCastsOf = (ctx: AnalyticContext) => Math.max(1, Math.min(3, Math.round(ctx.opt<number>('rCasts'))));
const needlesOf = (ctx: AnalyticContext) => R_NEEDLES.slice(0, rCastsOf(ctx)).reduce((a, b) => a + b, 0);
/** Snip Snip! stacks at a cast: attacks since the last one (up to 4); in a combo, from the timeline. */
function qStacks(ctx: AnalyticContext, w: AnalyticWindow) {
  const q = w.castsBySlot.Q ?? 0;
  if (!(q > 0)) return 0;
  if (w.fresh && w.castTimes?.Q?.length) {
    const t = w.castTimes.Q[0];
    const before = (w.autoTimes ?? []).filter((a) => a < t).length;
    return Math.min(Q_MAX_STACKS, before + Math.max(0, Math.round(ctx.opt<number>('qStartStacks'))));
  }
  return Math.min(Q_MAX_STACKS, w.autos / q);
}
/** Thousand Cuts hits: attacks, centered snips, needles. */
const cuts = (ctx: AnalyticContext, w: AnalyticWindow) =>
  w.attacks +
  (ctx.opt<boolean>('qCenter') ? (w.castsBySlot.Q ?? 0) * (qStacks(ctx, w) + 2) : 0) +
  (ctx.rank('R') > 0 ? (w.castsBySlot.R ?? 0) * needlesOf(ctx) : 0);

const effect: Effect = {
  id: ID,
  name: 'Gwen',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · A Thousand Cuts', magic: cuts(ctx, w) * thousandCuts(ctx.sheet, ctx.target.maxHealth), onHit: true }],
    restore: (ctx, w) => {
      const cap = byLevel(12, 40, ctx.level) + 0.07 * ctx.sheet.total.ap;
      const per = Math.min(cap, 0.67 * thousandCuts(ctx.sheet, ctx.target.maxHealth) * ctx.mult('magic'));
      return [{ type: 'heal', source: 'P · A Thousand Cuts', amount: cuts(ctx, w) * per }];
    },
    stats: (ctx, w) => {
      const up = ctx.rank('E') > 0 ? uptime(w.castsBySlot.E ?? 0, w, E_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: rankValue(E_AS, ctx.rank('E')) * up, kind: 'buff', source: "Skip 'n Slash" }] : [];
    },
  },
  options: [
    {
      id: 'qStartStacks',
      label: 'Snip Snip! stacks at fight start',
      type: 'number',
      default: 0,
      min: 0,
      max: Q_MAX_STACKS,
      step: 1,
      affects: ['damage'],
      help: 'Each basic attack adds a stack (max 4, 6 s); each stack adds a snip.',
    },
    {
      id: 'qCenter',
      label: 'Snip Snip! hits with the center (true damage + passive)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'rCasts',
      label: 'Needlework casts',
      type: 'number',
      default: 3,
      min: 1,
      max: 3,
      step: 1,
      affects: ['damage'],
      help: 'Casts 1/2/3 throw 1/3/5 needles.',
    },
    {
      id: 'wResists',
      label: 'Hallowed Mist resists in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'All needles of each Needlework cast hit the target.',
    'Needlework’s third cast lands 1 s after the second and does not lock Gwen out.',
  ],
  hooks: {
    onDamage(sim, d) {
      if (d.effectId !== ID || !d.source.endsWith('A Thousand Cuts')) return;
      const cap = byLevel(12, 40, sim.level) + 0.07 * sim.sheet.total.ap;
      heal(sim, 'Gwen', 'P', 'P · A Thousand Cuts', Math.min(cap, 0.67 * d.final));
    },
    // Create the state at fight start, so mid-combat (analytical) runs are told apart.
    init(sim) {
      sim.state(st);
    },
    onAttack(sim, h) {
      h.addOnHit(hit(ID, 'P', 'Passive · A Thousand Cuts', 'magic', thousandCuts(sim.sheet, sim.target.maxHp), ['onHit']));
      const s = sim.state(st);
      if (sim.rank('Q') > 0) {
        if (sim.t > s.qStacksUntil) s.qStacks = 0;
        s.qStacks = Math.min(Q_MAX_STACKS, s.qStacks + 1);
        s.qStacksUntil = sim.t + Q_STACK_DURATION;
      }
      if (sim.t <= s.eUntil) {
        h.addOnHit(hit(ID, 'E', "E · Skip 'n Slash", 'magic', eOnHit(sim.sheet), ['onHit']));
        if (s.eRefund) {
          s.eRefund = false;
          sim.refundCooldown('E', rankValue(E_REFUND, sim.rank('E')));
        }
      }
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('wResists') || rank <= 0) return undefined;
    const r = rankValue(W_RESISTS, rank) + 0.07 * ctx.sheet.total.ap;
    return { armor: r, mr: r, describe: () => [`Hallowed Mist: +${fmt(r)} armor and MR`] };
  },
};

export const gwen: ChampionKit = {
  key: 'Gwen',
  effect,
  passive: {
    name: 'A Thousand Cuts',
    icon: kitIcon('Gwen', 'P'),
    describe(sheet) {
      return [
        `Attacks, Snip Snip! centers and needles deal ${fmt((P_BASE + (P_AP * sheet.total.ap) / 100) * 100, 2)}% of the target's max health as magic damage.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'AA', 'AA', 'AA', 'Q', 'R', 'R', 'AA', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'AA'],
  abilities: {
    // "Gwen snips at least twice (one more per Snippy stack, up to 4 from attacks): 10–26 (+5% AP)
    // magic per snip, the final snip 60–160 (+35% AP). The center converts 50% to true damage and
    // applies A Thousand Cuts."
    Q: {
      slot: 'Q',
      name: 'Snip Snip!',
      icon: kitIcon('Gwen', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        // A snip per stack and one more, then the final snip (centered: half true damage).
        damage: (rank, ctx, w) => {
          const raw = (qStacks(ctx, w) + 1) * qMini(rank, ctx.sheet) + qFinal(rank, ctx.sheet);
          const t = ctx.opt<boolean>('qCenter') ? Q_TRUE : 0;
          return { magic: raw * (1 - t), true: raw * t };
        },
        aoe: true,
        hits: 3,
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const stacks = sim.t <= s.qStacksUntil ? s.qStacks : 0;
        s.qStacks = 0;
        sim.schedule(Q_FIRST_SNIP, () => snip(sim, qMini(rank, sim.sheet), false));
        for (let i = 0; i < stacks; i++) sim.schedule(Q_STACK_SNIPS[i], () => snip(sim, qMini(rank, sim.sheet), false));
        sim.schedule(Q_CAST, () => snip(sim, qFinal(rank, sim.sheet), true));
      },
      describe(rank, sheet) {
        const mini = qMini(rank, sheet);
        const fin = qFinal(rank, sheet);
        return [
          `Per snip: ${fmt(mini)} magic; final snip ${fmt(fin)}`,
          `${fmt(mini + fin)}–${fmt(5 * mini + fin)} with 0–4 stacks; center: half true + passive per snip`,
        ];
      },
    },
    // "Gwen gains 22–30 (+7% AP) bonus armor and MR for 4 s; enemies outside the mist can't target her."
    W: {
      slot: 'W',
      name: 'Hallowed Mist',
      icon: kitIcon('Gwen', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank, sheet) {
        return [`Bonus armor and MR: ${fmt(rankValue(W_RESISTS, rank) + 0.07 * sheet.total.ap)} for 4 s`];
      },
    },
    // "Gwen dashes and for 4 s gains 30–80% attack speed, 75 range and 15 (+20% AP) magic on-hit.
    // The first attack refunds 25–65% of the cooldown. Resets the attack timer."
    E: {
      slot: 'E',
      name: "Skip 'n Slash",
      icon: kitIcon('Gwen', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DASH,
      analytic: {
        damage: (_rank, ctx, w) => ({ magic: w.attacks * uptime(1, w, E_DURATION) * eOnHit(ctx.sheet) }),
        hits: 0,
        dash: 1,
        resets: 1,
        // The first hit refunds part of the cooldown.
        period: (rank, _ctx, cd) => cd * (1 - rankValue(E_REFUND, rank)),
      },
      cast(sim, rank) {
        const s = sim.state(st);
        s.eUntil = sim.t + E_DURATION;
        s.eRefund = true;
        sim.setBuff(E_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(E_AS, rank), kind: 'buff', source: "Skip 'n Slash" }], E_DURATION);
        sim.dash();
        sim.resetAttack();
      },
      describe(rank, sheet) {
        return [
          `For 4 s: +${rankValue(E_AS, rank)}% attack speed, ${fmt(eOnHit(sheet))} magic on-hit`,
          `First attack refunds ${fmt(rankValue(E_REFUND, rank) * 100)}% of the cooldown; resets the attack timer`,
        ];
      },
    },
    // "Gwen throws 1 / 3 / 5 needles on casts 1 / 2 / 3, each dealing 30–70 (+10% AP) magic damage
    // and applying A Thousand Cuts. Recast within 8 s, 1 s apart."
    R: {
      slot: 'R',
      name: 'Needlework',
      icon: kitIcon('Gwen', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: needlesOf(ctx) * rNeedle(rank, ctx.sheet) }),
        hits: (_rank, ctx) => needlesOf(ctx),
        cc: 1,
        cycleExtra: (_rank, ctx) => (rCastsOf(ctx) >= 3 ? R_GAP : 0) + R_RECAST_CAST,
        // A combo's recast goes off 1 s after the cast (its static cooldown).
        comboPresses: () => [{ lockout: R_CAST }, { gap: R_GAP, lockout: R_RECAST_CAST }],
      },
      cast(sim, rank) {
        sim.state(st).rAt = sim.t;
        sim.schedule(R_CAST, () => needles(sim, rank, 1));
      },
      // ENGINE-GAP: one recast per ability; the second press casts the 3 needles and schedules the
      // 5-needle cast 1 s later. The cooldown restarts on the last cast.
      recast: {
        window: R_WINDOW,
        cooldownOnRecast: true,
        canRecast: (sim) => sim.opt<number>(ID, 'rCasts') >= 2,
        lockout: (_rank, _sheet, sim) => (sim ? rGapLeft(sim) : 0) + R_RECAST_CAST,
        cast(sim, rank) {
          const wait = rGapLeft(sim);
          sim.schedule(wait + R_RECAST_CAST, () => needles(sim, rank, 2));
          if (sim.opt<number>(ID, 'rCasts') >= 3) {
            sim.schedule(wait + R_GAP + R_RECAST_CAST, () => needles(sim, rank, 3));
            sim.setCooldownRemaining('R', sim.cooldownRemaining('R') + wait + R_GAP);
          } else sim.setCooldownRemaining('R', sim.cooldownRemaining('R') + wait);
        },
      },
      describe(rank, sheet) {
        const d = rNeedle(rank, sheet);
        return [`Per needle: ${fmt(d)} magic + passive; ${fmt(d)} / ${fmt(3 * d)} / ${fmt(5 * d)} over casts 1/2/3 (${fmt(9 * d)} total)`];
      },
    },
  },
};
