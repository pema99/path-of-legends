/**
 * Azir — values from CommunityDragon game data (reference/kits/Azir.json, 16.24), mechanics from
 * the League Wiki (V26.23).
 */
import { critFactor } from '../../engine/analytic';
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Azir';

// Conquering Sands (AzirQWrapper)
const Q_BASE = [75, 95, 115, 135, 155];
const Q_AP = [0.35, 0.4, 0.45, 0.5, 0.55];
const Q_CD = [14, 12, 10, 8, 6];
const Q_CAST = 0.25;
const Q_TRAVEL = 0.3; // soldiers dash at 1600 speed

// Arise!
const W_BASE = [50, 65, 80, 95, 110];
const W_AP = [0.35, 0.425, 0.5, 0.575, 0.65];
const W_LEVEL_FROM = 10; // +8 per level from level 10 (0–72)
const W_LEVEL_PER = 8;
const W_STATIC_CD = 1.5;
const W_RECHARGE = [12, 10.5, 9, 7.5, 6];
const W_CHARGES = 2;
const W_CAST = 0.25;
const SOLDIER_DURATION = 10;
const SOLDIER_ON_HIT = 0.67; // on-hit / on-attack effects at 67% (V26.23)
const EXTRA_SOLDIER = 0.25; // further soldiers on the same target: 25% damage, no on-hit

// Shifting Sands (AzirEWrapper)
const E_BASE = [70, 110, 150, 190, 230];
const E_AP = 0.6;
const E_SHIELD = [70, 110, 150, 190, 230];
const E_SHIELD_AP = 0.6;
const E_CD = [22, 20.5, 19, 17.5, 16];
const E_DASH = 0.25; // 1700 speed

// Emperor's Divide
const R_BASE = [200, 400, 600];
const R_AP = 0.75;
const R_CD = [120, 105, 90];
const R_CAST = 0.5;

/** One Sand Soldier's attack: 50–110 (+0–72 by level) (+35–65% AP) magic damage. */
export const soldierDamage = (rank: number, sheet: StatSheet) =>
  rankValue(W_BASE, rank) + W_LEVEL_PER * Math.max(0, sheet.level - W_LEVEL_FROM + 1) + rankValue(W_AP, rank) * sheet.total.ap;
const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + rankValue(Q_AP, rank) * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap;
const eShield = (rank: number, sheet: StatSheet) => rankValue(E_SHIELD, rank) + E_SHIELD_AP * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AP * sheet.total.ap;

const hasteFactor = (sim: SimApi) => 100 / (100 + sim.sheet.total.abilityHaste + sim.sheet.total.basicAbilityHaste);

/**
 * Soldiers (expiry times) and Arise! charges. ENGINE-GAP: no ammo system; charges are tracked
 * here and the slot's cooldown is set to the static 1.5 s or the time until the next charge.
 * A simulation starting mid-combat (analytical DPS) assumes one soldier is kept up all along.
 */
const st = simState((sim) => ({
  soldiers: sim.t > 0 ? [Infinity] : ([] as number[]),
  charges: sim.t > 0 ? 1 : W_CHARGES,
  rechargeAt: Infinity,
  /** Time of the last soldier attack: its item on-hits are scaled to 67%. */
  soldierHitAt: -1,
}));

function soldiers(sim: SimApi) {
  const s = sim.state(st);
  s.soldiers = s.soldiers.filter((until) => until >= sim.t);
  return s.soldiers.length;
}

function updateCharges(sim: SimApi, rank: number) {
  const s = sim.state(st);
  while (s.charges < W_CHARGES && s.rechargeAt <= sim.t + 1e-9) {
    s.charges++;
    s.rechargeAt = s.charges < W_CHARGES ? s.rechargeAt + rankValue(W_RECHARGE, rank) * hasteFactor(sim) : Infinity;
  }
  return s;
}

/** Shifting Sands hitting a champion readies a soldier (an Arise! charge). */
function grantCharge(sim: SimApi) {
  const rank = sim.rank('W');
  if (rank <= 0) return;
  const s = updateCharges(sim, rank);
  if (s.charges >= W_CHARGES) return;
  s.charges++;
  if (s.charges >= W_CHARGES) s.rechargeAt = Infinity;
  sim.setCooldownRemaining('W', Math.min(sim.cooldownRemaining('W'), W_STATIC_CD * hasteFactor(sim)));
}

const haste = (ctx: AnalyticContext, base: number) => (base * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);
/** Shifting Sands hitting a champion readies a soldier charge. */
const eRefund = (ctx: AnalyticContext) => (ctx.opt<boolean>('eHitsChampion') && ctx.rank('E') > 0 ? 1 / haste(ctx, rankValue(E_CD, ctx.rank('E'))) : 0);
/** Soldiers on the target: in a DPS rotation, those alive (10 s each); in a combo, those summoned. */
const soldiersOn = (ctx: AnalyticContext, w: AnalyticWindow) => {
  if (ctx.rank('W') <= 0 || !w.used.has('W')) return 0;
  const up = w.fresh ? (w.castsBySlot.W ?? 0) : SOLDIER_DURATION * (w.castsBySlot.W ?? 0);
  return Math.min(Math.max(1, Math.round(ctx.opt<number>('soldiersInRange'))), up);
};

const effect: Effect = {
  id: ID,
  name: 'Azir',
  kind: 'kit',
  analytic: {
    // With a soldier up, attacks are soldier attacks: magic, no crits, on-hit effects at 67%.
    autoAttack: (ctx, w) => {
      const n = soldiersOn(ctx, w);
      if (n < 1) return ctx.sheet.total.ad * critFactor(ctx.sheet);
      return { source: 'W · Sand Soldier', magic: soldierDamage(ctx.rank('W'), ctx.sheet) * (1 + EXTRA_SOLDIER * (n - 1)) };
    },
    adjust: (ctx, w) => {
      if (soldiersOn(ctx, w) >= 1) w.attacks -= (1 - SOLDIER_ON_HIT) * w.autos;
    },
  },
  options: [
    {
      id: 'soldiersInRange',
      label: 'Sand Soldiers that reach the target (most)',
      type: 'number',
      default: 2,
      min: 1,
      max: 3,
      step: 1,
      affects: ['damage'],
      help: 'Soldiers attacking the same target: the first deals full damage, each further one 25%.',
    },
    {
      id: 'eHitsChampion',
      label: 'Shifting Sands hits a champion (readies a soldier)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'eShield',
      label: 'Shifting Sands shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Every attack with a soldier up is a soldier attack (the target is always in its range).',
    'Analytical DPS assumes one soldier is always up.',
  ],
  hooks: {
    init(sim) {
      sim.state(st); // created at fight start: mid-combat starts get the standing soldier
    },
    onAttack(sim, h) {
      const rank = sim.rank('W');
      const n = rank > 0 ? Math.min(soldiers(sim), Math.max(1, Math.round(sim.opt<number>(ID, 'soldiersInRange')))) : 0;
      if (n <= 0 || !h.basic) return;
      sim.state(st).soldierHitAt = sim.t;
      h.basic.multiplier = 0;
      h.basic.canCrit = false;
      h.basic.type = 'magic';
      h.basic.flat = soldierDamage(rank, sim.sheet) * (1 + EXTRA_SOLDIER * (n - 1));
      h.basic.source = 'W · Sand Soldier';
    },
    // Soldier attacks apply other effects' on-hits at 67%.
    amp(sim, inst) {
      if (inst.effectId === ID || !inst.tags.includes('onHit')) return 0;
      return sim.state(st).soldierHitAt === sim.t ? SOLDIER_ON_HIT - 1 : 0;
    },
  },
  defense(ctx) {
    const rank = ctx.rank('E');
    if (!ctx.opt<boolean>('eShield') || rank <= 0) return undefined;
    const shield = eShield(rank, ctx.sheet);
    return { shield, describe: () => [`Shifting Sands: ${fmt(shield)} shield`] };
  },
};

export const azir: ChampionKit = {
  key: 'Azir',
  effect,
  passive: {
    name: 'Shurima’s Legacy',
    icon: kitIcon('Azir', 'P'),
    describe() {
      return ['Builds a Sun Disc turret from a destroyed turret. No champion damage modelled.'];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['W', 'AA', 'E', 'Q', 'R', 'W', 'AA', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'E', 'AA'],
  abilities: {
    /**
     * Conquering Sands: soldiers dash to a location, dealing 75–155 (+35–55% AP) magic damage
     * (once per target however many soldiers) and slowing by 25%. Needs a soldier.
     */
    Q: {
      slot: 'Q',
      name: 'Conquering Sands',
      icon: kitIcon('Azir', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      canCast: (sim) => soldiers(sim) > 0,
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Conquering Sands', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 1);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}. Needs a Sand Soldier.`];
      },
    },
    /**
     * Arise!: summon a Sand Soldier for 10 s. Azir's attacks on enemies near a soldier become
     * soldier attacks: 50–110 (+0–72 by level) (+35–65% AP) magic damage, applying on-hit at
     * 67%; further soldiers on the same target deal 25%. 2 charges (recharge 12–6 s), 1.5 s
     * between casts.
     */
    W: {
      slot: 'W',
      name: 'Arise!',
      icon: kitIcon('Azir', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      // Base: the charge recharge time (the long-run cast rate). The cast sets the real cooldown.
      cooldown: (rank) => rankValue(W_RECHARGE, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: () => ({}),
        hits: 0,
        charges: W_CHARGES,
        period: (_rank, ctx, cd) => 1 / (1 / cd + eRefund(ctx)),
      },
      canCast: (sim, rank) => updateCharges(sim, rank).charges > 0,
      cast(sim, rank) {
        const s = updateCharges(sim, rank);
        s.charges = Math.max(0, s.charges - 1);
        if (s.rechargeAt === Infinity) s.rechargeAt = sim.t + rankValue(W_RECHARGE, rank) * hasteFactor(sim);
        if (s.charges > 0) sim.setCooldown('W', W_STATIC_CD);
        else sim.setCooldownRemaining('W', Math.max(W_STATIC_CD * hasteFactor(sim), s.rechargeAt - sim.t));
        sim.schedule(W_CAST, () => sim.state(st).soldiers.push(sim.t + SOLDIER_DURATION));
      },
      describe(rank, sheet) {
        return [
          `Soldier attack: ${fmt(soldierDamage(rank, sheet))} magic (+25% per extra soldier)`,
          `2 charges, ${fmt(rankValue(W_RECHARGE, rank), 1)} s recharge; soldiers last 10 s`,
        ];
      },
    },
    /**
     * Shifting Sands: shield 70–230 (+60% AP) for 1.5 s and dash to a soldier, dealing 70–230
     * (+60% AP) magic damage; hitting a champion stops the dash and readies a soldier.
     */
    E: {
      slot: 'E',
      name: 'Shifting Sands',
      icon: kitIcon('Azir', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DASH,
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }),
        dash: 1,
        restore: (rank, ctx) => [{ type: 'shield', amount: eShield(rank, ctx.sheet), inEhp: ctx.opt<boolean>('eShield') }],
      },
      canCast: (sim) => soldiers(sim) > 0,
      cast(sim, rank) {
        sim.dash();
        shield(sim, 'Azir', 'E', 'E · Shifting Sands', eShield(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'eShield') });
        sim.schedule(E_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Shifting Sands', 'magic', eDamage(rank, sim.sheet)));
          if (sim.opt<boolean>(ID, 'eHitsChampion')) grantCharge(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}; shield ${fmt(eShield(rank, sheet))} for 1.5 s`];
      },
    },
    /** Emperor's Divide: a wall of soldiers charges, dealing 200/400/600 (+75% AP) magic damage and knocking back. */
    R: {
      slot: 'R',
      name: 'Emperor’s Divide',
      icon: kitIcon('Azir', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Emperor’s Divide', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('knockup', 1); // knock-back (airborne)
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}`];
      },
    },
  },
};
