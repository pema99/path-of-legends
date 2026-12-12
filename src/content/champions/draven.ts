/**
 * Draven — numbers from CommunityDragon game data (reference/kits/Draven.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Draven/*).
 */
import { critFactor, unfollowed, uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Draven';

// Spinning Axe
const Q_BASE = [40, 45, 50, 55, 60];
const Q_BONUS_AD = [0.75, 0.85, 0.95, 1.05, 1.15];
const Q_CD = [12, 11, 10, 9, 8];
const Q_DURATION = 5.8; // wiki; AxeDuration 5.75 in game data
const Q_MAX_AXES = 2;
const Q_AXE_RETURN = 1.4; // the axe lands ~1.4 s after hitting the target

// Blood Rush
const W_AS = [20, 25, 30, 35, 40];
const W_DURATION = 3;
const W_CD = 12;
const W_BUFF = 'draven.bloodRush';

// Stand Aside
const E_BASE = [75, 110, 145, 180, 215];
const E_BONUS_AD = 0.5;
// Data Dragon and the wiki: 16–12. CDragon's DravenDoubleShot spell still says 18–14.
const E_CD = [16, 15, 14, 13, 12];
const E_CAST = 0.25;

// Whirling Death
const R_BASE = [200, 300, 400];
const R_BONUS_AD = [1.1, 1.3, 1.5];
const R_CD = [100, 90, 80];
const R_CAST = 0.5;
const R_OUT = 0.25; // assumed flight to the target (~500 units at 2000 speed)
const R_BACK = 1.0; // the axes slow, reverse and home back through the target

export const qBonus = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + rankValue(Q_BONUS_AD, rank) * bonus(sheet, 'ad');
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_BONUS_AD * bonus(sheet, 'ad');
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + rankValue(R_BONUS_AD, rank) * bonus(sheet, 'ad');

/** Spinning Axes in hand (and until when they last), and attacks made so far. */
const axes = simState(() => ({ ready: 0, until: -1, attacks: 0 }));

function readyAxe(sim: SimApi) {
  const s = sim.state(axes);
  if (sim.t > s.until) s.ready = 0;
  s.ready = Math.min(Q_MAX_AXES, s.ready + 1);
  s.until = sim.t + Q_DURATION;
}

/** Take an axe in hand for the attack being made, if any. */
function takeAxe(sim: SimApi) {
  const s = sim.state(axes);
  if (s.ready <= 0 || sim.t > s.until) {
    s.ready = 0;
    return false;
  }
  s.ready--;
  return true;
}

/** The axe ricochets and Draven catches it: another Spinning Axe, and Blood Rush is ready again. */
function throwAxe(sim: SimApi) {
  if (!sim.opt<boolean>(ID, 'catchAxes')) return;
  sim.schedule(Q_AXE_RETURN, () => {
    readyAxe(sim);
    if (sim.rank('W') > 0) sim.setCooldownRemaining('W', 0);
  });
}

function executeCheck(sim: SimApi) {
  const threshold = Math.max(0, sim.opt<number>(ID, 'adoration'));
  const hp = sim.target.hp;
  if (hp > 0 && hp <= threshold) sim.deal(hit(ID, 'R', 'R · Execute', 'true', hp));
}

/**
 * Spinning Axe attacks. Caught axes come back 1.4 s after each hit: with two axes juggled, up to
 * 2 / 1.4 axe attacks a second. Not caught: one axe attack per cast.
 */
function axeAttacks(ctx: AnalyticContext, w: AnalyticWindow) {
  const casts = w.castsBySlot.Q ?? 0;
  if (!(casts > 0) || !(w.autos > 0)) return 0;
  if (!ctx.opt<boolean>('catchAxes')) return Math.min(w.autos, casts);
  // In a rotation every cast adds an axe to the juggle (2 in hand, more in the air): all attacks.
  if (!w.fresh) return w.autos;
  const axes = Math.min(Q_MAX_AXES, casts);
  return Math.min(w.autos, (axes / Q_AXE_RETURN) * w.duration);
}
/** Blood Rush: caught axes reset it, so it stays up while juggling. */
const rushUp = (ctx: AnalyticContext, w: AnalyticWindow) =>
  ctx.opt<boolean>('catchAxes') && (w.castsBySlot.Q ?? 0) > 0 && w.used.has('W') ? 1 : uptime(w.castsBySlot.W ?? 0, w, W_DURATION);
const rPasses = (ctx: AnalyticContext) => (ctx.opt<boolean>('rReturn') ? 2 : 1);

const effect: Effect = {
  id: ID,
  name: 'Draven',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Q · Spinning Axe', physical: axeAttacks(ctx, w) * qBonus(Math.max(1, ctx.rank('Q')), ctx.sheet) * critFactor(ctx.sheet), basic: true }],
    stats: (ctx, w) => {
      const up = ctx.rank('W') > 0 ? rushUp(ctx, w) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: rankValue(W_AS, ctx.rank('W')) * up, kind: 'buff', source: 'Blood Rush' }] : [];
    },
  },
  options: [
    {
      id: 'catchAxes',
      label: 'Catch every Spinning Axe',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'A caught axe readies another Spinning Axe and resets Blood Rush’s cooldown.',
    },
    {
      id: 'adoration',
      label: 'Adoration stacks (Whirling Death execute threshold)',
      type: 'number',
      default: 50,
      min: 0,
      max: 1000,
      step: 5,
      affects: ['damage'],
      help: 'Whirling Death executes champions whose health is at or below this number.',
    },
    {
      id: 'rReturn',
      label: 'Whirling Death hits again on its way back',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
  ],
  notes: [
    'Caught axes come back ready 1.4 s after the hit; Draven never has to move for them.',
    'Whirling Death assumes no other units in its path (no damage falloff).',
  ],
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(axes);
      if (!h.basic) return;
      s.attacks++;
      if (!takeAxe(sim)) return;
      // The bonus damage is part of the attack (one instance) and crits with it.
      const b = qBonus(sim.rank('Q'), sim.sheet);
      h.basic.flat += h.basic.canCrit ? b * sim.critMultiplier() : b;
      h.basic.source = 'Q · Spinning Axe';
      throwAxe(sim);
    },
  },
};

export const draven: ChampionKit = {
  key: 'Draven',
  effect,
  passive: {
    name: 'League of Draven',
    icon: kitIcon('Draven', 'P'),
    describe() {
      return ['Caught axes and kills grant Adoration; Whirling Death executes champions below that much health.'];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['Q', 'AA', 'W', 'AA', 'E', 'AA', 'R', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Draven's next basic attack within 5.8 s deals 40–60 (+75–115% bonus AD) bonus physical
    // damage. The axe ricochets; if caught, he readies another. Up to two axes at once."
    Q: {
      slot: 'Q',
      name: 'Spinning Axe',
      icon: kitIcon('Draven', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0,
      analytic: {
        // Its attacks are the passive's; with none after it, the bonus counts once.
        damage: (rank, ctx, w) => [{ source: 'Q · Spinning Axe', physical: unfollowed(w, 'Q') * qBonus(rank, ctx.sheet) * critFactor(ctx.sheet), basic: true }],
        hits: 0,
      },
      cast(sim, rank) {
        readyAxe(sim);
        const s = sim.state(axes);
        const attacksAt = s.attacks;
        // No attack within one attack period (combo without AA, analytical mode): count the bonus anyway.
        sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
          if (s.attacks !== attacksAt || !sim.target.targetable || !takeAxe(sim)) return;
          sim.deal(hit(ID, 'Q', 'Q · Spinning Axe', 'physical', qBonus(rank, sim.sheet) * sim.critMultiplier(), ['basic']));
        });
      },
      describe(rank, sheet) {
        return [`Empowered attack: +${fmt(qBonus(rank, sheet))} physical (can crit); hold up to 2 axes`];
      },
    },
    // "Draven gains 20–40% bonus attack speed for 3 s and decaying movement speed. Catching a
    // Spinning Axe resets Blood Rush's cooldown." No cast time (wiki; game data lists 0.24 s).
    W: {
      slot: 'W',
      name: 'Blood Rush',
      icon: kitIcon('Draven', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim, rank) {
        sim.setBuff(W_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(W_AS, rank), kind: 'buff', source: 'Blood Rush' }], W_DURATION);
      },
      describe(rank) {
        return [`+${fmt(rankValue(W_AS, rank))}% attack speed for 3 s`];
      },
    },
    // "Draven throws a fan of axes dealing 75–215 (+50% bonus AD) physical damage, knocking
    // enemies aside and slowing them for 2 s." Cast time 0.25 s.
    E: {
      slot: 'E',
      name: 'Stand Aside',
      icon: kitIcon('Draven', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: eDamage(rank, ctx.sheet) }), aoe: true, cc: 2, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Stand Aside', 'physical', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('knockup', 0.5);
          sim.applyCC('slow', 2);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDamage(rank, sheet))}`];
      },
    },
    // "Draven hurls two massive axes dealing 200–400 (+110–150% bonus AD) physical damage; on
    // hitting a champion they reverse and deal the same damage again. Champions at or below
    // health equal to Draven's Adoration stacks are executed." Cast time 0.5 s.
    R: {
      slot: 'R',
      name: 'Whirling Death',
      icon: kitIcon('Draven', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => {
          const thr = Math.max(0, ctx.opt<number>('adoration')) / ctx.target.maxHealth;
          const execute = ctx.targetHpEnd <= thr ? ctx.targetHpEnd * ctx.target.maxHealth : 0;
          return [
            { source: 'R · Whirling Death', physical: rPasses(ctx) * rDamage(rank, ctx.sheet), aoe: true },
            { source: 'R · Execute', true: execute },
          ];
        },
        hits: (_rank, ctx) => rPasses(ctx),
      },
      cast(sim, rank) {
        const pass = () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Whirling Death', 'physical', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          executeCheck(sim);
        };
        sim.schedule(R_CAST + R_OUT, pass);
        if (sim.opt<boolean>(ID, 'rReturn')) sim.schedule(R_CAST + R_OUT + R_BACK, pass);
      },
      describe(rank, sheet) {
        return [`Physical damage per pass: ${fmt(rDamage(rank, sheet))} (out and back)`, 'Executes champions at or below Adoration stacks in health'];
      },
    },
  },
};
