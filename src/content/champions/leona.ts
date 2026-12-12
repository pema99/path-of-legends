/**
 * Leona — values from CommunityDragon game data (reference/kits/Leona.json, patch 16.24),
 * mechanics from the League Wiki.
 */
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Leona';

// Sunlight: 32–151 by level (CDragon ByCharLevel table: 25 + 7 × level)
export const sunlightDamage = (level: number) => 25 + 7 * Math.min(18, Math.max(1, level));

// Shield of Daybreak
const Q_BASE = [10, 35, 60, 85, 110];
const Q_AP = 0.3;
const Q_CD = 5;
const Q_STUN = 1;

// Eclipse
const W_RESIST = [20, 27.5, 35, 42.5, 50];
const W_BONUS_RESIST = 0.2;
const W_BASE = [55, 85, 115, 145, 175];
const W_AP = 0.4;
const W_CD = [14, 13, 12, 11, 10];
const W_DURATION = 3;

// Zenith Blade
const E_BASE = [50, 90, 130, 170, 210];
const E_AP = 0.4;
const E_CD = [12, 10.5, 9, 7.5, 6];
const E_CAST = 0.25;
const E_FLIGHT = 0.3; // ~600 units at 2000 speed; Leona can't attack while the blade flies
const E_ROOT = 0.5;

// Solar Flare
const R_BASE = [150, 225, 300];
const R_AP = 0.8;
const R_CD = [90, 75, 60];
const R_CAST = 0.25;
const R_DELAY = 0.625;
const R_CC = 1.75;

const qBonus = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + W_AP * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AP * sheet.total.ap;

/** An empowered Shield of Daybreak waiting for the next basic attack (identified by its cast time). */
const qState = simState(() => ({ pending: false, castAt: -1 }));

/** Sunlight: an ally detonating the mark right after Leona's ability hits (option). */
function sunlight(sim: SimApi) {
  if (!sim.opt<boolean>(ID, 'allyProcs') || !sim.target.targetable) return;
  sim.deal(hit(ID, 'P', 'Passive · Sunlight', 'magic', sunlightDamage(sim.level), ['proc']));
}

function shieldOfDaybreak(sim: SimApi) {
  sim.applyCC('stun', Q_STUN);
  sunlight(sim);
}

/** Sunlight: an ally's hit on a target Leona's abilities hit (when allies follow up). */
const sunlights = (ctx: AnalyticContext, w: AnalyticWindow) => (ctx.opt<boolean>('allyProcs') ? w.casts : 0);

const effect: Effect = {
  id: ID,
  name: 'Leona',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · Sunlight', magic: sunlights(ctx, w) * sunlightDamage(ctx.level) }],
  },
  options: [
    {
      id: 'wEclipse',
      label: 'Eclipse (W) bonus armor and MR in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
    {
      id: 'allyProcs',
      label: 'An ally detonates Sunlight after each of Leona’s ability hits',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'Leona’s own damage never detonates Sunlight; only allies’ attacks and abilities do.',
    },
    {
      id: 'rCenter',
      label: 'Solar Flare hits with its center (stun instead of slow)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
  ],
  notes: [
    'Eclipse’s flat damage reduction per hit is not counted in eHP.',
    'If no basic attack follows Shield of Daybreak, its bonus damage is still counted.',
  ],
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(qState);
      if (!s.pending || !h.basic) return;
      s.pending = false;
      // The empowered attack doesn't start the attack timer (wiki: a double reset, as Volibear Q).
      sim.resetAttack();
      sim.restartCooldown('Q'); // cooldown starts after the empowered attack (wiki: post-effect)
      h.addOnHit(hit(ID, 'Q', 'Q · Shield of Daybreak', 'magic', qBonus(sim.rank('Q'), sim.sheet)));
      shieldOfDaybreak(sim);
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('wEclipse') || rank <= 0) return undefined;
    const armor = rankValue(W_RESIST, rank) + W_BONUS_RESIST * bonus(ctx.sheet, 'armor');
    const mr = rankValue(W_RESIST, rank) + W_BONUS_RESIST * bonus(ctx.sheet, 'mr');
    return { armor, mr, describe: () => [`Eclipse: +${fmt(armor)} armor, +${fmt(mr)} MR`] };
  },
};

export const leona: ChampionKit = {
  key: 'Leona',
  effect,
  passive: {
    name: 'Sunlight',
    icon: kitIcon('Leona', 'P'),
    describe(_sheet, level) {
      return [`Abilities mark enemies for 2.5 s; an ally's hit detonates the mark for ${fmt(sunlightDamage(level))} magic damage.`];
    },
  },
  defaultMaxOrder: ['W', 'E', 'Q'],
  defaultCombo: ['E', 'Q', 'AA', 'W', 'R', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    /**
     * Shield of Daybreak: the next attack within 6 s deals 10–110 (+30% AP) bonus magic damage
     * and stuns for 1 s. Resets the basic attack timer.
     */
    Q: {
      slot: 'Q',
      name: 'Shield of Daybreak',
      icon: kitIcon('Leona', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: qBonus(rank, ctx.sheet) }),
        resets: 1,
        cc: 1,
        immobilize: 1,
        cycleExtra: (_rank, ctx) => 0.25 / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        const s = sim.state(qState);
        const castAt = sim.t;
        s.pending = true;
        s.castAt = castAt;
        sim.resetAttack();
        // No attack within one attack period (combo without AA, analytical mode): count it anyway.
        sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
          if (!s.pending || s.castAt !== castAt) return;
          s.pending = false;
          sim.restartCooldown('Q'); // cooldown starts after the empowered attack (wiki: post-effect)
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Shield of Daybreak', 'magic', qBonus(rank, sim.sheet)));
          shieldOfDaybreak(sim);
        });
      },
      describe(rank, sheet) {
        return [`Next attack: +${fmt(qBonus(rank, sheet))} magic and a 1 s stun; resets the attack timer`];
      },
    },
    /**
     * Eclipse: for 3 s, 8–24 flat damage reduction and 20–50 (+20% bonus) armor and MR; then
     * 55–175 (+40% AP) magic damage to nearby enemies (extending the guard 3 s if it hits).
     */
    W: {
      slot: 'W',
      name: 'Eclipse',
      icon: kitIcon('Leona', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(W_DURATION, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Eclipse', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe']));
          sunlight(sim);
        });
      },
      describe(rank, sheet) {
        return [
          `Explosion after 3 s: ${fmt(wDamage(rank, sheet))} magic`,
          `+${fmt(rankValue(W_RESIST, rank) + W_BONUS_RESIST * bonus(sheet, 'armor'))} armor, +${fmt(rankValue(W_RESIST, rank) + W_BONUS_RESIST * bonus(sheet, 'mr'))} MR`,
        ];
      },
    },
    /** Zenith Blade: 50–210 (+40% AP) magic damage; Leona dashes to the champion hit and roots it 0.5 s. */
    E: {
      slot: 'E',
      name: 'Zenith Blade',
      icon: kitIcon('Leona', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1, dash: 1, lockout: () => E_CAST + E_FLIGHT },
      cast(sim, rank) {
        sim.blockAttacks(E_CAST + E_FLIGHT);
        sim.schedule(E_CAST + E_FLIGHT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Zenith Blade', 'magic', eDamage(rank, sim.sheet)));
          sim.applyCC('root', E_ROOT);
          sim.dash();
          sunlight(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}`];
      },
    },
    /**
     * Solar Flare: after 0.625 s, 150–300 (+80% AP) magic damage and an 80% slow for 1.75 s;
     * enemies in the center are stunned instead.
     */
    R: {
      slot: 'R',
      name: 'Solar Flare',
      icon: kitIcon('Leona', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        sim.schedule(R_CAST + R_DELAY, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Solar Flare', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC(sim.opt<boolean>(ID, 'rCenter') ? 'stun' : 'slow', R_CC);
          sunlight(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}`];
      },
    },
  },
};
