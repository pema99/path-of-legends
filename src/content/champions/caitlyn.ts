/**
 * Caitlyn — numbers from CommunityDragon game data (reference/kits/Caitlyn.json, patch 16.24),
 * mechanics from the League Wiki (Template:Data_Caitlyn/*).
 */
import { bonus, simState, type ChampionKit, type Effect, type StatSheet, totalCritDamage, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Caitlyn';

// Headshot
const HS_STACKS = 5; // AttacksPerHeadshot: at 5 stacks the next attack is a Headshot
const HS_CRIT_SCALING = 0.8; // CriticalStrikeScaling
const HS_WINDOW = 1.8; // trapped / netted targets can be Headshot within 1.8 s

// Piltover Peacemaker
const Q_BASE = [50, 95, 140, 185, 230];
const Q_AD = [1.25, 1.45, 1.65, 1.85, 2.05]; // tADRatio (total AD)
const Q_CD = [10, 9, 8, 7, 6];
const Q_CAST = 0.625;

// Yordle Snap Trap
const W_BONUS = [35, 80, 125, 170, 215]; // trap Headshot bonus, + 30% bonus AD
const W_RECHARGE = [26, 22, 18, 14, 10]; // ammoRechargeTime
const W_CAST = 0.25;
const W_ARM = 1;
const W_ROOT = 1.5;

// 90 Caliber Net
const E_BASE = [80, 130, 180, 230, 280];
const E_CD = [16, 14, 12, 10, 8];
const E_CAST = 0.15;

// Ace in the Hole
const R_BASE = [300, 475, 650];
const R_CD = 90;
const R_CAST = 0.375;
const R_CHANNEL = 1;
const R_CRIT_MOD = 0.3; // CriticalStrikeModifier

const critChance = (s: StatSheet) => Math.min(1, Math.max(0, s.total.critChance / 100));

/**
 * Headshot bonus damage as a ratio of AD: 60 / 70 / 80% at levels 1 / 7 / 13, + 80% × crit chance
 * × (crit damage − 1). Game data; the wiki's "0–80% by crit chance" assumes the old 200% crit damage.
 */
export const headshotRatio = (s: StatSheet) =>
  (s.level >= 13 ? 0.8 : s.level >= 7 ? 0.7 : 0.6) + HS_CRIT_SCALING * critChance(s) * (totalCritDamage(s) - 1);

const trapBonus = (rank: number, s: StatSheet) => rankValue(W_BONUS, rank) + 0.3 * bonus(s, 'ad');
const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + rankValue(Q_AD, rank) * s.total.ad;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + 0.8 * s.total.ap;
const rBase = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + bonus(s, 'ad');
/** Ace in the Hole: × (1 + 30% × crit chance × (crit damage − 1)). */
const rCritMult = (s: StatSheet) => 1 + R_CRIT_MOD * critChance(s) * (totalCritDamage(s) - 1);

/** Headshot stacks; extra Headshots granted by a trap or the net (available until). */
const st = simState((sim) => ({ stacks: Number(sim.opt<number>(ID, 'startStacks')), trapUntil: -1, netUntil: -1 }));

/** Headshots: each trap and net gives one; otherwise every attack after 5 stacks (1 per attack, 2 in brush). */
function headshots(ctx: AnalyticContext, w: AnalyticWindow) {
  const trap = ctx.opt<boolean>('trapHits') ? Math.min(w.autos, w.castsBySlot.W ?? 0) : 0;
  const net = Math.min(w.autos - trap, w.castsBySlot.E ?? 0);
  const rest = Math.max(0, w.autos - trap - net);
  const build = Math.ceil(HS_STACKS / (ctx.opt<boolean>('brush') ? 2 : 1));
  const normal = w.fresh
    ? Math.floor((rest + Math.min(build, Math.floor(Number(ctx.opt<number>('startStacks')) / (ctx.opt<boolean>('brush') ? 2 : 1)))) / (build + 1))
    : rest / (build + 1);
  return { trap, other: net + normal };
}

const effect: Effect = {
  id: ID,
  name: 'Caitlyn',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const h = headshots(ctx, w);
      const per = headshotRatio(ctx.sheet) * ctx.sheet.total.ad;
      return [
        { source: 'Headshot', physical: h.other * per, basic: true },
        { source: 'Headshot (trap)', physical: h.trap * (per + trapBonus(Math.max(1, ctx.rank('W')), ctx.sheet)), basic: true },
      ];
    },
  },
  options: [
    {
      id: 'startStacks',
      label: 'Headshot stacks at fight start',
      type: 'number',
      default: 0,
      min: 0,
      max: HS_STACKS,
      step: 1,
      affects: ['damage'],
      help: 'At 5 stacks the next attack is a Headshot.',
    },
    {
      id: 'brush',
      label: 'Attacking from brush (double Headshot stacks)',
      type: 'boolean',
      default: false,
      affects: ['damage'],
    },
    {
      id: 'trapHits',
      label: 'The target steps on Yordle Snap Trap',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'The trap arms after 1 s and roots the target, granting an extra Headshot with bonus damage.',
    },
  ],
  notes: [
    'A trap is sprung by the target 1 s after it is placed (as soon as it arms).',
    'Yordle Snap Trap charges are modelled as a cooldown equal to the recharge time.',
  ],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      const s = sim.state(st);
      let bonusFlat = 0;
      if (s.trapUntil >= sim.t) {
        s.trapUntil = -1;
        bonusFlat = trapBonus(sim.rank('W'), sim.sheet);
      } else if (s.netUntil >= sim.t) {
        s.netUntil = -1;
      } else if (s.stacks >= HS_STACKS) {
        s.stacks = 0;
      } else {
        s.stacks = Math.min(HS_STACKS, s.stacks + (sim.opt<boolean>(ID, 'brush') ? 2 : 1));
        return;
      }
      // Only the attack's own damage crits; the Headshot bonus is added after the crit roll.
      h.basic.flat += headshotRatio(sim.sheet) * sim.sheet.total.ad + bonusFlat;
      h.basic.source = bonusFlat ? 'Headshot (trap)' : 'Headshot';
    },
  },
};

export const caitlyn: ChampionKit = {
  key: 'Caitlyn',
  effect,
  passive: {
    name: 'Headshot',
    icon: kitIcon('Caitlyn', 'P'),
    describe(sheet) {
      const r = headshotRatio(sheet);
      return [
        `Every 6th attack, and once on a trapped or netted target: +${fmt(r * 100)}% AD = ${fmt(r * sheet.total.ad)} physical`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  // Trap, net, attack (net Headshot), Peacemaker, attack (trap Headshot), finish with the ult.
  defaultCombo: ['W', 'E', 'AA', 'Q', 'AA', 'AA', 'R'],
  defaultPriority: ['R', 'W', 'E', 'Q', 'AA'],
  abilities: {
    // "Caitlyn revs up for 0.625 s, then fires a piercing shot dealing 50–230 (+125–205% AD) physical
    // damage (60% to later targets)." Dealing damage resets her attack timer (wiki: bug).
    Q: {
      slot: 'Q',
      name: 'Piltover Peacemaker',
      icon: kitIcon('Caitlyn', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }), aoe: true, resets: 1 },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Piltover Peacemaker', 'physical', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.resetAttack();
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet))} (${fmt(qDamage(rank, sheet) * 0.6)} to later targets)`];
      },
    },
    // "Caitlyn places a trap that arms after 1 s. The next enemy champion to step on it is rooted for
    // 1.5 s and takes 35–215 (+30% bonus AD) bonus damage from the next Headshot." 3–5 charges,
    // one every 26–10 s.
    W: {
      slot: 'W',
      name: 'Yordle Snap Trap',
      icon: kitIcon('Caitlyn', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      // ENGINE-GAP: no ammo; the cooldown is the charge recharge time.
      cooldown: (rank) => rankValue(W_RECHARGE, rank),
      lockout: () => W_CAST,
      analytic: { damage: () => ({}), hits: 0, cc: 1, immobilize: 1 },
      cast(sim) {
        if (!sim.opt<boolean>(ID, 'trapHits')) return;
        sim.schedule(W_CAST + W_ARM, () => {
          if (!sim.target.targetable) return;
          sim.applyCC('root', W_ROOT);
          sim.state(st).trapUntil = sim.t + HS_WINDOW;
        });
      },
      describe(rank, sheet) {
        return [`Trap Headshot: +${fmt(trapBonus(rank, sheet))} physical; roots for 1.5 s`];
      },
    },
    // "Caitlyn fires a net, recoiling backwards, dealing 80–280 (+80% AP) magic damage to the first
    // enemy hit and slowing it. A netted target can be Headshot." Cast time 0.15 s.
    E: {
      slot: 'E',
      name: '90 Caliber Net',
      icon: kitIcon('Caitlyn', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), cc: 1, dash: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => {
          sim.dash();
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · 90 Caliber Net', 'magic', eDamage(rank, sim.sheet)));
          sim.applyCC('slow', 1);
          sim.state(st).netUntil = sim.t + HS_WINDOW;
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}; grants a Headshot on the target`];
      },
    },
    // "After 0.375 s Caitlyn channels for 1 s, then fires a bullet dealing 300–650 (+100% bonus AD)
    // physical damage, increased by up to 30% × (crit damage − 1) by crit chance."
    R: {
      slot: 'R',
      name: 'Ace in the Hole',
      icon: kitIcon('Caitlyn', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: () => R_CD,
      lockout: () => R_CAST + R_CHANNEL,
      analytic: { damage: (rank, ctx) => ({ physical: rBase(rank, ctx.sheet) * rCritMult(ctx.sheet) }) },
      cast(sim, rank) {
        sim.schedule(R_CAST + R_CHANNEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Ace in the Hole', 'physical', rBase(rank, sim.sheet) * rCritMult(sim.sheet)));
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(rBase(rank, sheet) * rCritMult(sheet))} (×${fmt(rCritMult(sheet), 3)} from crit)`];
      },
    },
  },
};
