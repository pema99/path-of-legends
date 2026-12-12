/**
 * Nocturne — numbers from CommunityDragon game data (reference/kits/Nocturne.json, 16.24),
 * mechanics from the League Wiki.
 */
import { critFactor, procs, uptime } from '../../engine/analytic';
import { simState, totalCritDamage, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { dot, heal, hit, kitIcon } from './shared';

const ID = 'kit:Nocturne';

const P_CD = 12;
const P_CHAMP_CDR = 3; // AAChampMonsterCDR: each attack on a champion lowers the cooldown by 3 s
const P_AD = 1.2; // TotalDamageNoCritADRatio
const P_AD_CRIT = 1.1; // TotalDamageCritADRatio: a critical Umbra Blades deals 110% AD × crit damage

const Q_BASE = [65, 105, 145, 185, 225];
const Q_BONUS_AD = 0.85;
const Q_CD = 8;
const Q_CAST = 0.25;
const Q_TRAVEL = 0.3; // ~500 units at 1600 speed
const Q_TRAIL_AD = [15, 25, 35, 45, 55];
const Q_TRAIL_DURATION = 5;
const TRAIL_BUFF = 'nocturne.trail';

const W_AS = [30, 35, 40, 45, 50];
const W_CD = [20, 18, 16, 14, 12];
const W_DOUBLE_DURATION = 5;
const W_BUFF = 'nocturne.wDouble';

const E_BASE = [80, 125, 170, 215, 260];
const E_CD = [15, 14, 13, 12, 11];
const E_TICKS = 4;
const E_INTERVAL = 0.5;
const E_FEAR = [1.25, 1.5, 1.75, 2, 2.25];

const R_BASE = [150, 275, 400];
const R_BONUS_AD = 1.2;
const R_CD = [160, 130, 100]; // ddragonCooldown (game data base field says 140/115/90)
const R_RECAST_DELAY = 0.25;
const R_DASH = 0.3; // ~550 units at 1800 dash speed

const bonusAd = (sheet: StatSheet) => sheet.total.ad - sheet.base.ad;
const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_BONUS_AD * bonusAd(sheet);
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_BONUS_AD * bonusAd(sheet);

/** Umbra Blades is ready at this time (attacks on champions pull it 3 s closer). */
const pState = simState(() => ({ readyAt: 0 }));

/**
 * Umbra Blades' attack multiplier with expected crits: 120% AD, or 110% AD × crit damage on a
 * crit (so crits gain less than a normal attack). `critChance` is 0..1.
 */
export const umbraMultiplier = (critChance: number, critDamage: number) =>
  P_AD * (1 - critChance) + P_AD_CRIT * critDamage * critChance;

/** Umbra Blades: an attack every 12 s, 3 s sooner per other attack. */
const umbras = (w: AnalyticWindow) => (w.autos > 0 ? procs(w.autos, w, P_CD / (1 + P_CHAMP_CDR * (w.autos / w.duration))) : 0);
const umbraExtra = (ctx: AnalyticContext) => {
  const s = ctx.sheet;
  return s.total.ad * (umbraMultiplier(Math.min(1, s.total.critChance / 100), totalCritDamage(s)) - critFactor(s));
};

const effect: Effect = {
  id: ID,
  name: 'Nocturne',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · Umbra Blades', physical: umbras(w) * umbraExtra(ctx), basic: true }],
    restore: (ctx, w) => [{ type: 'heal', source: 'Passive · Umbra Blades', amount: umbras(w) * (byLevel(13, 32, ctx.level) + 0.3 * ctx.sheet.total.ap) }],
    stats: (ctx, w) => {
      const mods = [];
      const q = ctx.rank('Q');
      const trail = q > 0 && ctx.opt<boolean>('onTrail') ? uptime(w.castsBySlot.Q ?? 0, w, Q_CAST + Q_TRAVEL + Q_TRAIL_DURATION) : 0;
      if (trail > 0) mods.push({ stat: 'ad' as const, op: 'add' as const, value: trail * rankValue(Q_TRAIL_AD, q), kind: 'buff' as const, source: 'Dusk Trail' });
      const r = ctx.rank('W');
      const shroud = r > 0 && ctx.opt<boolean>('wBlocks') ? uptime(w.castsBySlot.W ?? 0, w, W_DOUBLE_DURATION) : 0;
      if (shroud > 0) mods.push({ stat: 'attackSpeed' as const, op: 'add' as const, value: shroud * rankValue(W_AS, r), kind: 'buff' as const, source: 'Shroud of Darkness' });
      return mods;
    },
  },
  options: [
    {
      id: 'onTrail',
      label: 'Fight on the Dusk Trail after Duskbringer (bonus AD)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Duskbringer’s trail grants 15–55 bonus AD for 5 s while Nocturne stands on it.',
    },
    {
      id: 'wBlocks',
      label: 'Shroud of Darkness blocks an ability (double attack speed)',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'When the spell shield blocks an ability, the passive attack speed doubles for 5 s.',
    },
  ],
  notes: [
    'Umbra Blades is ready at fight start.',
    'Paranoia’s dash is launched as soon as possible (0.25 s), from ~550 units away.',
  ],
  modifiers(ctx) {
    const rank = ctx.rank('W');
    if (rank <= 0) return [];
    return [{ stat: 'attackSpeed', op: 'add', value: rankValue(W_AS, rank), kind: 'kit', source: 'Shroud of Darkness' }];
  },
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      const st = sim.state(pState);
      if (sim.t >= st.readyAt) {
        // The empowered attack is the basic attack itself at 120% AD (110% AD × crit damage on a crit).
        const critChance = Math.min(1, sim.sheet.total.critChance / 100);
        h.basic.multiplier = umbraMultiplier(critChance, totalCritDamage(sim.sheet));
        h.basic.canCrit = false;
        h.basic.source = 'Passive · Umbra Blades';
        st.readyAt = sim.t + P_CD;
        heal(sim, 'Nocturne', 'P', 'Passive · Umbra Blades', byLevel(13, 32, sim.level) + 0.3 * sim.sheet.total.ap);
      } else {
        st.readyAt -= P_CHAMP_CDR;
      }
    },
  },
};

function launch(sim: SimApi, rank: number) {
  sim.schedule(R_RECAST_DELAY + R_DASH, () => {
    sim.dash();
    if (!sim.target.targetable) return;
    sim.deal(hit(ID, 'R', 'R · Paranoia', 'physical', rDamage(rank, sim.sheet)));
  });
}

export const nocturne: ChampionKit = {
  key: 'Nocturne',
  effect,
  passive: {
    name: 'Umbra Blades',
    icon: kitIcon('Nocturne', 'P'),
    describe(sheet) {
      return [
        `Every 12 s the next attack deals ${fmt(P_AD * sheet.total.ad)} physical (120% AD) to the target and nearby enemies`,
        'Attacks on champions reduce the cooldown by 3 s.',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['R', 'Q', 'AA', 'E', 'AA', 'AA', 'AA', 'Q', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Throws a shadow blade dealing 65–225 (+85% bonus AD) physical damage and leaving a Dusk
    // Trail for 5 s. On the trail Nocturne gains 15–55 bonus AD." Cast time 0.25 s, cooldown 8 s.
    Q: {
      slot: 'Q',
      name: 'Duskbringer',
      icon: kitIcon('Nocturne', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Duskbringer', 'physical', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          // The trail's bonus AD doesn't increase the blade's own damage.
          if (sim.opt<boolean>(ID, 'onTrail'))
            sim.setBuff(
              TRAIL_BUFF,
              [{ stat: 'ad', op: 'add', value: rankValue(Q_TRAIL_AD, rank), kind: 'buff', source: 'Dusk Trail' }],
              Q_TRAIL_DURATION,
            );
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(qDamage(rank, sheet))}`,
          `Dusk Trail: +${fmt(rankValue(Q_TRAIL_AD, rank))} AD for 5 s`,
        ];
      },
    },
    // "Passive: 30–50% bonus attack speed. Active: spell shield for 1.5 s; if it blocks an ability,
    // the passive attack speed is doubled for 5 s."
    W: {
      slot: 'W',
      name: 'Shroud of Darkness',
      icon: kitIcon('Nocturne', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: (sim) => sim.opt<boolean>(ID, 'wBlocks'),
      cast(sim, rank) {
        if (!sim.opt<boolean>(ID, 'wBlocks')) return;
        sim.setBuff(
          W_BUFF,
          [{ stat: 'attackSpeed', op: 'add', value: rankValue(W_AS, rank), kind: 'buff', source: 'Shroud of Darkness' }],
          W_DOUBLE_DURATION,
        );
      },
      describe(rank) {
        return [`Passive: +${fmt(rankValue(W_AS, rank))}% attack speed (doubled for 5 s after blocking an ability)`];
      },
    },
    // "Deals 80–260 (+100% AP) magic damage over 2 s, then fears the target for 1.25–2.25 s if the
    // tether isn't broken." 4 ticks every 0.5 s.
    E: {
      slot: 'E',
      name: 'Unspeakable Horror',
      icon: kitIcon('Nocturne', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), hits: E_TICKS, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        dot(sim, hit(ID, 'E', 'E · Unspeakable Horror', 'magic', eDamage(rank, sim.sheet) / E_TICKS), E_TICKS, E_INTERVAL);
        sim.schedule(E_TICKS * E_INTERVAL, () => {
          if (sim.target.targetable) sim.applyCC('fear', rankValue(E_FEAR, rank));
        });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(eDamage(rank, sheet))} over 2 s, then fear ${fmt(rankValue(E_FEAR, rank), 2)} s`,
        ];
      },
    },
    // "Nearsights enemies for 6 s; recast (after 0.25 s) to dash to a champion, dealing
    // 150/275/400 (+120% bonus AD) physical damage on arrival." Cast and dash modelled as one action.
    R: {
      slot: 'R',
      name: 'Paranoia',
      icon: kitIcon('Nocturne', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_RECAST_DELAY + R_DASH,
      analytic: { damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet) }), dash: 1 },
      cast(sim, rank) {
        launch(sim, rank);
      },
      describe(rank, sheet) {
        return [`Physical damage on arrival: ${fmt(rDamage(rank, sheet))}`];
      },
    },
  },
};
