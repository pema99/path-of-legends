/**
 * Teemo — numbers from CommunityDragon game data (reference/kits/Teemo.json, 16.24),
 * mechanics from the League Wiki.
 */
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Teemo';

const SURPRISE_BUFF = 'teemo.surprise';
const SURPRISE_DURATION = 5;

const Q_BASE = [80, 125, 170, 215, 260];
const Q_AP = 0.7;
const Q_CD = 7;
const Q_CAST = 0.25;
const Q_TRAVEL = 0.25; // ~600 units at 2500 speed

const W_CD = 14;

const E_IMPACT = [9, 23, 37, 51, 65];
const E_IMPACT_AP = 0.3;
const E_IMPACT_AD = 0.05;
const E_TICK = [6, 12, 18, 24, 30];
const E_TICK_AP = 0.1;
const E_TICK_AD = 0.025;
const E_DURATION = 4;

const R_BASE = [200, 325, 450];
const R_AP = 0.5; // game data APRatioPerTick × AP, total over the 4 s
const R_RECHARGE = [35, 30, 25];
const R_AMMO = [3, 4, 5];
const R_STATIC = 0.25;
const R_CAST = 0.25;
const R_TRIGGER = 0.5 + 1; // toss to the target's feet (~500 units at 1000 speed), then 1 s arm time
const R_DURATION = 4;
const R_TICKS = 16; // every 0.25 s

/** Element of Surprise: 20/40/60/80% bonus attack speed at levels 1/5/10/15. */
export const surpriseAs = (level: number) => 20 * (1 + (level >= 5 ? 1 : 0) + (level >= 10 ? 1 : 0) + (level >= 15 ? 1 : 0));
const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
export const eImpact = (rank: number, sheet: StatSheet) =>
  rankValue(E_IMPACT, rank) + E_IMPACT_AP * sheet.total.ap + E_IMPACT_AD * bonus(sheet, 'ad');
export const eTick = (rank: number, sheet: StatSheet) =>
  rankValue(E_TICK, rank) + E_TICK_AP * sheet.total.ap + E_TICK_AD * bonus(sheet, 'ad');
export const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AP * sheet.total.ap;

/**
 * Toxic Shot poison (refreshed by attacks, one tick per second while it lasts); the current
 * mushroom poison (a new one replaces it); Noxious Trap ammo. ENGINE-GAP: no ammo system; ammo is
 * tracked here and the slot's cooldown set to 0.25 s or the time until the next mushroom.
 */
const st = simState((sim) => ({
  poisonUntil: -1,
  ticking: false,
  rPoison: 0,
  ammo: rankValue(R_AMMO, Math.max(1, sim.rank('R'))),
  rechargeAt: Infinity,
}));

const ultHaste = (sim: SimApi) => 100 / (100 + sim.sheet.total.abilityHaste + sim.sheet.total.ultimateHaste);

function updateAmmo(sim: SimApi, rank: number) {
  const s = sim.state(st);
  const max = rankValue(R_AMMO, rank);
  while (s.ammo < max && s.rechargeAt <= sim.t + 1e-9) {
    s.ammo++;
    s.rechargeAt = s.ammo < max ? s.rechargeAt + rankValue(R_RECHARGE, rank) * ultHaste(sim) : Infinity;
  }
  return s;
}

function poisonTick(sim: SimApi) {
  const s = sim.state(st);
  const rank = sim.rank('E');
  if (sim.t > s.poisonUntil + 1e-9 || rank <= 0) {
    s.ticking = false;
    return;
  }
  if (sim.target.targetable) sim.deal(hit(ID, 'E', 'E · Toxic Shot (poison)', 'magic', eTick(rank, sim.sheet), ['ability', 'dot']));
  if (sim.t + 1 <= s.poisonUntil + 1e-9) sim.schedule(1, () => poisonTick(sim), 'dot');
  else s.ticking = false;
}

/** Toxic Shot poison: ticks every second until 4 s after the last attack. */
function poisonTicks(w: AnalyticWindow) {
  const ts = w.autoTimes;
  if (!ts) return w.autos > 0 ? w.duration : 0;
  if (!ts.length) return 0;
  return Math.floor(ts[ts.length - 1] + E_DURATION - ts[0] + 1e-9);
}

const effect: Effect = {
  id: ID,
  name: 'Teemo',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const r = ctx.rank('E');
      if (r <= 0) return [];
      return [
        { source: 'E · Toxic Shot', magic: w.autos * eImpact(r, ctx.sheet), onHit: true },
        { source: 'E · Toxic Shot (poison)', magic: poisonTicks(w) * eTick(r, ctx.sheet) },
      ];
    },
    // Element of Surprise: the first 5 s of a fight.
    stats: (ctx, w) => {
      const up = ctx.opt<boolean>('surprise') && w.fresh && w.duration > 0 ? Math.min(1, SURPRISE_DURATION / w.duration) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * surpriseAs(ctx.level), kind: 'buff', source: 'Element of Surprise' }] : [];
    },
  },
  options: [
    {
      id: 'surprise',
      label: 'Fight starts from invisibility (Element of Surprise)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: '20–80% bonus attack speed (by level) for 5 s after leaving invisibility.',
    },
    {
      id: 'rHits',
      label: 'The target steps on Noxious Trap',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Mushrooms thrown at the target trigger once armed (1 s).',
    },
  ],
  notes: [
    'Noxious Trap is thrown at the target and triggers as soon as it arms.',
    'Toxic Shot poison ticks every second until 4 s after the last attack.',
  ],
  hooks: {
    init(sim) {
      sim.state(st); // full ammo at fight start
      if (sim.opt<boolean>(ID, 'surprise'))
        sim.setBuff(SURPRISE_BUFF, [{ stat: 'attackSpeed', op: 'add', value: surpriseAs(sim.level), kind: 'buff', source: 'Element of Surprise' }], SURPRISE_DURATION);
    },
    onAttack(sim, h) {
      const rank = sim.rank('E');
      if (rank <= 0) return;
      h.addOnHit(hit(ID, 'E', 'E · Toxic Shot', 'magic', eImpact(rank, sim.sheet), ['onHit']));
      const s = sim.state(st);
      s.poisonUntil = sim.t + E_DURATION;
      if (!s.ticking) {
        s.ticking = true;
        sim.schedule(1, () => poisonTick(sim), 'dot');
      }
    },
  },
};

export const teemo: ChampionKit = {
  key: 'Teemo',
  effect,
  passive: {
    name: 'Guerrilla Warfare',
    icon: kitIcon('Teemo', 'P'),
    describe(sheet) {
      return [`Leaving invisibility: +${fmt(surpriseAs(sheet.level))}% attack speed for 5 s`];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['Q', 'AA', 'R', 'AA', 'AA', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'AA'],
  abilities: {
    // "Teemo deals 80–260 (+70% AP) magic damage and blinds the target."
    Q: {
      slot: 'Q',
      name: 'Blinding Dart',
      icon: kitIcon('Teemo', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }) },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Blinding Dart', 'magic', qDamage(rank, sim.sheet)));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}; blinds`];
      },
    },
    // Move Quick: movement speed only.
    W: {
      slot: 'W',
      name: 'Move Quick',
      icon: kitIcon('Teemo', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Movement speed (no damage).'];
      },
    },
    // "Attacks deal 9–65 (+30% AP) (+5% bonus AD) bonus magic damage on-hit and poison the target for
    // 6–30 (+10% AP) (+2.5% bonus AD) magic damage per second for 4 s." (game data; refreshes)
    E: {
      slot: 'E',
      name: 'Toxic Shot',
      icon: kitIcon('Teemo', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => 1, // passive ability (Data Dragon 0)
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank, sheet) {
        return [
          `On-hit: ${fmt(eImpact(rank, sheet))} magic, then ${fmt(eTick(rank, sheet))} per second for 4 s (${fmt(4 * eTick(rank, sheet))})`,
        ];
      },
    },
    // "Teemo throws a mushroom trap that arms after 1 s. When stepped on it deals 200–450 (+50% AP)
    // magic damage over 4 s and slows." 3–5 mushrooms, one every 35–25 s; 0.25 s between throws.
    R: {
      slot: 'R',
      name: 'Noxious Trap',
      icon: kitIcon('Teemo', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      // Base: the ammo recharge time (the long-run cast rate). The cast sets the real cooldown.
      cooldown: (rank) => rankValue(R_RECHARGE, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: ctx.opt<boolean>('rHits') ? rDamage(rank, ctx.sheet) : 0 }),
        aoe: true,
        hits: R_TICKS,
        cc: 1,
        // Ammo: back to back in a combo.
        charges: 3,
      },
      canCast: (sim, rank) => updateAmmo(sim, rank).ammo > 0,
      cast(sim, rank) {
        const s = updateAmmo(sim, rank);
        s.ammo = Math.max(0, s.ammo - 1);
        if (s.rechargeAt === Infinity) s.rechargeAt = sim.t + rankValue(R_RECHARGE, rank) * ultHaste(sim);
        if (s.ammo > 0) sim.setCooldown('R', R_STATIC);
        else sim.setCooldownRemaining('R', Math.max(R_STATIC * ultHaste(sim), s.rechargeAt - sim.t));
        if (!sim.opt<boolean>(ID, 'rHits')) return;
        sim.schedule(R_CAST + R_TRIGGER, () => {
          if (!sim.target.targetable) return;
          // The poison doesn't stack: a new mushroom replaces the running one.
          const id = ++s.rPoison;
          const perTick = rDamage(rank, sim.sheet) / R_TICKS;
          sim.applyCC('slow', R_DURATION);
          for (let i = 1; i <= R_TICKS; i++)
            sim.schedule(
              (i * R_DURATION) / R_TICKS,
              () => {
                if (s.rPoison !== id || !sim.target.targetable) return;
                sim.deal(hit(ID, 'R', 'R · Noxious Trap', 'magic', perTick, ['ability', 'aoe', 'dot']));
              },
              'dot',
            );
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))} over 4 s; ${rankValue(R_AMMO, rank)} mushrooms, ${rankValue(R_RECHARGE, rank)} s recharge`];
      },
    },
  },
};
