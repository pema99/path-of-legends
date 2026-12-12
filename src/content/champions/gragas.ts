/**
 * Gragas — numbers from CommunityDragon game data (reference/kits/Gragas.json, 16.24),
 * mechanics from the League Wiki.
 */
import { procs } from '../../engine/analytic';
import { attacksPerSecond, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Gragas';

const Q_BASE = [80, 120, 160, 200, 240];
const Q_AP = 0.8;
const Q_CD = [10, 9, 8, 7, 6];
const Q_CAST = 0.25;
const Q_TRAVEL = 0.6; // ~600 units at 1000 speed
const Q_MAX_AMP = 0.5; // up to 150% after 2 s of fermenting
const Q_FERMENT = 2;

const W_BASE = [20, 50, 80, 110, 140];
const W_AP = 0.7;
const W_HP = 0.07; // of the target's max health
const W_DR = [0.1, 0.14, 0.18, 0.22, 0.26]; // + 4% per 100 AP
const W_CD = 5;
const W_CHANNEL = 0.75;
const W_WINDOW = 5;

const E_BASE = [80, 125, 170, 215, 260];
const E_AP = 0.6;
const E_CD = [14, 13.5, 13, 12.5, 12];
const E_DASH = 0.5; // dash speed 900 to the first enemy (~450 units)
const E_REFUND = 0.4;

const R_BASE = [200, 300, 400];
const R_AP = 0.8;
const R_CD = [100, 85, 70];
const R_CAST = 0.25;
const R_TRAVEL = 0.5;

const qMin = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
/** Barrel Roll damage after `ferment` seconds: +25% per second, up to 150%. */
export const qDamage = (rank: number, sheet: StatSheet, ferment: number) =>
  qMin(rank, sheet) * (1 + Q_MAX_AMP * Math.min(1, Math.max(0, ferment) / Q_FERMENT));
const wDamage = (rank: number, sheet: StatSheet, maxHp: number) =>
  rankValue(W_BASE, rank) + W_AP * sheet.total.ap + W_HP * maxHp;
export const wReduction = (rank: number, sheet: StatSheet) => rankValue(W_DR, rank) + 0.0004 * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AP * sheet.total.ap;

/** Drunken Rage's empowered attack, identified by its cast time (-1 = none). */
const st = simState(() => ({ wPendingAt: -1, wExpires: -1, happyAt: -Infinity }));
const happyHourCd = (level: number) => (level >= 16 ? 6 : level >= 11 ? 8 : level >= 6 ? 10 : 12);

function rageHit(sim: SimApi, rank: number) {
  sim.state(st).wPendingAt = -1;
  return hit(ID, 'W', 'W · Drunken Rage', 'magic', wDamage(rank, sim.sheet, sim.target.maxHp), ['ability', 'aoe']);
}

const ferment = (ctx: AnalyticContext) => Number(ctx.opt<string>('qFerment'));

const effect: Effect = {
  id: ID,
  name: 'Gragas',
  kind: 'kit',
  analytic: {
    // Happy Hour: a heal on casting, once per 12–6 s.
    restore: (ctx, w) => [{ type: 'heal', source: 'P · Happy Hour', amount: procs(w.casts, w, happyHourCd(ctx.level)) * 0.055 * ctx.sheet.total.health }],
  },
  options: [
    {
      id: 'qFerment',
      label: 'Barrel Roll fermenting time before detonation',
      type: 'select',
      default: '0',
      choices: [
        { value: '0', label: 'Detonated on arrival (100%)' },
        { value: '1', label: '1 s (125%)' },
        { value: '2', label: '2 s or more (150%)' },
      ],
      affects: ['damage'],
    },
    {
      id: 'wReduction',
      label: 'Drunken Rage damage reduction in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: '10–26% (+4% per 100 AP) less damage taken for 2.5 s after the drink.',
    },
  ],
  notes: [
    'Barrel Roll is one press: thrown, then detonated after the chosen fermenting time.',
    'Body Slam is assumed to hit (its cooldown is refunded by 40%).',
  ],
  hooks: {
    onCast(sim) {
      const s = sim.state(st);
      if (sim.t < s.happyAt + happyHourCd(sim.level)) return;
      s.happyAt = sim.t;
      heal(sim, 'Gragas', 'P', 'P · Happy Hour', 0.055 * sim.sheet.total.health);
    },
    onAttack(sim, h) {
      const s = sim.state(st);
      if (!h.basic || s.wPendingAt < 0 || sim.t > s.wExpires + 1e-9) return;
      h.addOnHit(rageHit(sim, sim.rank('W')));
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (rank <= 0 || !ctx.opt<boolean>('wReduction')) return undefined;
    const dr = wReduction(rank, ctx.sheet);
    return { reduction: { all: dr }, describe: () => [`Drunken Rage: ${fmt(dr * 100, 1)}% damage reduction`] };
  },
};

export const gragas: ChampionKit = {
  key: 'Gragas',
  effect,
  passive: {
    name: 'Happy Hour',
    icon: kitIcon('Gragas', 'P'),
    describe(sheet) {
      return [`Casting an ability heals ${fmt(0.055 * sheet.total.health)} (5.5% max health), every 12 → 6 s by level`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // Drink, slam in, barrel, empowered attack, cask.
  defaultCombo: ['W', 'E', 'Q', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Rolls a cask that explodes for 80–240 (+80% AP) magic damage, increasing up to 150% over
    // the first 2 s after it arrives."
    Q: {
      slot: 'Q',
      name: 'Barrel Roll',
      icon: kitIcon('Gragas', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet, ferment(ctx)) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        const ferment = Number(sim.opt<string>(ID, 'qFerment'));
        sim.schedule(Q_CAST + Q_TRAVEL + ferment, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Barrel Roll', 'magic', qDamage(rank, sim.sheet, ferment), ['ability', 'aoe']));
          sim.applyCC('slow', 2);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet, 0))}–${fmt(qDamage(rank, sheet, Q_FERMENT))} by fermenting time`];
      },
    },
    // "Drinks for 0.75 s, then takes 10–26% (+4% per 100 AP) less damage for 2.5 s; the next
    // attack within 5 s deals 20–140 (+7% target max health) (+70% AP) bonus magic damage in an area."
    W: {
      slot: 'W',
      name: 'Drunken Rage',
      icon: kitIcon('Gragas', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: () => W_CHANNEL,
      analytic: {
        // The empowered attack after the 0.75 s channel; the cooldown starts after it.
        damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet, ctx.target.maxHealth) }),
        aoe: true,
        resets: 1,
        cycleExtra: () => W_CHANNEL,
      },
      cast(sim, rank) {
        sim.schedule(W_CHANNEL, () => {
          sim.restartCooldown('W'); // cooldown starts post-effect (wiki)
          const s = sim.state(st);
          const at = sim.t;
          s.wPendingAt = at;
          s.wExpires = at + W_WINDOW;
          sim.resetAttack();
          // No attack within one attack period (combo without AA, analytical mode): count the
          // bonus damage anyway, as if the attack landed.
          sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
            if (s.wPendingAt !== at || !sim.target.targetable) return;
            sim.deal(rageHit(sim, rank));
          });
        });
      },
      describe(rank, sheet, target) {
        return [
          `Empowered attack: +${fmt(wDamage(rank, sheet, target.maxHealth))} magic (incl. 7% max health)`,
          `Damage reduction: ${fmt(wReduction(rank, sheet) * 100, 1)}% for 2.5 s`,
        ];
      },
    },
    // "Charges forward, dealing 80–260 (+60% AP) magic damage and stunning for 1 s. If it hits,
    // its cooldown is reduced by 40%."
    E: {
      slot: 'E',
      name: 'Body Slam',
      icon: kitIcon('Gragas', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DASH,
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
        dash: 1,
        // Hitting refunds 40% of the cooldown.
        period: (_rank, _ctx, cd) => cd * (1 - E_REFUND) + E_DASH,
      },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(E_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Body Slam', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('stun', 1);
          sim.refundCooldown('E', E_REFUND);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}; 40% cooldown refund on hit`];
      },
    },
    // "Hurls a cask that explodes for 200/300/400 (+80% AP) magic damage, knocking enemies back."
    R: {
      slot: 'R',
      name: 'Explosive Cask',
      icon: kitIcon('Gragas', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(R_CAST + R_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Explosive Cask', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('knockup', 0.5); // knockback
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}`];
      },
    },
  },
};
