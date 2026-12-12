/**
 * Nilah — numbers from CommunityDragon game data (reference/kits/Nilah.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Nilah';

const Q_BASE = [0, 10, 20, 30, 40];
const Q_CRIT_SCALING = 0.7;
const Q_ARPEN = 0.3; // percent armor penetration per 1% crit chance
const Q_CD = 4;
const Q_BUFF = 'nilah.q';
const Q_BUFF_DURATION = 4;

const W_CD = [26, 25, 24, 23, 22];
const W_MAGIC_DR = 0.25;

const E_BASE = [60, 70, 80, 90, 100];
const E_BONUS_AD = 0.2;
const E_RECHARGE = [26, 22.5, 19, 15.5, 12];
const E_STATIC = 0.5;
const E_CHARGES = 2;
const E_DASH = 0.2; // 450 units at 2200 speed

const R_TICK = [15, 25, 35];
const R_TICK_BONUS_AD = 0.1;
const R_TICKS = 4;
const R_TICK_INTERVAL = 0.25;
const R_BURST = [125, 225, 325];
const R_BURST_BONUS_AD = 1;
const R_CD = [110, 95, 80];
const R_DURATION = 1; // Nilah can't attack or cast during the whirl

const critChance = (sheet: StatSheet) => Math.min(1, Math.max(0, sheet.total.critChance / 100));

/**
 * Formless Blade's damage: (base + 100% AD), increased by 70% × crit chance × crit damage factor.
 * Game data: × (1 + 0.7 × crit chance × (crit damage − 1)); the game's internal crit damage
 * base makes that +70% at 100% crit (wiki: "0–70%", +21% with Infinity Edge), i.e. the factor
 * here is 1 + bonus crit damage.
 */
export const qDamage = (rank: number, sheet: StatSheet) =>
  (rankValue(Q_BASE, rank) + sheet.total.ad) * (1 + Q_CRIT_SCALING * critChance(sheet) * (1 + sheet.total.critDamage / 100));

/** Cast time: 0.35 s, −0.035 s per 24% bonus attack speed, down to 0.28 s. */
export const qCastTime = (sheet: StatSheet) => Math.max(0.28, 0.35 - 0.035 * (Math.max(0, sheet.total.attackSpeed) / 24));

const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_BONUS_AD * bonus(sheet, 'ad');
const rTick = (rank: number, sheet: StatSheet) => rankValue(R_TICK, rank) + R_TICK_BONUS_AD * bonus(sheet, 'ad');
const rBurst = (rank: number, sheet: StatSheet) => rankValue(R_BURST, rank) + R_BURST_BONUS_AD * bonus(sheet, 'ad');

/**
 * Slipstream charges. ENGINE-GAP: no ammo system; charges are tracked here (as Amumu Q) and the
 * slot's cooldown is set to the 0.5 s static cooldown or the time until the next charge. A
 * long fight (analytical DPS, starting mid-combat) starts with one charge.
 */
const eState = simState((sim) => ({ charges: sim.t > 0 ? 1 : E_CHARGES, rechargeAt: Infinity }));

const hasteFactor = (sim: SimApi) => 100 / (100 + sim.sheet.total.abilityHaste + sim.sheet.total.basicAbilityHaste);

function updateCharges(sim: SimApi, rank: number) {
  const st = sim.state(eState);
  while (st.charges < E_CHARGES && st.rechargeAt <= sim.t + 1e-9) {
    st.charges++;
    st.rechargeAt = st.charges < E_CHARGES ? st.rechargeAt + rankValue(E_RECHARGE, rank) * hasteFactor(sim) : Infinity;
  }
  return st;
}

const effect: Effect = {
  id: ID,
  name: 'Nilah',
  kind: 'kit',
  analytic: {
    stats: (ctx, w: AnalyticWindow) => {
      const up = ctx.rank('Q') > 0 ? uptime(w.castsBySlot.Q ?? 0, w, Q_BUFF_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * byLevel(10, 60, ctx.level), kind: 'kit', source: 'Formless Blade' }] : [];
    },
  },
  options: [
    {
      id: 'wMagicDr',
      label: 'Jubilant Veil (W) magic damage reduction in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: '25% less magic damage for 2.25 s (it also dodges basic attacks, not counted).',
    },
  ],
  notes: ['Slipstream starts a fight with both charges, a long fight (analytical DPS) with one.'],
  modifiers(ctx) {
    if (ctx.rank('Q') <= 0) return [];
    // Formless Blade passive: 0–30% armor penetration from crit chance; % penetration stacks
    // multiplicatively.
    return [
      {
        stat: 'armorPenPct',
        op: 'add',
        stage: 3,
        kind: 'kit',
        source: 'Formless Blade',
        value: (s: StatSheet) => Q_ARPEN * Math.min(100, Math.max(0, s.total.critChance)),
      },
    ];
  },
  hooks: {
    onDamage(sim, d) {
      if (d.effectId !== ID || d.slot !== 'R') return;
      heal(sim, 'Nilah', 'R', 'R · Apotheosis', (0.2 + (0.1 * Math.min(100, sim.sheet.total.critChance)) / 100) * d.final);
    },
    init(sim) {
      sim.state(eState); // create the charge state at the simulation's start time
    },
  },
  defense(ctx) {
    if (ctx.rank('W') <= 0 || !ctx.opt<boolean>('wMagicDr')) return undefined;
    return {
      reduction: { magic: W_MAGIC_DR },
      describe: () => ['Jubilant Veil: 25% magic damage reduction'],
    };
  },
};

export const nilah: ChampionKit = {
  key: 'Nilah',
  effect,
  passive: {
    name: 'Joy Unending',
    icon: kitIcon('Nilah', 'P'),
    describe() {
      return ['Shares experience and amplifies allied heals and shields (no damage).'];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'Q', 'AA', 'AA', 'R', 'E', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'AA'],
  abilities: {
    // "Passive: 0–30% armor penetration (by crit chance). Active: deals 0–40 (+100% AD) physical
    // damage in a line, increased by 0–70% (by crit chance). On hit, Nilah gains 125 range and
    // 10–60% (by level) bonus attack speed for 4 s."
    Q: {
      slot: 'Q',
      name: 'Formless Blade',
      icon: kitIcon('Nilah', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: (_rank, sheet) => (sheet ? qCastTime(sheet) : 0.35),
      analytic: { damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }), aoe: true, lockout: (_rank, ctx) => qCastTime(ctx.sheet) },
      cast(sim, rank) {
        sim.schedule(qCastTime(sim.sheet), () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Formless Blade', 'physical', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.setBuff(Q_BUFF, [{ stat: 'attackSpeed', op: 'add', value: byLevel(10, 60, sim.level), kind: 'kit', source: 'Formless Blade' }], Q_BUFF_DURATION);
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(qDamage(rank, sheet))} (+${fmt(Q_CRIT_SCALING * critChance(sheet) * (1 + sheet.total.critDamage / 100) * 100)}% from crit)`,
          `On hit: +${fmt(byLevel(10, 60, sheet.level))}% attack speed for 4 s`,
          `Passive: ${fmt(Q_ARPEN * Math.min(100, sheet.total.critChance), 1)}% armor penetration`,
        ];
      },
    },
    // "For 2.25 s Nilah dodges basic attacks, takes 25% less magic damage and gains move speed."
    W: {
      slot: 'W',
      name: 'Jubilant Veil',
      icon: kitIcon('Nilah', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['25% magic damage reduction and dodges basic attacks for 2.25 s'];
      },
    },
    // "Nilah dashes through her target, dealing 60–100 (+20% bonus AD) physical damage; 2 charges,
    // 26–12 s recharge, 0.5 s static cooldown. Resets her attack timer."
    E: {
      slot: 'E',
      name: 'Slipstream',
      icon: kitIcon('Nilah', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      // Base: the charge recharge time (the long-run cast rate). The cast sets the real cooldown.
      cooldown: (rank) => rankValue(E_RECHARGE, rank),
      lockout: () => 0,
      analytic: { damage: (rank, ctx) => ({ physical: eDamage(rank, ctx.sheet) }), dash: 1, resets: 1, charges: E_CHARGES },
      canCast: (sim, rank) => updateCharges(sim, rank).charges > 0,
      cast(sim, rank) {
        const st = updateCharges(sim, rank);
        st.charges = Math.max(0, st.charges - 1);
        if (st.rechargeAt === Infinity) st.rechargeAt = sim.t + rankValue(E_RECHARGE, rank) * hasteFactor(sim);
        sim.setCooldownRemaining('E', st.charges > 0 ? E_STATIC : Math.max(E_STATIC, st.rechargeAt - sim.t));
        sim.dash();
        sim.resetAttack();
        sim.schedule(E_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Slipstream', 'physical', eDamage(rank, sim.sheet)));
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDamage(rank, sheet))}; 2 charges, ${fmt(rankValue(E_RECHARGE, rank), 1)} s recharge`];
      },
    },
    // "Over 1 s Nilah hits nearby enemies 4 times for 15/25/35 (+10% bonus AD) physical damage,
    // then deals 125/225/325 (+100% bonus AD) and pulls them in."
    R: {
      slot: 'R',
      name: 'Apotheosis',
      icon: kitIcon('Nilah', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_DURATION,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'R · Apotheosis (whirl)', physical: R_TICKS * rTick(rank, ctx.sheet), aoe: true },
          { source: 'R · Apotheosis', physical: rBurst(rank, ctx.sheet), aoe: true },
        ],
        hits: R_TICKS + 1,
        cc: 1,
        // Heals for a share of its damage.
        restore: (rank, ctx) => [
          {
            type: 'heal',
            amount: (0.2 + (0.1 * Math.min(100, ctx.sheet.total.critChance)) / 100) * (R_TICKS * rTick(rank, ctx.sheet) + rBurst(rank, ctx.sheet)) * ctx.mult('physical'),
          },
        ],
      },
      cast(sim, rank) {
        for (let i = 1; i <= R_TICKS; i++)
          sim.schedule(i * R_TICK_INTERVAL, () => {
            if (sim.target.targetable) sim.deal(hit(ID, 'R', 'R · Apotheosis (whirl)', 'physical', rTick(rank, sim.sheet), ['ability', 'aoe']));
          });
        sim.schedule(R_DURATION, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Apotheosis', 'physical', rBurst(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 3);
        });
      },
      describe(rank, sheet) {
        return [
          `Whirl: 4 × ${fmt(rTick(rank, sheet))} physical, then ${fmt(rBurst(rank, sheet))} physical`,
          `Total: ${fmt(R_TICKS * rTick(rank, sheet) + rBurst(rank, sheet))}`,
        ];
      },
    },
  },
};
