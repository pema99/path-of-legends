/**
 * Gangplank — numbers from CommunityDragon game data (reference/kits/Gangplank.json, 16.24),
 * mechanics from the League Wiki.
 */
import { critFactor, procs } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { dot, heal, hit, kitIcon, missingHealth } from './shared';

const ID = 'kit:Gangplank';

// Trial by Fire
const P_CD = 15; // static
const P_TICKS = 10; // every 0.25 s for 2.5 s
const P_INTERVAL = 0.25;

const Q_BASE = [10, 40, 70, 100, 130];
const Q_CD = 4.5;
const Q_CAST = 0.25;
const Q_TRAVEL = 0.24; // ~625 units at 2600 speed

const E_AMMO = [3, 3, 4, 4, 5];
const E_RECHARGE = [17, 16, 15, 14, 13];
const E_BETWEEN = 0.5; // static cooldown between kegs
const E_CAST = 0.25;
const E_CHAMPION_BONUS = [75, 95, 115, 135, 155];
const E_ARMOR_PEN = 0.4;
const KEG_SOURCE = 'E · Powder Keg';

const R_WAVE = [40, 70, 100];
const R_CD = [160, 140, 120];
const R_CAST = 0.25;
const R_DELAY = 0.5; // CannonDelay
const R_WAVES = 12;
const R_WAVES_FAW = 18;
const R_CLUSTER = 3;
const R_CLUSTER_INTERVAL = 2;
const R_CLUSTER_INTERVAL_FAW = 4 / 3;
const R_WAVE_GAP = 0.25;
const R_DD = [120, 210, 300]; // Death's Daughter, true damage

/** Trial by Fire total true damage: 50–250 (by level) + 100% bonus AD over 2.5 s. */
export const burnTotal = (sheet: StatSheet) => byLevel(50, 250, sheet.level) + bonus(sheet, 'ad');
/** Parrrley before crits: 10–130 + 100% AD. */
export const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + sheet.total.ad;
const rWave = (rank: number, sheet: StatSheet) => rankValue(R_WAVE, rank) + 0.1 * sheet.total.ap;
const rDD = (rank: number, sheet: StatSheet) => rankValue(R_DD, rank) + 0.3 * sheet.total.ap;

/**
 * Trial by Fire readiness; Powder Keg charges and the keg waiting to be detonated (by the next
 * Parrrley or basic attack); `pen` is true while a keg explosion is being dealt (40% armor pen).
 */
const st = simState((sim: SimApi) => ({
  burnReadyAt: 0,
  charges: rankValue(E_AMMO, Math.max(1, sim.rank('E'))),
  recharging: false,
  keg: 0, // id of the waiting keg, 0 = none
  kegIds: 0,
  pen: false,
}));

function startRecharge(sim: SimApi) {
  const s = sim.state(st);
  const rank = sim.rank('E');
  if (s.recharging || rank <= 0 || s.charges >= rankValue(E_AMMO, rank)) return;
  s.recharging = true;
  const haste = sim.sheet.total.abilityHaste + sim.sheet.total.basicAbilityHaste;
  sim.schedule(
    (rankValue(E_RECHARGE, rank) * 100) / (100 + haste),
    () => {
      s.recharging = false;
      s.charges++;
      startRecharge(sim);
    },
    'periodic',
  );
}

/** Deal a keg explosion: the triggering hit's damage + bonus vs champions, ignoring 40% armor. */
function explode(sim: SimApi, triggerRaw: number, viaParrrley: boolean) {
  const s = sim.state(st);
  s.burnReadyAt = sim.t; // keg explosions reset Trial by Fire
  const raw = triggerRaw + rankValue(E_CHAMPION_BONUS, sim.rank('E'));
  s.pen = true;
  // ENGINE-GAP: the explosion includes Spellblade damage but no other on-hits; on-hits can't be
  // filtered, so a Parrrley-triggered explosion applies all of them (as Parrrley itself would).
  if (viaParrrley) sim.strike(hit(ID, 'E', KEG_SOURCE, 'physical', raw, ['ability', 'basic', 'aoe']));
  else sim.deal(hit(ID, 'E', KEG_SOURCE, 'physical', raw, ['ability', 'aoe']));
  s.pen = false;
  sim.applyCC('slow', 2);
}

/** A keg's 40% armor penetration on the hit that explodes it, as a damage factor. */
const kegPen = (ctx: AnalyticContext) => {
  const armor = Math.max(0, ctx.target.armor);
  return (100 + armor) / (100 + armor * (1 - E_ARMOR_PEN));
};
/** Kegs: one per charge recharge; each explodes with the next Parrrley (or attack). */
const kegs = (w: AnalyticWindow) => w.castsBySlot.E ?? 0;
const qCrit = (ctx: AnalyticContext, rank: number) => qDamage(rank, ctx.sheet) * critFactor(ctx.sheet);

const effect: Effect = {
  id: ID,
  name: 'Gangplank',
  kind: 'kit',
  analytic: {
    // Trial by Fire: on an attack every 15 s, reset by each keg explosion (attacks exploding a keg don't burn).
    damage: (ctx, w) => {
      const byAttack = Math.max(0, kegs(w) - (w.castsBySlot.Q ?? 0));
      const burns = Math.min(Math.max(0, w.autos - byAttack), Math.max(procs(w.autos, w, P_CD), kegs(w)));
      return [{ source: 'P · Trial by Fire', true: burns * burnTotal(ctx.sheet) }];
    },
  },
  options: [
    {
      id: 'rWaves',
      label: 'Cannon Barrage waves that hit the target',
      type: 'number',
      default: 6,
      min: 0,
      max: R_WAVES_FAW,
      step: 1,
      affects: ['damage'],
      help: '12 waves over 8 s (18 with Fire at Will); targets usually walk out of the zone.',
    },
    {
      id: 'deathsDaughter',
      label: 'Cannon Barrage upgrade: Death’s Daughter',
      type: 'boolean',
      default: false,
      affects: ['damage'],
    },
    {
      id: 'fireAtWill',
      label: 'Cannon Barrage upgrade: Fire at Will',
      type: 'boolean',
      default: false,
      affects: ['damage'],
    },
  ],
  notes: [
    'A Powder Keg explodes on the target with the next Parrrley or basic attack (its decay time is ignored).',
    'Chained kegs hit the target once, so one keg is placed at a time.',
  ],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return; // Parrrley doesn't apply Trial by Fire
      const s = sim.state(st);
      if (s.keg) {
        // Gangplank attacks the keg; its explosion carries the attack's damage to the target.
        // ENGINE-GAP: other effects' on-hits from this attack still land on the target.
        s.keg = 0;
        s.burnReadyAt = sim.t;
        s.pen = true;
        h.basic.flat += rankValue(E_CHAMPION_BONUS, sim.rank('E'));
        h.basic.source = KEG_SOURCE;
        sim.applyCC('slow', 2);
        return;
      }
      if (sim.t + 1e-9 < s.burnReadyAt) return;
      s.burnReadyAt = sim.t + P_CD;
      dot(sim, hit(ID, 'P', 'P · Trial by Fire', 'true', burnTotal(sim.sheet) / P_TICKS), P_TICKS, P_INTERVAL);
    },
    onDamage(sim, d) {
      // The keg's armor penetration applies to the explosion only, not the on-hits that follow.
      if (d.source === KEG_SOURCE) sim.state(st).pen = false;
    },
    resistReduction(sim, type) {
      if (type === 'physical' && sim.state(st).pen) return { pct: E_ARMOR_PEN };
      return undefined;
    },
  },
};

export const gangplank: ChampionKit = {
  key: 'Gangplank',
  effect,
  passive: {
    name: 'Trial by Fire',
    icon: kitIcon('Gangplank', 'P'),
    describe(sheet) {
      return [
        `Every 15 s, the next attack burns for ${fmt(burnTotal(sheet))} true damage over 2.5 s`,
        'Powder Keg explosions reset the cooldown.',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // Keg, shoot it, burn with an attack, barrage, second keg detonated by an attack.
  defaultCombo: ['E', 'Q', 'AA', 'R', 'E', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'AA', 'W'],
  abilities: {
    // "Gangplank shoots the target for 10–130 (+100% AD) physical damage. Applies on-hit effects
    // and can critically strike."
    Q: {
      slot: 'Q',
      name: 'Parrrley',
      icon: kitIcon('Gangplank', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: qCrit(ctx, rank) }), attacks: 1 },
      cast(sim, rank) {
        // Parrrley is aimed at a waiting keg when there is one: it's claimed now, so an attack
        // landing before the shot doesn't detonate it.
        const s = sim.state(st);
        const atKeg = s.keg !== 0;
        s.keg = 0;
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          const raw = qDamage(rank, sim.sheet) * sim.critMultiplier();
          if (atKeg) explode(sim, raw, true);
          else sim.strike(hit(ID, 'Q', 'Q · Parrrley', 'physical', raw, ['ability', 'basic']));
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet))} (can crit, applies on-hit)`];
      },
    },
    // "Cleanses crowd control and heals." No damage.
    W: {
      slot: 'W',
      name: 'Remove Scurvy',
      icon: kitIcon('Gangplank', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue([22, 20, 18, 16, 14], rank),
      lockout: () => 0.25,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [
          { type: 'heal', amount: [45, 70, 95, 120, 145][rank - 1] + 0.9 * ctx.sheet.total.ap + 0.13 * Math.max(0, 1 - ctx.setting<number>('selfHealthPct') / 100) * ctx.sheet.total.health },
        ],
      },
      cast(sim, rank) {
        heal(sim, 'Gangplank', 'W', 'W · Remove Scurvy', [45, 70, 95, 120, 145][rank - 1] + 0.9 * sim.sheet.total.ap + 0.13 * missingHealth(sim));
      },
      describe(rank, sheet) {
        return [`Cleanses crowd control; heals ${fmt([45, 70, 95, 120, 145][rank - 1] + 0.9 * sheet.total.ap)} + 13% missing health`];
      },
    },
    // "Places a keg (3–5 charges, 17–13 s recharge). When Gangplank attacks it, it explodes,
    // dealing the attack's damage to nearby enemies (+75–155 physical vs champions, ignoring 40%
    // of their armor) and slowing them."
    E: {
      slot: 'E',
      name: 'Powder Keg',
      icon: kitIcon('Gangplank', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      noHaste: true,
      cooldown: () => E_BETWEEN,
      lockout: () => E_CAST,
      analytic: {
        // The explosion's bonus, and its armor penetration on the Parrrley exploding it.
        damage: (rank, ctx) => {
          const trigger = ctx.rank('Q') > 0 ? qCrit(ctx, ctx.rank('Q')) : ctx.sheet.total.ad * critFactor(ctx.sheet);
          const bonusRaw = rankValue(E_CHAMPION_BONUS, rank);
          return { physical: bonusRaw * kegPen(ctx) + trigger * (kegPen(ctx) - 1) };
        },
        aoe: true,
        cc: 1,
        charges: 3,
        period: (rank, ctx) => (rankValue(E_RECHARGE, rank) * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste),
      },
      canCast(sim) {
        const s = sim.state(st);
        return s.charges > 0 && !s.keg;
      },
      cast(sim) {
        const s = sim.state(st);
        s.charges = Math.max(0, s.charges - 1);
        startRecharge(sim);
        const id = ++s.kegIds;
        sim.schedule(E_CAST, () => {
          s.keg = id;
          // No Parrrley or attack detonates it within an attack period (combo without them,
          // analytical mode): count it as detonated by a basic attack.
          sim.schedule(1.5 / attacksPerSecond(sim.sheet), () => {
            if (s.keg !== id || !sim.target.targetable) return;
            s.keg = 0;
            explode(sim, sim.sheet.total.ad * sim.critMultiplier(), false);
          });
        });
      },
      describe(rank, sheet) {
        return [
          `Explosion: the triggering hit + ${fmt(rankValue(E_CHAMPION_BONUS, rank))} physical vs champions, ignoring 40% armor`,
          `Attack-detonated: ${fmt(sheet.total.ad + rankValue(E_CHAMPION_BONUS, rank))}; ${rankValue(E_AMMO, rank)} charges, ${rankValue(E_RECHARGE, rank)} s recharge`,
        ];
      },
    },
    // "12 waves over 8 s, each 40/70/100 (+10% AP) magic damage. Death's Daughter: a cannonball
    // after the first cluster for 120/210/300 (+30% AP) true damage. Fire at Will: 18 waves."
    R: {
      slot: 'R',
      name: 'Cannon Barrage',
      icon: kitIcon('Gangplank', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => {
          const total = ctx.opt<boolean>('fireAtWill') ? R_WAVES_FAW : R_WAVES;
          const waves = Math.min(total, Math.max(0, Math.round(ctx.opt<number>('rWaves'))));
          return [
            { source: 'R · Cannon Barrage', magic: waves * rWave(rank, ctx.sheet) },
            { source: 'R · Death’s Daughter', true: ctx.opt<boolean>('deathsDaughter') ? rDD(rank, ctx.sheet) : 0 },
          ];
        },
        aoe: true,
        hits: R_WAVES,
        cc: 1,
      },
      cast(sim, rank) {
        const faw = sim.opt<boolean>(ID, 'fireAtWill');
        const total = faw ? R_WAVES_FAW : R_WAVES;
        const interval = faw ? R_CLUSTER_INTERVAL_FAW : R_CLUSTER_INTERVAL;
        const hits = Math.min(total, Math.max(0, Math.round(sim.opt<number>(ID, 'rWaves'))));
        for (let i = 0; i < hits; i++) {
          const t = R_CAST + R_DELAY + Math.floor(i / R_CLUSTER) * interval + (i % R_CLUSTER) * R_WAVE_GAP;
          sim.schedule(t, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'R', 'R · Cannon Barrage', 'magic', rWave(rank, sim.sheet), ['ability', 'aoe']));
            sim.applyCC('slow', 0.5);
          });
        }
        if (sim.opt<boolean>(ID, 'deathsDaughter'))
          sim.schedule(R_CAST + R_DELAY + (R_CLUSTER - 1) * R_WAVE_GAP + R_WAVE_GAP, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'R', 'R · Death’s Daughter', 'true', rDD(rank, sim.sheet), ['ability', 'aoe']));
            sim.applyCC('slow', 1);
          });
      },
      describe(rank, sheet) {
        return [
          `Per wave: ${fmt(rWave(rank, sheet))} magic (12 waves, ${fmt(12 * rWave(rank, sheet))} total)`,
          `Death’s Daughter: ${fmt(rDD(rank, sheet))} true`,
        ];
      },
    },
  },
};
