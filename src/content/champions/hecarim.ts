/**
 * Hecarim — numbers from CommunityDragon game data (reference/kits/Hecarim.json, 16.24),
 * mechanics from the League Wiki.
 */
import { hitShare } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { dot, heal, hit, kitIcon } from './shared';

const ID = 'kit:Hecarim';

const Q_BASE = [60, 90, 120, 150, 180];
const Q_BAD = 0.9;
const Q_CD = 4;
const Q_CDR_PER_STACK = 0.75;
const Q_MAX_STACKS = 3;
const Q_STACK_DURATION = 8;
const Q_AMP = 0.03; // per stack: +3% (+3% per 100 bonus AD)

const W_BASE = [80, 120, 160, 200, 240];
const W_CD = 14;
const W_DURATION = 4;
const W_TICK = 0.5; // CDragon TickTime (the wiki describes 1 s ticks; same total)
const W_RESISTS = [5, 10, 15, 20, 25];

const E_CD = [20, 19, 18, 17, 16];
const E_MIN = [30, 45, 60, 75, 90];
const E_BAD = 0.5;
const E_DURATION = 4;
const E_BUFF = 'hecarim.e';
/** Devastating Charge's move speed (25% → 65% over 2.5 s) and damage (×1 → ×2 over 1200 units). */
const E_CHARGE: Record<string, { ms: number; mult: number }> = {
  min: { ms: 25, mult: 1 },
  half: { ms: 45, mult: 1.5 },
  max: { ms: 65, mult: 2 },
};

const R_BASE = [150, 250, 350];
const R_CD = [140, 120, 100];
const R_DASH = 0.75; // ~800 units at 1100 speed
const R_FEAR = 1.5;

/** Warpath: bonus AD = 12% (+2% at levels 3/6/9/12/15/18) of bonus move speed. */
export const warpathRatio = (level: number) => 0.12 + 0.02 * Math.floor(Math.min(18, level) / 3);

/** Final move speed with the standard soft caps (above 415: ×0.8, above 490: ×0.5). */
function moveSpeed(s: StatSheet) {
  const raw = s.total.moveSpeed * (1 + s.total.moveSpeedPct / 100);
  if (raw <= 415) return raw;
  if (raw <= 490) return 415 + 0.8 * (raw - 415);
  return 415 + 0.8 * 75 + 0.5 * (raw - 490);
}
export const bonusMoveSpeed = (s: StatSheet) => Math.max(0, moveSpeed(s) - s.base.moveSpeed);

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_BAD * bonus(s, 'ad');
const qAmpPerStack = (s: StatSheet) => Q_AMP * (1 + bonus(s, 'ad') / 100);
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + 0.8 * s.total.ap;
const eMin = (rank: number, s: StatSheet) => rankValue(E_MIN, rank) + E_BAD * bonus(s, 'ad');
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + s.total.ap;

const wState = simState(() => ({ until: -1 }));

const st = simState((sim) => ({
  // Mid-combat (analytical) runs: Rampage stacks are kept up in a long fight.
  qStacks: sim.t > 0 ? Q_MAX_STACKS : 0,
  qStacksUntil: Infinity,
  ePending: false,
  eCastAt: -1,
}));

const rampageStacks = (sim: SimApi) => {
  const s = sim.state(st);
  return sim.t <= s.qStacksUntil ? s.qStacks : 0;
};

const eCharge = (sim: SimApi) => E_CHARGE[sim.opt<string>(ID, 'eCharge')] ?? E_CHARGE.max;

function endCharge(sim: SimApi) {
  sim.state(st).ePending = false;
  sim.clearBuff(E_BUFF);
}

/** Rampage stacks at a cast: 3 in a rotation; 0, 1, 2... in a combo. */
const qStacksAvg = (w: AnalyticWindow) => {
  if (!w.fresh) return Q_MAX_STACKS;
  const n = Math.round(w.castsBySlot.Q ?? 0);
  if (n <= 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.min(Q_MAX_STACKS, i);
  return sum / n;
};
const charge = (ctx: AnalyticContext) => E_CHARGE[ctx.opt<string>('eCharge')] ?? E_CHARGE.max;

const effect: Effect = {
  id: ID,
  name: 'Hecarim',
  kind: 'kit',
  analytic: {
    late: true,
    // Spirit of Dread heals for 25% of damage dealt while it's up.
    restore: (ctx, w) => (ctx.rank('W') > 0 ? [{ type: 'heal', source: 'W · Spirit of Dread', amount: 0.25 * ctx.dealt * hitShare(w, w.castTimes?.W, W_DURATION, w.castsBySlot.W ?? 0) }] : []),
  },
  options: [
    {
      id: 'eCharge',
      label: 'Devastating Charge distance before the hit',
      type: 'select',
      default: 'max',
      choices: [
        { value: 'min', label: 'None (minimum damage, 25% move speed)' },
        { value: 'half', label: 'Half (×1.5 damage, 45% move speed)' },
        { value: 'max', label: 'Full 1200 units (×2 damage, 65% move speed)' },
      ],
      affects: ['damage'],
      help: 'Damage grows with distance traveled; the move speed (and so Warpath AD) with time charging.',
    },
    {
      id: 'wResists',
      label: 'Spirit of Dread resists in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Devastating Charge has no travel time: the empowered attack follows at once.',
    'Rampage stacks expire all at once after 8 s (in game: one per second).',
  ],
  modifiers: () => [
    {
      stat: 'ad',
      op: 'add',
      stage: 3,
      kind: 'kit',
      source: 'Warpath',
      value: (s: StatSheet) => warpathRatio(s.level) * bonusMoveSpeed(s),
    },
  ],
  hooks: {
    onDamage(sim, d) {
      const w = sim.state(wState);
      if (sim.t > w.until + 1e-9) return;
      // 25% of post-mitigation damage; the 120–240 cap is only against minions and monsters (wiki).
      heal(sim, 'Hecarim', 'W', 'W · Spirit of Dread', 0.25 * d.final);
    },
    // Create the state at fight start, so mid-combat (analytical) runs are told apart.
    init(sim) {
      sim.state(st);
    },
    onAttack(sim, h) {
      const s = sim.state(st);
      if (!s.ePending || !h.basic) return;
      // The bonus damage doesn't crit here (in game it can, for a share of bonus AD).
      h.basic.flat += eMin(sim.rank('E'), sim.sheet) * eCharge(sim).mult;
      h.basic.source = 'E · Devastating Charge';
      sim.applyCC('knockup', 0.25);
      endCharge(sim);
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('wResists') || rank <= 0) return undefined;
    const r = rankValue(W_RESISTS, rank);
    return { armor: r, mr: r, describe: () => [`Spirit of Dread: +${r} armor and MR`] };
  },
};

export const hecarim: ChampionKit = {
  key: 'Hecarim',
  effect,
  passive: {
    name: 'Warpath',
    icon: kitIcon('Hecarim', 'P'),
    describe(sheet, level) {
      const r = warpathRatio(level);
      return [`Bonus AD: ${fmt(r * 100)}% of bonus move speed = +${fmt(r * bonusMoveSpeed(sheet))} AD`];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['E', 'R', 'AA', 'Q', 'W', 'AA', 'Q', 'AA', 'Q'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Hecarim cleaves for 60–180 (+90% bonus AD) physical damage. On hit: a stack (max 3, 8 s)
    // giving +3% (+3% per 100 bonus AD) damage and −0.75 s cooldown each."
    Q: {
      slot: 'Q',
      name: 'Rampage',
      icon: kitIcon('Hecarim', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      // The cooldown uses the stacks held when casting.
      cooldown: (_rank, _sheet, sim) => Q_CD - Q_CDR_PER_STACK * (sim ? rampageStacks(sim) : 0),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx, w) => ({ physical: qDamage(rank, ctx.sheet) * (1 + qStacksAvg(w) * qAmpPerStack(ctx.sheet)) }),
        aoe: true,
        // Each stack takes 0.75 s off its cooldown (3 in a rotation).
        cooldown: () => Q_CD - Q_CDR_PER_STACK * Q_MAX_STACKS,
        // In a combo, the stacks held at each cast: one more each time.
        comboCooldown: (_rank, _ctx, use) => Q_CD - Q_CDR_PER_STACK * Math.min(Q_MAX_STACKS, use),
      },
      cast(sim, rank) {
        const stacks = rampageStacks(sim);
        const raw = qDamage(rank, sim.sheet) * (1 + stacks * qAmpPerStack(sim.sheet));
        sim.deal(hit(ID, 'Q', 'Q · Rampage', 'physical', raw, ['ability', 'aoe']));
        const s = sim.state(st);
        s.qStacks = Math.min(Q_MAX_STACKS, stacks + 1);
        s.qStacksUntil = sim.t + Q_STACK_DURATION;
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet);
        const amp = Q_MAX_STACKS * qAmpPerStack(sheet);
        return [
          `Physical damage: ${fmt(d)} (${fmt(d * (1 + amp))} at 3 stacks, +${fmt(amp * 100, 1)}%)`,
          `Cooldown 4 s, −0.75 s per stack (1.75 s at 3 stacks)`,
        ];
      },
    },
    // "Hecarim gains 5–25 bonus armor and MR and deals 80–240 (+80% AP) magic damage to nearby
    // enemies over 4 s."
    W: {
      slot: 'W',
      name: 'Spirit of Dread',
      icon: kitIcon('Hecarim', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }), hits: W_DURATION / W_TICK, aoe: true },
      cast(sim, rank) {
        sim.state(wState).until = sim.t + W_DURATION;
        const ticks = W_DURATION / W_TICK;
        dot(sim, { source: 'W · Spirit of Dread', effectId: ID, type: 'magic', raw: wDamage(rank, sim.sheet) / ticks, slot: 'W', tags: ['ability', 'aoe', 'dot'] }, ticks, W_TICK);
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))} over 4 s; +${rankValue(W_RESISTS, rank)} armor and MR`];
      },
    },
    // "For 4 s Hecarim gains 25% → 65% move speed. His next attack deals 30–90 (+50% bonus AD) to
    // 60–180 (+100% bonus AD) bonus physical damage by distance traveled, knocks back and resets
    // the attack timer."
    E: {
      slot: 'E',
      name: 'Devastating Charge',
      icon: kitIcon('Hecarim', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: { damage: (rank, ctx) => ({ physical: eMin(rank, ctx.sheet) * charge(ctx).mult }), resets: 1, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        const s = sim.state(st);
        const castAt = sim.t;
        s.ePending = true;
        s.eCastAt = castAt;
        sim.setBuff(E_BUFF, [{ stat: 'moveSpeedPct', op: 'add', value: eCharge(sim).ms, kind: 'buff', source: 'Devastating Charge' }], E_DURATION);
        sim.resetAttack();
        // No attack before the charge ends (combo without AA, analytical): count the bonus anyway.
        sim.schedule(E_DURATION, () => {
          if (!s.ePending || s.eCastAt !== castAt) return;
          if (sim.target.targetable) {
            sim.deal(hit(ID, 'E', 'E · Devastating Charge', 'physical', eMin(rank, sim.sheet) * eCharge(sim).mult, ['basic']));
            sim.applyCC('knockup', 0.25);
          }
          endCharge(sim);
        });
      },
      describe(rank, sheet) {
        const d = eMin(rank, sheet);
        return [`Next attack: +${fmt(d)}–${fmt(2 * d)} physical by distance; +25–65% move speed (Warpath AD)`];
      },
    },
    // "Hecarim and spectral riders charge, dealing 150–350 (+100% AP) magic damage; enemies at
    // the end are feared for 0.75–1.5 s."
    R: {
      slot: 'R',
      name: 'Onslaught of Shadows',
      icon: kitIcon('Hecarim', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_DASH,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1, dash: 1 },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(R_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Onslaught of Shadows', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('fear', R_FEAR);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}; fear 0.75–1.5 s`];
      },
    },
  },
};
