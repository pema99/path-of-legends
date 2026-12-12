/**
 * Dr. Mundo — numbers from CommunityDragon game data (reference/kits/DrMundo.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Dr._Mundo/*).
 */
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:DrMundo';

// Infected Bonesaw
const Q_PCT = [0.2, 0.225, 0.25, 0.275, 0.3]; // of the target's current health
const Q_MIN = [80, 130, 180, 230, 280];
const Q_CD = 4;
const Q_CAST = 0.25;

// Heart Zapper
const W_TICK = [5, 8.75, 12.5, 16.25, 20];
const W_TICK_INTERVAL = 0.25;
const W_DURATION = 3;
const W_TICKS = W_DURATION / W_TICK_INTERVAL; // 12 (the wiki's "5 × 16" total predates the 3 s duration)
const W_BURST = [20, 35, 50, 65, 80];
const W_BURST_BHP = 0.07;
const W_RECAST_MIN = 0.5; // SecondCastLockout
const W_CD = [17, 16.5, 16, 15.5, 15];

// Blunt Force Trauma
const E_AD_PCT = [0.02, 0.023, 0.026, 0.029, 0.032]; // HealthToADRatio (% max health)
const E_BASE = [5, 15, 25, 35, 45];
const E_BHP = 0.05;
const E_MAX_AMP = 0.4; // MaxDamageAmp 1.4
const E_MISSING_CAP = 0.7; // MaxMissingHealthThreshold
const E_CD = [9, 8.25, 7.5, 6.75, 6];

const R_CD = 120;

const qDamage = (rank: number, currentHp: number) => Math.max(rankValue(Q_MIN, rank), rankValue(Q_PCT, rank) * currentHp);
const wBurst = (rank: number, sheet: StatSheet) => rankValue(W_BURST, rank) + W_BURST_BHP * bonus(sheet, 'health');
/** Blunt Force Trauma's bonus damage, × up to 1.4 at 70% missing health. */
export const eDamage = (rank: number, sheet: StatSheet, missingHealthPct: number) =>
  (rankValue(E_BASE, rank) + E_BHP * bonus(sheet, 'health')) *
  (1 + E_MAX_AMP * Math.min(1, Math.max(0, missingHealthPct / 100) / E_MISSING_CAP));

const missingPct = (sim: SimApi) => 100 - sim.setting<number>('selfHealthPct');

/** Heart Zapper charge (id cancels pending ticks on detonation); pending Blunt Force Trauma. */
const st = simState(() => ({ wId: 0, wAt: -1, wLive: false, ePending: false, eCastAt: -1 }));

function detonate(sim: SimApi, rank: number) {
  const s = sim.state(st);
  if (!s.wLive) return;
  s.wLive = false;
  s.wId++;
  if (!sim.target.targetable) return;
  sim.deal(hit(ID, 'W', 'W · Heart Zapper (burst)', 'magic', wBurst(rank, sim.sheet), ['ability', 'aoe']));
}

/** Blunt Force Trauma's cooldown starts when the empowered attack lands (post-effect). */
function startECooldown(sim: SimApi, castAt: number) {
  sim.setCooldownRemaining('E', sim.cooldownRemaining('E') + (sim.t - castAt));
}

const early = (ctx: AnalyticContext) => ctx.opt<string>('wRecast') === 'early';
const wTicksOf = (ctx: AnalyticContext) => (early(ctx) ? W_RECAST_MIN / W_TICK_INTERVAL : W_TICKS);
const missingOf = (ctx: AnalyticContext) => 100 - ctx.setting<number>('selfHealthPct');

const effect: Effect = {
  id: ID,
  name: 'Dr. Mundo',
  kind: 'kit',
  analytic: {},
  assumptions: ['selfHealthPct'],
  options: [
    {
      id: 'wRecast',
      label: 'Heart Zapper detonation',
      type: 'select',
      default: 'full',
      choices: [
        { value: 'full', label: 'After the full 3 s charge' },
        { value: 'early', label: 'Recast as soon as possible (0.5 s)' },
      ],
      affects: ['damage'],
    },
  ],
  notes: [
    'Blunt Force Trauma scales with your health setting (Dr. Mundo’s missing health).',
    'Maximum Dosage’s health regeneration counts as healing; its bonus base health and movement speed are not modeled.',
  ],
  modifiers(ctx) {
    const rank = ctx.rank('E');
    if (rank <= 0) return [];
    const pct = rankValue(E_AD_PCT, rank);
    // Conversion stage: sees every health source, including percentage increases.
    return [{ stat: 'ad', op: 'add', stage: 3, value: (s: StatSheet) => pct * s.total.health, kind: 'kit', source: 'Blunt Force Trauma' }];
  },
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(st);
      if (!s.ePending || !h.basic) return;
      s.ePending = false;
      h.basic.flat += eDamage(sim.rank('E'), sim.sheet, missingPct(sim));
      h.basic.source = 'E · Blunt Force Trauma';
      h.basic.spell = true; // also spell damage: triggers spell effects (wiki)
      startECooldown(sim, s.eCastAt);
    },
  },
};

export const drMundo: ChampionKit = {
  key: 'DrMundo',
  effect,
  passive: {
    name: 'Goes Where He Pleases',
    icon: kitIcon('DrMundo', 'P'),
    describe() {
      return ['Resists the first immobilizing effect and regenerates extra health (neither changes a metric).'];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['Q', 'W', 'E', 'AA', 'AA', 'Q', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Throws a bonesaw that deals 20–30% of the target's current health as magic damage
    // (minimum 80–280) to the first enemy hit and slows it by 40% for 2 s." Cast time 0.25 s.
    Q: {
      slot: 'Q',
      name: 'Infected Bonesaw',
      icon: kitIcon('DrMundo', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: {
        // A share of the target's current health: in a combo, at each throw.
        damage: (rank, ctx, w) => {
          const times = w.castTimes?.Q;
          const hp = times?.length ? times.reduce((a, t) => a + qDamage(rank, ctx.targetHpAt(t + Q_CAST) * ctx.target.maxHealth), 0) / times.length : qDamage(rank, ctx.targetHp * ctx.target.maxHealth);
          return { magic: hp };
        },
        cc: 1,
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Infected Bonesaw', 'magic', qDamage(rank, sim.target.hp)));
          sim.applyCC('slow', 2);
        });
      },
      describe(rank, _sheet, target) {
        const hp = target.maxHealth * target.startHealthPct;
        return [
          `Magic damage: ${fmt(rankValue(Q_PCT, rank) * 100, 1)}% current health, at least ${fmt(rankValue(Q_MIN, rank))}`,
          `(${fmt(qDamage(rank, hp))} at the target's starting health)`,
        ];
      },
    },
    // "Charges a defibrillator for up to 3 s, dealing 5–20 magic damage every 0.25 s to nearby
    // enemies. Recast (after 0.5 s, automatic at the end): 20–80 (+7% bonus health) magic damage."
    // Cooldown starts after the detonation.
    W: {
      slot: 'W',
      name: 'Heart Zapper',
      icon: kitIcon('DrMundo', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'W · Heart Zapper', magic: wTicksOf(ctx) * rankValue(W_TICK, rank), aoe: true },
          { source: 'W · Heart Zapper (burst)', magic: wBurst(rank, ctx.sheet), aoe: true },
        ],
        hits: (_rank, ctx) => wTicksOf(ctx) + 1,
        presses: 1,
        cycleExtra: (_rank, ctx) => (early(ctx) ? W_RECAST_MIN : W_DURATION),
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const id = ++s.wId;
        s.wLive = true;
        s.wAt = sim.t;
        for (let i = 1; i <= W_TICKS; i++)
          sim.schedule(i * W_TICK_INTERVAL, () => {
            if (s.wId !== id || !sim.target.targetable) return;
            sim.deal(hit(ID, 'W', 'W · Heart Zapper', 'magic', rankValue(W_TICK, rank), ['ability', 'aoe', 'dot']));
          }, 'dot');
        sim.schedule(W_DURATION, () => {
          if (s.wId === id) detonate(sim, rank);
        });
      },
      recast: {
        window: W_DURATION,
        cooldownOnRecast: true,
        canRecast: (sim) => sim.opt<string>(ID, 'wRecast') === 'early',
        // The recast is only allowed 0.5 s after the first cast: wait for it.
        lockout: (_rank, _sheet, sim) => (sim ? Math.max(0, sim.state(st).wAt + W_RECAST_MIN - sim.t) : 0),
        cast(sim, rank) {
          const s = sim.state(st);
          const id = s.wId;
          const wait = Math.max(0, s.wAt + W_RECAST_MIN - sim.t);
          if (wait <= 0) detonate(sim, rank);
          else sim.schedule(wait, () => {
            if (s.wId === id) detonate(sim, rank);
          });
        },
      },
      describe(rank, sheet) {
        return [
          `Charge: ${fmt(rankValue(W_TICK, rank), 2)} magic every 0.25 s (${fmt(W_TICKS * rankValue(W_TICK, rank))} over 3 s)`,
          `Burst: ${fmt(wBurst(rank, sheet))} magic`,
        ];
      },
    },
    // "Passive: bonus AD equal to 2–3.2% max health. Active: the next attack within 4 s deals
    // 5–45 (+5% bonus health) bonus physical damage, increased by up to 40% based on Dr. Mundo's
    // missing health (max at 70% missing). Resets the attack timer." Cooldown post-effect.
    E: {
      slot: 'E',
      name: 'Blunt Force Trauma',
      icon: kitIcon('DrMundo', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      // Game data lists a 1 s castTime, but the wiki: no cast time (he can move and attack).
      lockout: () => 0,
      analytic: {
        // The empowered attack's extra; the cooldown starts after it.
        damage: (rank, ctx) => ({ physical: eDamage(rank, ctx.sheet, missingOf(ctx)) }),
        resets: 1,
        cycleExtra: (_rank, ctx) => 1 / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const castAt = sim.t;
        s.ePending = true;
        s.eCastAt = castAt;
        sim.resetAttack();
        // No attack within one attack period (combo without AA, analytical mode): count the bonus anyway.
        sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
          if (!s.ePending || s.eCastAt !== castAt) return;
          s.ePending = false;
          if (sim.target.targetable)
            sim.deal(hit(ID, 'E', 'E · Blunt Force Trauma', 'physical', eDamage(rank, sim.sheet, missingPct(sim)), ['basic', 'ability']));
          startECooldown(sim, castAt);
        });
      },
      describe(rank, sheet) {
        const min = eDamage(rank, sheet, 0);
        return [
          `Passive: +${fmt(rankValue(E_AD_PCT, rank) * 100, 1)}% max health as AD (${fmt(rankValue(E_AD_PCT, rank) * sheet.total.health)})`,
          `Next attack: +${fmt(min)}–${fmt(min * (1 + E_MAX_AMP))} physical (by missing health), resets the attack timer`,
        ];
      },
    },
    // "Dr. Mundo heals 15–25% missing health and gains movement speed and health regeneration
    // for 10 s." The regeneration is healing; the bonus base health and movement are not modeled.
    R: {
      slot: 'R',
      name: 'Maximum Dosage',
      icon: kitIcon('DrMundo', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: () => R_CD,
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [{ type: 'heal', amount: [0.2, 0.4, 0.6][rank - 1] * ctx.sheet.total.health }],
      },
      cast(sim, rank) {
        // "Bonus health regeneration: 20–60% maximum health" over 10 s (every 0.5 s).
        const pct = [0.2, 0.4, 0.6][rank - 1];
        for (let i = 1; i <= 20; i++)
          sim.schedule(i * 0.5, () => heal(sim, 'DrMundo', 'R', 'R · Maximum Dosage', (pct / 20) * sim.sheet.total.health), 'dot');
      },
      describe() {
        return ['Heals 15–25% missing health and regenerates 20–60% max health over 10 s.'];
      },
    },
  },
};
