/**
 * Vladimir — numbers from CommunityDragon game data (reference/kits/Vladimir.json, 16.24),
 * mechanics from the League Wiki (V26.17).
 */
import { uptime } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon, missingHealth } from './shared';

const ID = 'kit:Vladimir';

// Crimson Pact
const P_HP_PER_AP = 30;
const P_AP_TO_HP = 1.6;

// Transfusion
const Q_BASE = [80, 100, 120, 140, 160];
const Q_CD = [9, 7.9, 6.8, 5.7, 4.6];
const Q_CAST = 0.25;
const Q_TRAVEL = 0.35; // ~500 units at 1400 units/s
const Q_EMPOWER = 1.85; // DamagePercentAmp 85
const Q_SURGE = 2.5; // FrenzyDuration: Crimson Rush depletes over 2.5 s

// Sanguine Pool
const W_BASE = [80, 135, 190, 245, 300];
const W_BONUS_HP = 0.15;
const W_CD = [28, 25, 22, 19, 16];
const W_DURATION = 2;
const W_TICKS = 4; // every 0.5 s, the first immediately

// Tides of Blood
const E_MIN = [30, 45, 60, 75, 90];
const E_MAX = [60, 90, 120, 150, 180];
const E_CD = [13, 11, 9, 7, 5];
const E_RAMP = 1; // damage ramps over the first second of the charge
const E_TRAVEL = 0.1; // bolts at 4000 units/s

// Hemoplague
const R_BASE = [150, 250, 350];
const R_CD = 120;
const R_AMP = 0.1;
const R_DELAY = 4;
const R_DEBUFF = 'vladimir.hemoplague';

/** Crimson Pact AP: 1 per 30 bonus health (not counting the pact's own health). */
const pactAp = (s: StatSheet) => Math.max(0, bonus(s, 'health')) / P_HP_PER_AP;

export const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.6 * s.total.ap;
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + W_BONUS_HP * bonus(s, 'health');
/** Tides of Blood after `charge` seconds: 30–90 (+1.5% max HP) (+35% AP) up to 60–180 (+6% max HP) (+80% AP). */
export const eDamage = (rank: number, s: StatSheet, charge: number) => {
  const f = Math.min(1, Math.max(0, charge / E_RAMP));
  const min = rankValue(E_MIN, rank) + 0.015 * s.total.health + 0.35 * s.total.ap;
  const max = rankValue(E_MAX, rank) + 0.06 * s.total.health + 0.8 * s.total.ap;
  return min + f * (max - min);
};
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + 0.7 * s.total.ap;

/**
 * Crimson Rush: each Transfusion generates a point over its cooldown; at 2 points the bar surges
 * for 2.5 s and the next Transfusion is empowered.
 */
const rush = simState((sim: SimApi) => {
  const start = Number(sim.opt<string>(ID, 'rushStart'));
  return { points: start, surgeUntil: start >= 2 ? sim.t + Q_SURGE : -1, gainAt: Infinity };
});

/** Is this Transfusion empowered? Updates the bar for the cast. */
function castTransfusion(sim: SimApi) {
  const s = sim.state(rush);
  if (s.gainAt <= sim.t + 1e-9) {
    s.points = Math.min(2, s.points + 1);
    if (s.points >= 2) s.surgeUntil = s.gainAt + Q_SURGE;
    s.gainAt = Infinity;
  }
  if (s.points >= 2 && sim.t > s.surgeUntil + 1e-9) s.points = 0; // the surge ran out
  const empowered = s.points >= 2;
  if (empowered) s.points = 0;
  s.gainAt = sim.t + sim.cooldownRemaining('Q');
  return empowered;
}

const eChargeOf = (ctx: AnalyticContext) => Number(ctx.opt<string>('eCharge'));
/**
 * Crimson Rush: a point per Transfusion cooldown completed; at 2, the next cast (within 2.5 s) is
 * empowered. Along a combo; every other cast in a rotation.
 */
function rushShare(ctx: AnalyticContext, w: AnalyticWindow, cd: number) {
  const qs = w.castTimes?.Q;
  if (!qs) return 0.5;
  if (!qs.length) return 0;
  let points = Number(ctx.opt<string>('rushStart'));
  let surgeUntil = points >= 2 ? Q_SURGE : -1;
  let gainAt = Infinity;
  let n = 0;
  for (const t of qs) {
    if (gainAt <= t + 1e-9) {
      points = Math.min(2, points + 1);
      if (points >= 2) surgeUntil = gainAt + Q_SURGE;
      gainAt = Infinity;
    }
    if (points >= 2 && t > surgeUntil + 1e-9) points = 0;
    if (points >= 2) {
      n++;
      points = 0;
    }
    gainAt = t + cd;
  }
  return n / qs.length;
}
const qCd = (rank: number, ctx: AnalyticContext) => (rankValue(Q_CD, rank) * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);

const effect: Effect = {
  id: ID,
  name: 'Vladimir',
  kind: 'kit',
  analytic: {
    // Hemoplague: +10% damage taken for 4 s.
    amp: (ctx, w) => {
      const up = ctx.rank('R') > 0 ? uptime(w.castsBySlot.R ?? 0, w, R_DELAY) : 0;
      return up > 0 ? { physical: R_AMP * up, magic: R_AMP * up } : {};
    },
  },
  options: [
    {
      id: 'rushStart',
      label: 'Crimson Rush at fight start',
      type: 'select',
      default: '1',
      choices: [
        { value: '0', label: 'Empty' },
        { value: '1', label: 'One point (second Transfusion empowered)' },
        { value: '2', label: 'Full (first Transfusion empowered)' },
      ],
      affects: ['damage'],
    },
    {
      id: 'eCharge',
      label: 'Tides of Blood charge',
      type: 'select',
      default: '1',
      choices: [
        { value: '0', label: 'Instant release (minimum damage)' },
        { value: '1', label: 'Full charge (1 s)' },
      ],
      affects: ['damage'],
    },
  ],
  notes: [
    'Tides of Blood’s charge is a lockout: Transfusion and Hemoplague wait for its release.',
  ],
  modifiers() {
    return [
      // AP from bonus health at the conversion stage (sees every health source except the pact's own).
      { stat: 'ap', op: 'add', stage: 3, kind: 'kit', source: 'Crimson Pact', value: pactAp },
      // Health from AP after every AP multiplier: 1.6 × (AP − the pact's own AP before multipliers),
      // which gives the wiki's Rabadon's numbers (208% AP + 1.6% bonus health at +30% AP).
      {
        stat: 'health',
        op: 'add',
        stage: 6,
        kind: 'kit',
        source: 'Crimson Pact',
        value: (s) => P_AP_TO_HP * Math.max(0, bonus(s, 'ap') - (s.flatByKind.kit?.ap ?? 0)),
      },
    ];
  },
  hooks: {
    onDamage(sim, d) {
      if (d.effectId !== ID) return;
      if (d.source === 'W · Sanguine Pool') heal(sim, 'Vladimir', 'W', 'W · Sanguine Pool', 0.3 * d.final);
      else if (d.source === 'R · Hemoplague') heal(sim, 'Vladimir', 'R', 'R · Hemoplague', d.final);
    },
    amp(sim, inst) {
      // Hemoplague amplifies all damage but true damage (wiki: listed as a bug), its own included.
      return inst.type !== 'true' && sim.target.hasDebuff(R_DEBUFF) ? R_AMP : 0;
    },
  },
};

export const vladimir: ChampionKit = {
  key: 'Vladimir',
  effect,
  passive: {
    name: 'Crimson Pact',
    icon: kitIcon('Vladimir', 'P'),
    describe(sheet) {
      return [
        `+1 AP per 30 bonus health and +1.6 bonus health per AP (not from each other)`,
        `Total AP ${fmt(sheet.total.ap)}, bonus health ${fmt(bonus(sheet, 'health'))}`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'R', 'Q', 'AA', 'Q', 'W'],
  defaultPriority: ['R', 'Q', 'E', 'AA'],
  abilities: {
    // "Deals 80–160 (+60% AP) magic damage. With 2 Crimson Rush points, the next cast deals 85%
    // increased damage." Each cast generates a point over the cooldown.
    Q: {
      slot: 'Q',
      name: 'Transfusion',
      icon: kitIcon('Vladimir', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx, w) => {
          const f = rushShare(ctx, w, qCd(rank, ctx));
          return [
            { source: 'Q · Transfusion', magic: (1 - f) * qDamage(rank, ctx.sheet) },
            { source: 'Q · Transfusion (empowered)', magic: f * Q_EMPOWER * qDamage(rank, ctx.sheet) },
          ];
        },
        restore: (rank, ctx, w) => {
          const f = rushShare(ctx, w, qCd(rank, ctx));
          const ap = ctx.sheet.total.ap;
          const missing = Math.max(0, 1 - ctx.setting<number>('selfHealthPct') / 100) * ctx.sheet.total.health;
          const extra = 30 + 10 * (Math.min(18, ctx.level) - 1) + ((5 + 0.04 * ap) / 100) * missing;
          return [{ type: 'heal', amount: [20, 25, 30, 35, 40][rank - 1] + 0.35 * ap + f * extra }];
        },
      },
      cast(sim, rank) {
        const empowered = castTransfusion(sim);
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          const raw = qDamage(rank, sim.sheet) * (empowered ? Q_EMPOWER : 1);
          sim.deal(hit(ID, 'Q', empowered ? 'Q · Transfusion (empowered)' : 'Q · Transfusion', 'magic', raw));
          const ap = sim.sheet.total.ap;
          // Empowered: an additional 30–200 (by level) (+5% (+4% per 100 AP) of missing health).
          const extra = empowered ? 30 + 10 * (Math.min(18, sim.level) - 1) + ((5 + 0.04 * ap) / 100) * missingHealth(sim) : 0;
          heal(sim, 'Vladimir', 'Q', 'Q · Transfusion', [20, 25, 30, 35, 40][rank - 1] + 0.35 * ap + extra);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))} (${fmt(Q_EMPOWER * qDamage(rank, sheet))} empowered)`];
      },
    },
    // "Untargetable for 2 s; enemies in the pool take 80–300 (+15% bonus health) magic damage
    // over the duration (a tick every 0.5 s, the first immediately). No attacks or abilities."
    W: {
      slot: 'W',
      name: 'Sanguine Pool',
      icon: kitIcon('Vladimir', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_DURATION,
      analytic: {
        damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }),
        aoe: true,
        hits: W_TICKS,
        cc: 1,
        restore: (rank, ctx) => [{ type: 'heal', amount: 0.3 * wDamage(rank, ctx.sheet) * ctx.mult('magic') }],
      },
      cast(sim, rank) {
        for (let i = 0; i < W_TICKS; i++)
          sim.schedule(i * (W_DURATION / W_TICKS), () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'W', 'W · Sanguine Pool', 'magic', wDamage(rank, sim.sheet) / W_TICKS, ['ability', 'aoe', 'dot']));
          });
        sim.applyCC('slow', W_DURATION);
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))} over 2 s; untargetable`];
      },
    },
    // "Charge for up to 1.5 s (damage ramps over 1 s), then release: 30–90 (+1.5% max health)
    // (+35% AP) up to 60–180 (+6% max health) (+80% AP) magic damage."
    E: {
      slot: 'E',
      name: 'Tides of Blood',
      icon: kitIcon('Vladimir', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: (_rank, _sheet, sim) => (sim ? Number(sim.opt<string>(ID, 'eCharge')) : E_RAMP),
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet, eChargeOf(ctx)) }),
        aoe: true,
        cc: 1,
        lockout: (_rank, ctx) => eChargeOf(ctx),
      },
      cast(sim, rank) {
        const charge = Number(sim.opt<string>(ID, 'eCharge'));
        sim.schedule(charge + E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Tides of Blood', 'magic', eDamage(rank, sim.sheet, charge), ['ability', 'aoe']));
          if (charge >= E_RAMP) sim.applyCC('slow', 0.5);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet, 0))} (instant) to ${fmt(eDamage(rank, sheet, E_RAMP))} (charged 1 s)`];
      },
    },
    // "Infected enemies take 10% increased damage for 4 s, then take 150–350 (+70% AP) magic
    // damage (amplified by Hemoplague itself)."
    R: {
      slot: 'R',
      name: 'Hemoplague',
      icon: kitIcon('Vladimir', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: () => R_CD,
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }),
        aoe: true,
        restore: (rank, ctx) => [{ type: 'heal', amount: rDamage(rank, ctx.sheet) * ctx.mult('magic') }],
      },
      cast(sim, rank) {
        // A hair longer than 4 s so the detonation itself is amplified.
        sim.target.setDebuff(R_DEBUFF, R_DELAY + 1e-6);
        sim.schedule(R_DELAY, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Hemoplague', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`+10% damage taken for 4 s, then ${fmt(rDamage(rank, sheet))} magic (${fmt(rDamage(rank, sheet) * (1 + R_AMP))} amplified)`];
      },
    },
  },
};
