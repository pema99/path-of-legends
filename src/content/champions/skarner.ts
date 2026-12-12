/**
 * Skarner — numbers from CommunityDragon game data (reference/kits/Skarner.json, 16.24),
 * mechanics and cast times from the League Wiki.
 */
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Skarner';

const QUAKE = 'skarner.quaking';
const QUAKE_MAX = 3;
const QUAKE_DURATION = 4;
const QUAKE_TICK = 0.5;

const Q_BASE = [10, 20, 30, 40, 50];
const Q_BONUS_AD = 0.9;
const Q_BONUS_HP = 0.03;
const Q_MAX_HP = 0.11;
const Q_AS = [20, 25, 30, 35, 40];
const Q_CD = [8, 6.75, 5.5, 4.25, 3];
const Q_CAST = 0.35; // wiki
const Q_ATTACKS = 3;
const Q_HOLD = 5; // each empowered attack must follow within 5 s
const Q_BUFF = 'skarner.shatteredEarth';
const UPHEAVAL_CAST = 0.25;
const UPHEAVAL_TRAVEL = 0.25; // ~400 units at 1600

const W_BASE = [50, 70, 90, 110, 130];
const W_AP = 0.8;
const W_SHIELD = 0.08; // of max health
const W_CD = [10, 9, 8, 7, 6];
const W_CAST = 0.3; // wiki; Skarner can move (not attack) during it

const E_BASE = [30, 60, 90, 120, 150];
const E_BONUS_AD = 1.2;
const E_MAX_HP = 0.06; // of Skarner's max health
const E_CD = [22, 21, 20, 19, 18];
const E_REFUND = 0.35; // game data RefundPercent 0.65 = cooldown set to 65%
const E_STUN = 1.1;
const E_PIN = 1.0; // grab + drag into the wall

const R_BASE = [150, 250, 350];
const R_CD = [120, 105, 90];
const R_CAST = 0.75;
const R_SUPPRESS = 1.5;

/** Quaking: 5–9% (by level) of max health over its 4 s duration, every 0.5 s. */
export const quakePct = (level: number) => byLevel(5, 9, level) / 100;

const qBonus = (rank: number, s: StatSheet) =>
  rankValue(Q_BASE, rank) + Q_BONUS_AD * bonus(s, 'ad') + Q_BONUS_HP * bonus(s, 'health');
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + W_AP * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_BONUS_AD * bonus(s, 'ad') + E_MAX_HP * s.total.health;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + s.total.ap;

/** The boulder: empowered attacks left and when it drops (5 s after the last use). */
const rock = simState(() => ({ charges: 0, until: -1 }));
const quakeState = simState(() => ({ ticking: false }));
const rockHeld = (sim: SimApi) => {
  const st = sim.state(rock);
  return st.charges > 0 && sim.t <= st.until + 1e-9;
};

function quakeTick(sim: SimApi) {
  const st = sim.state(quakeState);
  if (sim.target.getStacks(QUAKE) < QUAKE_MAX) {
    st.ticking = false;
    return;
  }
  if (sim.target.targetable) {
    const raw = quakePct(sim.level) * (QUAKE_TICK / QUAKE_DURATION) * sim.target.maxHp;
    sim.deal(hit(ID, 'P', 'P · Quaking', 'magic', raw, ['ability', 'dot']));
  }
  sim.schedule(QUAKE_TICK, () => quakeTick(sim), 'dot');
}

/** Apply a Quaking stack (refreshing all); at 3 stacks the target burns while they last. */
function quake(sim: SimApi) {
  const n = sim.target.addStacks(QUAKE, 1, QUAKE_MAX, QUAKE_DURATION);
  const st = sim.state(quakeState);
  if (n >= QUAKE_MAX && !st.ticking) {
    st.ticking = true;
    sim.schedule(QUAKE_TICK, () => quakeTick(sim), 'dot');
  }
}

function dropRock(sim: SimApi) {
  sim.state(rock).charges = 0;
  sim.clearBuff(Q_BUFF);
}

function shatteredEarth(sim: SimApi, rank: number) {
  const st = sim.state(rock);
  st.charges = Q_ATTACKS;
  st.until = sim.t + Q_CAST + Q_HOLD;
  sim.setBuff(Q_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(Q_AS, rank), source: 'Shattered Earth' }], Q_CAST + Q_HOLD);
  sim.resetAttack();
}

/** Upheaval: throw the boulder (ends Shattered Earth; the cooldown restarts). */
function upheaval(sim: SimApi, rank: number, delay: number) {
  dropRock(sim);
  sim.setCooldown('Q', rankValue(Q_CD, rank));
  sim.schedule(delay, () => {
    if (!sim.target.targetable) return;
    const raw = qBonus(rank, sim.sheet) + Q_MAX_HP * sim.target.maxHp;
    sim.deal(hit(ID, 'Q', 'Q · Upheaval', 'physical', raw, ['ability', 'aoe']));
    sim.applyCC('slow', 1);
    quake(sim);
  });
}

/** Shattered Earth attacks per cast: up to three, each within 5 s of the last (before the next cast). */
function rockAttacks(w: AnalyticWindow) {
  const qs = w.castTimes?.Q;
  const n = w.castsBySlot.Q ?? 0;
  if (!qs) return n > 0 ? Math.min(Q_ATTACKS, w.autos / n) : 0;
  const autos = w.autoTimes ?? [];
  let sum = 0;
  qs.forEach((t, i) => {
    let last = t + Q_CAST;
    let k = 0;
    for (const a of autos)
      if (a >= t && a < (qs[i + 1] ?? Infinity) && a <= last + Q_HOLD && k < Q_ATTACKS) {
        k++;
        last = a;
      }
    // With no attack after it, one empowered hit still counts (cast conditions aside).
    sum += Math.max(1, k);
  });
  return sum / Math.max(1, qs.length);
}
/** Quaking burn time: from the third application while they keep coming within 4 s. */
function quakeSeconds(w: AnalyticWindow) {
  if (!w.castTimes) return w.duration;
  const ts = [...(w.autoTimes ?? []), ...(w.castTimes.R ?? []).map((t) => t + R_CAST)].sort((a, b) => a - b);
  let sum = 0;
  let run: number[] = [];
  const close = () => {
    if (run.length >= QUAKE_MAX) sum += Math.floor((run[run.length - 1] + QUAKE_DURATION - run[QUAKE_MAX - 1]) / QUAKE_TICK) * QUAKE_TICK;
    run = [];
  };
  for (const t of ts) {
    if (run.length && t > run[run.length - 1] + QUAKE_DURATION) close();
    run.push(t);
  }
  close();
  return sum;
}

const effect: Effect = {
  id: ID,
  name: 'Skarner',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'P · Quaking', magic: (quakeSeconds(w) / QUAKE_DURATION) * quakePct(ctx.level) * ctx.target.maxHealth }],
  },
  options: [
    {
      id: 'qThrow',
      label: 'Recast Shattered Earth to throw Upheaval',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'Off: the boulder is spent on three empowered attacks. On: pressing Q again throws it (at once in the DPS rotation).',
    },
    {
      id: 'ePin',
      label: 'Ixtal’s Impact pins the target into a wall',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Damage, stun and the 35% cooldown refund only happen when the dragged target hits terrain.',
    },
    {
      id: 'wShield',
      label: 'Seismic Bastion shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Quaking keeps burning as long as its 3 stacks are refreshed.',
    'Ixtal’s Impact grabs the target at once and hits the wall 1 s later.',
  ],
  hooks: {
    onAttack(sim, h) {
      quake(sim);
      if (!h.basic || !rockHeld(sim)) return;
      const st = sim.state(rock);
      const rank = sim.rank('Q');
      st.charges--;
      st.until = sim.t + Q_HOLD;
      // The cooldown restarts on each empowered attack.
      sim.setCooldown('Q', rankValue(Q_CD, rank));
      // Proc damage around the target (no spell effects); the third adds 11% max health.
      const last = st.charges <= 0;
      const raw = qBonus(rank, sim.sheet) + (last ? Q_MAX_HP * sim.target.maxHp : 0);
      sim.deal(hit(ID, 'Q', 'Q · Shattered Earth', 'physical', raw, ['proc', 'aoe']));
      if (last) {
        sim.applyCC('slow', 1);
        dropRock(sim);
      } else {
        sim.setBuff(Q_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(Q_AS, rank), source: 'Shattered Earth' }], Q_HOLD);
      }
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('wShield') || rank <= 0) return undefined;
    const shield = W_SHIELD * ctx.sheet.total.health;
    return { shield, describe: () => [`Seismic Bastion shield: ${fmt(shield)} (8% max health)`] };
  },
};

export const skarner: ChampionKit = {
  key: 'Skarner',
  effect,
  passive: {
    name: 'Threads of Vibration',
    icon: kitIcon('Skarner', 'P'),
    describe(sheet) {
      return [
        'Attacks, Shattered Earth, Upheaval and Impale apply Quaking (4 s, up to 3).',
        `At 3 stacks: ${fmt(quakePct(sheet.level) * 100, 2)}% max health magic damage over 4 s`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['E', 'Q', 'AA', 'W', 'AA', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'AA'],
  abilities: {
    // "Skarner rips a boulder from the ground, empowering his next 3 attacks with 20–40% attack
    // speed and dealing 10–50 (+90% bonus AD) (+3% bonus health) physical damage to surrounding
    // enemies. His final attack deals an additional 11% max health physical damage.
    // Recast: throws the boulder for the same damage + 11% max health." Resets the attack timer.
    // Cooldown starts on cast and restarts on each empowered attack and on Upheaval.
    Q: {
      slot: 'Q',
      name: 'Shattered Earth / Upheaval',
      icon: kitIcon('Skarner', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        // Three empowered attacks; the last adds 11% of max health.
        damage: (rank, ctx, w) => {
          const k = rockAttacks(w);
          return [{ source: 'Q · Shattered Earth', physical: k * qBonus(rank, ctx.sheet) + (k >= Q_ATTACKS - 1e-9 ? Q_MAX_HP * ctx.target.maxHealth : (k / Q_ATTACKS) * Q_MAX_HP * ctx.target.maxHealth), aoe: true }];
        },
        presses: 1,
        resets: 1,
        // The cooldown starts at the last empowered attack.
        cycleExtra: (_rank, ctx) => Q_CAST + (Q_ATTACKS - 1) / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        shatteredEarth(sim, rank);
      },
      recast: {
        window: Q_CAST + Q_HOLD,
        // With the boulder spent and the cooldown back before the window closes, pressing Q
        // starts a new Shattered Earth.
        canRecast: (sim) => (rockHeld(sim) ? sim.opt<boolean>(ID, 'qThrow') : sim.cooldownRemaining('Q') <= 1e-9),
        lockout: (_rank, _sheet, sim) => (sim && !rockHeld(sim) ? Q_CAST : UPHEAVAL_CAST),
        cast(sim, rank) {
          if (rockHeld(sim)) upheaval(sim, rank, UPHEAVAL_CAST + UPHEAVAL_TRAVEL);
          else {
            shatteredEarth(sim, rank);
            sim.setCooldown('Q', rankValue(Q_CD, rank));
          }
        },
      },
      describe(rank, sheet, target) {
        return [
          `Empowered attacks: +${fmt(qBonus(rank, sheet))} physical each, +${fmt(rankValue(Q_AS, rank))}% attack speed`,
          `Third attack / Upheaval: +11% max health (${fmt(Q_MAX_HP * target.maxHealth)})`,
        ];
      },
    },
    // "Skarner gains a shield of 8% max health for 2.5 s and deals 50–130 (+80% AP) magic damage
    // to nearby enemies."
    W: {
      slot: 'W',
      name: 'Seismic Bastion',
      icon: kitIcon('Skarner', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
        restore: (_rank, ctx) => [{ type: 'shield', amount: W_SHIELD * ctx.sheet.total.health, inEhp: ctx.opt<boolean>('wShield') }],
      },
      cast(sim, rank) {
        shield(sim, 'Skarner', 'W', 'W · Seismic Bastion', W_SHIELD * sim.sheet.total.health, { inEhp: sim.opt<boolean>(ID, 'wShield') });
        sim.schedule(W_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Seismic Bastion', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 1);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}; shield ${fmt(W_SHIELD * sheet.total.health)}`];
      },
    },
    // "Skarner charges forward. Colliding into a wall with an enemy in tow deals 30–150 (+120%
    // bonus AD) (+6% max health) physical damage and stuns for 1.1 s." Wall hit: −35% cooldown.
    E: {
      slot: 'E',
      name: 'Ixtal’s Impact',
      icon: kitIcon('Skarner', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_PIN,
      analytic: {
        damage: (rank, ctx) => ({ physical: ctx.opt<boolean>('ePin') ? eDamage(rank, ctx.sheet) : 0 }),
        cc: 2,
        immobilize: 2,
        dash: 1,
        // Pinned into a wall, 35% of the cooldown comes back.
        period: (_rank, ctx, cd) => (ctx.opt<boolean>('ePin') ? cd * (1 - E_REFUND) : cd),
      },
      cast(sim, rank) {
        sim.dash();
        if (!sim.opt<boolean>(ID, 'ePin')) return;
        sim.applyCC('suppress', E_PIN);
        sim.schedule(E_PIN, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Ixtal’s Impact', 'physical', eDamage(rank, sim.sheet)));
          sim.applyCC('stun', E_STUN);
          sim.refundCooldown('E', E_REFUND);
        });
      },
      describe(rank, sheet) {
        return [`Wall pin: ${fmt(eDamage(rank, sheet))} physical and 1.1 s stun; cooldown −35%`];
      },
    },
    // "Skarner's tails lash forward, dealing 150/250/350 (+100% AP) magic damage and suppressing
    // the first 3 champions hit for 1.5 s. If Shattered Earth is active, Upheaval is cast first."
    R: {
      slot: 'R',
      name: 'Impale',
      icon: kitIcon('Skarner', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1 },
      cast(sim, rank) {
        if (rockHeld(sim) && sim.rank('Q') > 0) upheaval(sim, sim.rank('Q'), UPHEAVAL_TRAVEL);
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Impale', 'magic', rDamage(rank, sim.sheet)));
          sim.applyCC('suppress', R_SUPPRESS);
          quake(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}; suppresses for 1.5 s`];
      },
    },
  },
};
