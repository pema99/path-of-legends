/**
 * Corki — numbers from CommunityDragon game data (reference/kits/Corki.json, 16.24),
 * mechanics from the League Wiki.
 */
import { critFactor, uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Corki';

const P_TRUE = 0.2; // of AD, affected by crits

const Q_BASE = [60, 105, 150, 195, 240];
const Q_BAD = 1.25;
const Q_AP = 1;
const Q_CD = [9, 8.5, 8, 7.5, 7];
const Q_CAST = 0.25;
const Q_TRAVEL = 0.4; // bomb speed 1100 over most of its 825 range

const W_BASE = [150, 225, 300, 375, 450]; // maximum damage (5 ticks)
const W_AP = 1.5;
const W_BAD = 2;
const W_CD = [20, 18, 16, 14, 12];
const W_MAX_TICKS = 5;
const W_TICK = 0.5;
const W_DASH = 0.6; // up to 600 units at 650 + move speed

const E_BASE = [80, 130, 180, 230, 280]; // total over 4 s
const E_BAD = 2.4;
const E_CD = 12;
const E_DURATION = 4;
const E_TICKS = 16;
const E_SHRED_PER_STACK = [3, 3.5, 4, 4.5, 5];
const E_SHRED_STACKS = 4;
const E_SHRED_DURATION = 2;
const E_SHRED = 'corki.eShred';

const R_BASE = [100, 190, 280];
const R_BAD = 0.9;
const R_BIG = 2; // every 3rd missile
const R_STATIC = 2;
const R_RECHARGE = 20;
const R_MAX_AMMO = 4;
const R_REFUND = 2; // seconds of recharge per on-hit against champions, × (1 + 2 × crit chance)
const R_CAST = 0.175;
const R_TRAVEL = 0.4; // missile speed 2000 over ~800 units

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_BAD * bonus(s, 'ad') + Q_AP * s.total.ap;
const wMax = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + W_AP * s.total.ap + W_BAD * bonus(s, 'ad');
const eTotal = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_BAD * bonus(s, 'ad');
const rSmall = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_BAD * bonus(s, 'ad');
const rRefund = (s: StatSheet) => R_REFUND * (1 + 2 * Math.min(1, Math.max(0, s.total.critChance / 100)));
const rHaste = (s: StatSheet) => 100 / (100 + s.total.abilityHaste + s.total.ultimateHaste);

/**
 * Missile Barrage ammo. ENGINE-GAP: no ammo system; ammo is tracked here and the slot's
 * cooldown is set to the 2 s static cooldown or the time until the next missile. A simulation
 * that starts mid-combat (analytical long-run DPS) has no stored missiles: each one is fired as
 * it recharges, the recharge shortened by the expected attack refunds, and every missile
 * counts as 4/3 of a small one (every 3rd is a Big One).
 */
const rState = simState((sim) => {
  const steady = sim.t > 0;
  return {
    steady,
    ammo: steady ? 1 : Math.min(R_MAX_AMMO, Math.max(0, Math.floor(sim.opt<number>(ID, 'rAmmo')))),
    rechargeAt: Infinity,
    staticUntil: -1,
    fired: 0,
  };
});

function updateAmmo(sim: SimApi) {
  const st = sim.state(rState);
  if (st.rechargeAt === Infinity && st.ammo < R_MAX_AMMO) st.rechargeAt = sim.t + R_RECHARGE * rHaste(sim.sheet);
  while (st.ammo < R_MAX_AMMO && st.rechargeAt <= sim.t + 1e-9) {
    st.ammo++;
    st.rechargeAt = st.ammo < R_MAX_AMMO ? st.rechargeAt + R_RECHARGE * rHaste(sim.sheet) : Infinity;
  }
  return st;
}

/** Keep the slot's cooldown in line with the ammo: static cooldown, or wait for the next missile. */
function syncCooldown(sim: SimApi) {
  const st = updateAmmo(sim);
  const wait = st.ammo > 0 ? st.staticUntil - sim.t : Math.max(st.staticUntil, st.rechargeAt) - sim.t;
  sim.setCooldownRemaining('R', Math.max(0, wait));
}

const wTicksOf = (ctx: AnalyticContext) => Math.min(W_MAX_TICKS, Math.max(1, Math.floor(ctx.opt<number>('wTicks'))));
/** Missile Barrage: every 3rd missile is The Big One (a combo counts from the first). */
const rMult = (w: AnalyticWindow) => {
  if (!w.fresh) return (2 + R_BIG) / 3;
  const n = Math.round(w.castsBySlot.R ?? 0);
  return n > 0 ? (n + Math.floor(n / 3) * (R_BIG - 1)) / n : 1;
};

const effect: Effect = {
  id: ID,
  name: 'Corki',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'P · Hextech Munitions', true: w.autos * P_TRUE * ctx.sheet.total.ad * critFactor(ctx.sheet), basic: true }],
    // Gatling Gun's armor shred (up to 4 stacks, 2 s), up while it fires.
    shred: (ctx, type, w) =>
      type === 'physical' && ctx.rank('E') > 0
        ? { flat: E_SHRED_STACKS * rankValue(E_SHRED_PER_STACK, ctx.rank('E')) * uptime(w.castsBySlot.E ?? 0, w, E_DURATION + E_SHRED_DURATION) }
        : undefined,
  },
  options: [
    {
      id: 'wTicks',
      label: 'Valkyrie (W) burn ticks on the target',
      type: 'number',
      default: 3,
      min: 1,
      max: W_MAX_TICKS,
      step: 1,
      affects: ['damage'],
      help: 'The fire ticks every 0.5 s, up to 5 times; it lingers 1 s after leaving it.',
    },
    {
      id: 'rAmmo',
      label: 'Missile Barrage missiles stored at fight start',
      type: 'number',
      default: R_MAX_AMMO,
      min: 0,
      max: R_MAX_AMMO,
      step: 1,
      affects: ['damage'],
    },
  ],
  notes: [
    'The Big One counts from the first missile of the fight (it is every 3rd missile).',
    'Gatling Gun hits for its full 4 s.',
  ],
  hooks: {
    init(sim) {
      sim.state(rState); // create the ammo state at the simulation's start time
    },
    onAttack(sim, h) {
      // Hextech Munitions: 20% AD bonus true damage on basic attacks, affected by crits.
      if (h.basic)
        h.addOnHit(hit(ID, 'P', 'P · Hextech Munitions', 'true', P_TRUE * sim.sheet.total.ad * sim.critMultiplier(), ['basic']));
      // On-hit against champions shortens the missile recharge.
      const st = sim.state(rState);
      if (st.steady || sim.rank('R') <= 0) return;
      updateAmmo(sim);
      if (st.rechargeAt !== Infinity) {
        st.rechargeAt -= rRefund(sim.sheet);
        syncCooldown(sim);
      }
    },
    resistReduction(sim) {
      const n = sim.target.getStacks(E_SHRED);
      if (!n) return undefined;
      return { flat: n * rankValue(E_SHRED_PER_STACK, sim.rank('E')) };
    },
  },
};

export const corki: ChampionKit = {
  key: 'Corki',
  effect,
  passive: {
    name: 'Hextech Munitions',
    icon: kitIcon('Corki', 'P'),
    describe(sheet) {
      return [`Basic attacks deal ${fmt(P_TRUE * sheet.total.ad)} bonus true damage (20% AD, can crit)`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['Q', 'R', 'AA', 'E', 'AA', 'R', 'AA', 'W', 'R'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Fires a bomb dealing 60–240 (+125% bonus AD) (+100% AP) magic damage."
    Q: {
      slot: 'Q',
      name: 'Phosphorus Bomb',
      icon: kitIcon('Corki', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (sim.target.targetable) sim.deal(hit(ID, 'Q', 'Q · Phosphorus Bomb', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // "Corki dashes, leaving fire for 2.5 s that deals 30–90 (+40% bonus AD) (+30% AP) magic
    // damage every 0.5 s; 150–450 (+200% bonus AD) (+150% AP) at most."
    W: {
      slot: 'W',
      name: 'Valkyrie',
      icon: kitIcon('Corki', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_DASH,
      analytic: { damage: (rank, ctx) => ({ magic: (wTicksOf(ctx) * wMax(rank, ctx.sheet)) / W_MAX_TICKS }), hits: (_rank, ctx) => wTicksOf(ctx), aoe: true, dash: 1 },
      cast(sim, rank) {
        sim.dash();
        const ticks = Math.min(W_MAX_TICKS, Math.max(1, Math.floor(sim.opt<number>(ID, 'wTicks'))));
        for (let i = 1; i <= ticks; i++)
          sim.schedule(i * W_TICK, () => {
            if (sim.target.targetable)
              sim.deal(hit(ID, 'W', 'W · Valkyrie', 'magic', wMax(rank, sim.sheet) / W_MAX_TICKS, ['ability', 'aoe', 'dot']));
          }, 'dot');
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wMax(rank, sheet) / W_MAX_TICKS)} per 0.5 s tick, ${fmt(wMax(rank, sheet))} for all 5`];
      },
    },
    // "Fires for 4 s, dealing 80–280 (+240% bonus AD) physical damage in total (every 0.25 s).
    // Each hit reduces armor and MR by 3–5 for 2 s, stacking 4 times (12–20)."
    E: {
      slot: 'E',
      name: 'Gatling Gun',
      icon: kitIcon('Corki', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => 0,
      analytic: { damage: (rank, ctx) => ({ physical: eTotal(rank, ctx.sheet) }), hits: E_TICKS, aoe: true },
      cast(sim, rank) {
        const interval = E_DURATION / E_TICKS;
        for (let i = 1; i <= E_TICKS; i++)
          sim.schedule(i * interval, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'E', 'E · Gatling Gun', 'physical', eTotal(rank, sim.sheet) / E_TICKS, ['ability', 'aoe', 'dot']));
            sim.target.addStacks(E_SHRED, 1, E_SHRED_STACKS, E_SHRED_DURATION);
          }, 'dot');
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(eTotal(rank, sheet))} over 4 s`,
          `Armor and MR reduction: up to ${fmt(E_SHRED_STACKS * rankValue(E_SHRED_PER_STACK, rank))}`,
        ];
      },
    },
    // "Fires a missile dealing 100–280 (+90% bonus AD) physical damage; every 3rd is a Big One
    // dealing double. 4 missiles stored, one every 20 s (ability haste applies); 2 s between
    // casts. On-hit against champions shortens the recharge by 2 s (up to 6 s with crit chance)."
    R: {
      slot: 'R',
      name: 'Missile Barrage',
      icon: kitIcon('Corki', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      // Base: the recharge time (the long-run cast rate). The cast sets the real cooldown.
      cooldown: () => R_RECHARGE,
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx, w) => ({ physical: rSmall(rank, ctx.sheet) * rMult(w) }),
        aoe: true,
        charges: R_MAX_AMMO,
        // A missile every 2 s at most; ammo recharges 20 s, 2 s sooner per attack (more with crits).
        period: (_rank, ctx) => {
          const h = rHaste(ctx.sheet);
          return Math.max(R_STATIC * h, (R_RECHARGE * h) / (1 + rRefund(ctx.sheet) * attacksPerSecond(ctx.sheet)));
        },
      },
      canCast: (sim) => updateAmmo(sim).ammo > 0,
      cast(sim, rank) {
        const st = updateAmmo(sim);
        st.ammo = Math.max(0, st.ammo - 1);
        if (st.rechargeAt === Infinity) st.rechargeAt = sim.t + R_RECHARGE * rHaste(sim.sheet);
        st.staticUntil = sim.t + R_STATIC * rHaste(sim.sheet);
        const mult = st.steady ? (2 + R_BIG) / 3 : ++st.fired % 3 === 0 ? R_BIG : 1;
        if (st.steady) {
          // Long run: one missile per recharge, shortened by the expected attack refunds.
          const recharge = (R_RECHARGE * rHaste(sim.sheet)) / (1 + rRefund(sim.sheet) * attacksPerSecond(sim.sheet));
          sim.setCooldownRemaining('R', Math.max(st.staticUntil - sim.t, recharge));
        } else syncCooldown(sim);
        sim.schedule(R_CAST + R_TRAVEL, () => {
          if (!sim.target.targetable) return;
          const source = mult === R_BIG ? 'R · The Big One' : 'R · Missile Barrage';
          sim.deal(hit(ID, 'R', source, 'physical', rSmall(rank, sim.sheet) * mult, ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(rSmall(rank, sheet))}; Big One (every 3rd): ${fmt(R_BIG * rSmall(rank, sheet))}`,
          `4 missiles, one per ${fmt(R_RECHARGE * rHaste(sheet), 1)} s; attacks shorten it by ${fmt(rRefund(sheet), 1)} s`,
        ];
      },
    },
  },
};
