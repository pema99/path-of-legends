/**
 * Quinn — numbers from CommunityDragon game data (reference/kits/Quinn.json, 16.24),
 * mechanics from the League Wiki.
 */
import { procs, uptime } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Quinn';
const MARK = 'quinn.harrier';
const MARK_DURATION = 4;

const P_AD = 0.4;
const P_CD = 7; // × 0.99^(crit chance %), post-effect (wiki)

const Q_BASE = [65, 100, 135, 170, 205];
const Q_AD = [0.8, 0.85, 0.9, 0.95, 1];
const Q_AP = 0.5;
const Q_CD = [11, 10.5, 10, 9.5, 9];
const Q_CAST = 0.25;
const Q_HIT = 0.6; // cast + travel at 1550 speed

const W_AS = [28, 41, 54, 67, 80];
const W_CD = [50, 45, 40, 35, 30];
const W_DURATION = 2;
const W_BUFF = 'quinn.heightenedSenses';

const E_BASE = [40, 65, 90, 115, 140];
const E_AD = 0.2;
const E_CD = [12, 11, 10, 9, 8];
const E_HIT = 0.2;
const E_LOCKOUT = 0.5; // dash in, leap back; resets the attack timer

const R_BASE = [60, 90, 120];
const R_AD = 0.35;
const R_CD = 3;
const R_CHANNEL = 2;
const R_CAST = 0.25;

/** Harrier bonus damage: 15 → 120 by level (linear), + 40% bonus AD. Can't crit. */
export const harrierDamage = (sheet: StatSheet) => byLevel(15, 120, sheet.level) + P_AD * bonus(sheet, 'ad');
/** Harrier cooldown: 7 × 0.99^(crit chance %), 7 → 2.56 s. */
export const harrierCooldown = (sheet: StatSheet) => P_CD * Math.pow(0.99, Math.min(100, Math.max(0, sheet.total.critChance)));

const qDamage = (rank: number, sheet: StatSheet) =>
  rankValue(Q_BASE, rank) + rankValue(Q_AD, rank) * bonus(sheet, 'ad') + Q_AP * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AD * bonus(sheet, 'ad');
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AD * bonus(sheet, 'ad');

/** Harrier's cooldown (Valor marks the target again once it is over and no mark is up). */
const harrierState = simState(() => ({ readyAt: 0 }));

const mark = (sim: SimApi) => sim.target.setStacks(MARK, 1, MARK_DURATION);

/** Harrier procs: the mark comes back every 7 s (less with crit); Blinding Assault, Vault and Skystrike mark too, when no mark is up (about 40% of the time). */
const harriers = (ctx: AnalyticContext, w: AnalyticWindow) => {
  if (!(w.autos > 0)) return 0;
  const marks = (w.castsBySlot.Q ?? 0) + (w.castsBySlot.E ?? 0) + (w.castsBySlot.R ?? 0);
  return Math.min(w.autos, procs(w.autos, w, harrierCooldown(ctx.sheet)) + 0.4 * marks);
};

const effect: Effect = {
  id: ID,
  name: 'Quinn',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Harrier', physical: harriers(ctx, w) * harrierDamage(ctx.sheet), onHit: true }],
    stats: (ctx, w) => {
      const r = ctx.rank('W');
      const up = r > 0 ? uptime(harriers(ctx, w), w, W_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * rankValue(W_AS, r), kind: 'buff', source: 'Heightened Senses' }] : [];
    },
  },
  options: [
    {
      id: 'rFlying',
      label: 'Behind Enemy Lines already active (R = Skystrike only)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Off: R includes the 2 s channel before Skystrike.',
    },
  ],
  notes: [
    'Valor marks the target as soon as Harrier is off cooldown and no mark is up.',
  ],
  hooks: {
    init(sim) {
      mark(sim);
    },
    periodic: {
      interval: 0.25,
      fn(sim) {
        if (sim.target.getStacks(MARK) === 0 && sim.t >= sim.state(harrierState).readyAt) mark(sim);
      },
    },
    onAttack(sim, h) {
      if (sim.target.getStacks(MARK) === 0) return;
      sim.target.clearStacks(MARK);
      sim.state(harrierState).readyAt = sim.t + harrierCooldown(sim.sheet);
      h.addOnHit(hit(ID, 'P', 'Harrier', 'physical', harrierDamage(sim.sheet), ['onHit']));
      const w = sim.rank('W');
      if (w > 0)
        sim.setBuff(W_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(W_AS, w), kind: 'buff', source: 'Heightened Senses' }], W_DURATION);
    },
  },
};

export const quinn: ChampionKit = {
  key: 'Quinn',
  effect,
  passive: {
    name: 'Harrier',
    icon: kitIcon('Quinn', 'P'),
    describe(sheet) {
      return [
        `Attacks on marked targets: +${fmt(harrierDamage(sheet))} physical (15–120 by level + 40% bonus AD)`,
        `Cooldown: ${fmt(harrierCooldown(sheet), 2)} s (7 s × 0.99 per 1% crit chance)`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['AA', 'Q', 'AA', 'E', 'AA', 'AA'],
  defaultPriority: ['Q', 'E', 'AA'],
  abilities: {
    // "Valor dives, dealing 65–205 (+80–100% bonus AD) (+50% AP) physical damage to nearby enemies,
    // nearsighting the primary target and marking it with Harrier."
    Q: {
      slot: 'Q',
      name: 'Blinding Assault',
      icon: kitIcon('Quinn', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(Q_HIT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Blinding Assault', 'physical', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          mark(sim);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet))}; marks the target with Harrier`];
      },
    },
    // "Passive: attacking a Harrier target grants 28–80% attack speed for 2 s. Active: reveals the area."
    W: {
      slot: 'W',
      name: 'Heightened Senses',
      icon: kitIcon('Quinn', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank) {
        return [`Attacking a Harrier target: +${rankValue(W_AS, rank)}% attack speed for 2 s`];
      },
    },
    // "Quinn dashes to the target, dealing 40–140 (+20% bonus AD) physical damage and marking it,
    // then vaults off. Resets her attack timer; she attacks the target afterwards."
    E: {
      slot: 'E',
      name: 'Vault',
      icon: kitIcon('Quinn', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_LOCKOUT,
      analytic: { damage: (rank, ctx) => ({ physical: eDamage(rank, ctx.sheet) }), dash: 1, resets: 1, cc: 1 },
      cast(sim, rank) {
        sim.dash();
        sim.resetAttack();
        sim.schedule(E_HIT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Vault', 'physical', eDamage(rank, sim.sheet)));
          mark(sim);
          sim.applyCC('slow', 1.5);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDamage(rank, sheet))}; marks the target, resets the attack timer`];
      },
    },
    // "After a 2 s channel Quinn flies with Valor. Skystrike deals 60/90/120 (+35% bonus AD)
    // physical damage to nearby enemies and marks champions hit."
    R: {
      slot: 'R',
      name: 'Behind Enemy Lines',
      icon: kitIcon('Quinn', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: () => R_CD,
      lockout: (_rank, _sheet, sim) => (sim && !sim.opt<boolean>(ID, 'rFlying') ? R_CHANNEL + R_CAST : R_CAST),
      analytic: {
        damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet) }),
        aoe: true,
        lockout: (_rank, ctx) => (ctx.opt<boolean>('rFlying') ? R_CAST : R_CHANNEL + R_CAST),
      },
      cast(sim, rank) {
        const delay = sim.opt<boolean>(ID, 'rFlying') ? R_CAST : R_CHANNEL + R_CAST;
        sim.schedule(delay, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Skystrike', 'physical', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          mark(sim);
        });
      },
      describe(rank, sheet) {
        return [`Skystrike: ${fmt(rDamage(rank, sheet))} physical; marks champions hit`];
      },
    },
  },
};
