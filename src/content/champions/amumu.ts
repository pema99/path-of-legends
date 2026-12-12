/**
 * Amumu — numbers from CommunityDragon game data (reference/kits/Amumu.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Amumu';

const CURSE = 'amumu.curse';
const CURSE_DURATION = 3;
const CURSE_TRUE = 0.1;

const Q_BASE = [70, 95, 120, 145, 170];
const Q_AP = 0.85;
const Q_RECHARGE = [16, 15, 14, 13, 12];
const Q_STATIC = 3;
const Q_CHARGES = 2;
const Q_CAST = 0.25;
const Q_TRAVEL = 0.4; // ~800 units at 2000 missile speed
const Q_PULL = 0.4; // dash back to the target at 1800 speed

// Despair: per 0.5 s tick, 5 + 0.5–1% (+0.25% per 100 AP) of max health (game data per second ×0.5).
const W_TICK = 0.5;
const W_FLAT = 5;
const W_PCT = [0.005, 0.00625, 0.0075, 0.00875, 0.01];
const W_PCT_AP = 0.000025; // 0.25% per 100 AP

const E_BASE = [65, 95, 125, 155, 185];
const E_AP = 0.5;
const E_CD = [9, 8, 7, 6, 5];
const E_CAST = 0.25;
const E_DR = [5, 7, 9, 11, 13];
const E_DR_RES = 0.03;
const E_DR_CAP = 0.5;

const R_BASE = [200, 300, 400];
const R_AP = 0.8;
const R_CD = [150, 125, 100];
const R_CAST = 0.25;
const R_STUN = 1.5;

const qDamage = (rank: number, ap: number) => rankValue(Q_BASE, rank) + Q_AP * ap;
const eDamage = (rank: number, ap: number) => rankValue(E_BASE, rank) + E_AP * ap;
const rDamage = (rank: number, ap: number) => rankValue(R_BASE, rank) + R_AP * ap;
/** Despair damage per 0.5 s tick. */
export const despairTick = (rank: number, ap: number, maxHp: number) => W_FLAT + (rankValue(W_PCT, rank) + W_PCT_AP * ap) * maxHp;
/** Tantrum's flat physical damage reduction per hit. */
export const tantrumReduction = (rank: number, sheet: StatSheet) =>
  rankValue(E_DR, rank) + E_DR_RES * (bonus(sheet, 'armor') + bonus(sheet, 'mr'));

/**
 * Bandage Toss charges. ENGINE-GAP: no ammo system; charges are tracked here and the slot's
 * cooldown is set to the 3 s static cooldown or the time until the next charge. A simulation
 * that starts mid-combat (analytical DPS) starts with one charge, as in a long fight where the
 * stored charge is already spent; a fight from the start has both.
 */
const qState = simState((sim) => ({ charges: sim.t > 0 ? 1 : Q_CHARGES, rechargeAt: Infinity }));

const hasteFactor = (sim: SimApi) => 100 / (100 + sim.sheet.total.abilityHaste + sim.sheet.total.basicAbilityHaste);

function updateCharges(sim: SimApi, rank: number) {
  const st = sim.state(qState);
  while (st.charges < Q_CHARGES && st.rechargeAt <= sim.t + 1e-9) {
    st.charges++;
    st.rechargeAt = st.charges < Q_CHARGES ? st.rechargeAt + rankValue(Q_RECHARGE, rank) * hasteFactor(sim) : Infinity;
  }
  return st;
}

function curse(sim: SimApi) {
  sim.target.setDebuff(CURSE, CURSE_DURATION);
}

/** Despair ticks over the window (every 0.5 s while toggled on). */
const despairTicks = (ctx: AnalyticContext, w: AnalyticWindow) =>
  ctx.rank('W') > 0 && ctx.opt<boolean>('despair') ? (w.fresh ? Math.floor(w.duration / W_TICK) : w.duration / W_TICK) : 0;
/** Curse uptime: attacks and the ultimate apply it for 3 s; Despair keeps it up once applied. */
const curseUp = (ctx: AnalyticContext, w: AnalyticWindow) => {
  const appliers = w.autos + (w.castsBySlot.R ?? 0);
  if (!(appliers > 0)) return 0;
  if (despairTicks(ctx, w) > 0) return w.fresh ? Math.max(0, 1 - 0.5 / appliers) : 1;
  return uptime(appliers, w, CURSE_DURATION);
};

const effect: Effect = {
  id: ID,
  name: 'Amumu',
  kind: 'kit',
  analytic: {
    late: true,
    damage: (ctx, w) => [
      { source: 'W · Despair', magic: despairTicks(ctx, w) * despairTick(ctx.rank('W'), ctx.sheet.total.ap, ctx.target.maxHealth), aoe: true },
      // Cursed Touch: 10% of magic damage (before resistances) as true damage, Despair's included.
      {
        source: 'Passive · Cursed Touch',
        true: CURSE_TRUE * curseUp(ctx, w) * (ctx.dealtRaw.magic + despairTicks(ctx, w) * despairTick(ctx.rank('W'), ctx.sheet.total.ap, ctx.target.maxHealth)),
      },
    ],
    adjust: (ctx, w) => {
      w.abilityHits += despairTicks(ctx, w);
    },
  },
  options: [
    {
      id: 'despair',
      label: 'Despair (W) toggled on next to the target',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'tantrumHit',
      label: 'Typical physical hit Amumu takes, after armor (for Tantrum)',
      type: 'number',
      default: 100,
      min: 10,
      max: 1000,
      step: 10,
      affects: ['ehp'],
      help: 'Tantrum reduces each physical hit by a flat amount (up to 50%); eHP counts it as a percentage of this hit.',
    },
  ],
  notes: [
    'Despair is on for the whole fight (it ticks from the start; casting W does nothing).',
    "Tantrum's cooldown reduction from being attacked is not modelled.",
    'Bandage Toss starts a fight with both charges, a long fight (analytical DPS) with one.',
  ],
  hooks: {
    init(sim) {
      sim.state(qState); // create the charge state at the simulation's start time
    },
    onAttack(sim) {
      curse(sim);
    },
    onDamage(sim, d) {
      // Cursed targets take 10% of incoming (pre-mitigation) magic damage as bonus true damage.
      if (d.type !== 'magic' || !sim.target.hasDebuff(CURSE)) return;
      sim.deal(hit(ID, 'P', 'Passive · Cursed Touch', 'true', CURSE_TRUE * d.raw, ['proc']));
    },
    periodic: {
      interval: W_TICK,
      fn(sim) {
        const rank = sim.rank('W');
        if (rank <= 0 || !sim.opt<boolean>(ID, 'despair') || !sim.target.targetable) return;
        if (sim.target.hasDebuff(CURSE)) curse(sim); // Despair refreshes existing Curses
        sim.deal(hit(ID, 'W', 'W · Despair', 'magic', despairTick(rank, sim.sheet.total.ap, sim.target.maxHp), ['ability', 'aoe', 'dot']));
      },
    },
  },
  defense(ctx) {
    const rank = ctx.rank('E');
    if (rank <= 0) return undefined;
    // ENGINE-GAP: Tantrum is a flat reduction per physical hit; expressed as a percentage of a
    // typical hit (option), capped at 50%.
    const flat = tantrumReduction(rank, ctx.sheet);
    const dr = Math.min(E_DR_CAP, flat / Math.max(1, ctx.opt<number>('tantrumHit')));
    return {
      reduction: { physical: dr },
      describe: () => [`Tantrum: −${fmt(flat)} per physical hit (≈ ${fmt(dr * 100)}% of a typical hit)`],
    };
  },
};

export const amumu: ChampionKit = {
  key: 'Amumu',
  effect,
  passive: {
    name: 'Cursed Touch',
    icon: kitIcon('Amumu', 'P'),
    describe() {
      return ['Basic attacks and Curse of the Sad Mummy curse the target for 3 s: it takes 10% of magic damage taken as bonus true damage.'];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['Q', 'AA', 'R', 'E', 'AA', 'Q', 'AA', 'E'],
  defaultPriority: ['R', 'Q', 'E', 'AA'],
  abilities: {
    // "Amumu tosses a bandage, dealing 70–170 (+85% AP) magic damage to the first enemy hit and
    // stunning it for 1 s, then pulls himself to it. 2 charges (recharge 16–12 s), 3 s between casts."
    Q: {
      slot: 'Q',
      name: 'Bandage Toss',
      icon: kitIcon('Amumu', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      // Base: the charge recharge time (the long-run cast rate). The cast sets the real cooldown.
      cooldown: (rank) => rankValue(Q_RECHARGE, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet.total.ap) }), cc: 1, immobilize: 1, dash: 1, lockout: () => Q_CAST + Q_TRAVEL + Q_PULL, charges: Q_CHARGES },
      canCast: (sim, rank) => updateCharges(sim, rank).charges > 0,
      cast(sim, rank) {
        const st = updateCharges(sim, rank);
        st.charges = Math.max(0, st.charges - 1);
        if (st.rechargeAt === Infinity) st.rechargeAt = sim.t + rankValue(Q_RECHARGE, rank) * hasteFactor(sim);
        if (st.charges > 0) sim.setCooldown('Q', Q_STATIC);
        else sim.setCooldownRemaining('Q', Math.max(Q_STATIC * hasteFactor(sim), st.rechargeAt - sim.t));
        sim.blockAttacks(Q_CAST + Q_TRAVEL + Q_PULL);
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Bandage Toss', 'magic', qDamage(rank, sim.sheet.total.ap)));
          sim.applyCC('stun', 1);
          sim.dash();
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet.total.ap))}, 1 s stun; 2 charges, ${fmt(rankValue(Q_RECHARGE, rank))} s recharge`];
      },
    },
    // "Toggle: nearby enemies take 5 (+0.5–1% (+0.25% per 100 AP) max health) magic damage every
    // 0.5 s, and their Curses are refreshed."
    W: {
      slot: 'W',
      name: 'Despair',
      icon: kitIcon('Amumu', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => 1,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank, sheet, target) {
        const tick = despairTick(rank, sheet.total.ap, target.maxHealth);
        return [`Magic damage per second: ${fmt(2 * tick)} (${fmt(tick)} every 0.5 s), always on`];
      },
    },
    // "Passive: physical damage taken reduced by 5–13 (+3% bonus armor, +3% bonus MR), up to 50%.
    // Active: 65–185 (+50% AP) magic damage to nearby enemies."
    E: {
      slot: 'E',
      name: 'Tantrum',
      icon: kitIcon('Amumu', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet.total.ap) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Tantrum', 'magic', eDamage(rank, sim.sheet.total.ap), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(eDamage(rank, sheet.total.ap))}`,
          `Physical damage taken: −${fmt(tantrumReduction(rank, sheet), 1)} per hit (max 50%)`,
        ];
      },
    },
    // "Amumu deals 200/300/400 (+80% AP) magic damage to nearby enemies, stuns them for 1.5 s
    // and applies Curse (after the damage)."
    R: {
      slot: 'R',
      name: 'Curse of the Sad Mummy',
      icon: kitIcon('Amumu', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet.total.ap) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Curse of the Sad Mummy', 'magic', rDamage(rank, sim.sheet.total.ap), ['ability', 'aoe']));
          curse(sim);
          sim.applyCC('stun', R_STUN);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet.total.ap))}, 1.5 s stun, applies Curse`];
      },
    },
  },
};
