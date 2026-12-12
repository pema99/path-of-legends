/**
 * Braum — numbers from CommunityDragon game data (reference/kits/Braum.json, patch 16.24),
 * mechanics from the League Wiki (Template:Data_Braum/*).
 */
import { bonus, type AttackHit, type ChampionKit, type Effect, type SimApi, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Braum';

// Concussive Blows
const P_STACKS = 'braum.concussive';
const P_IMMUNE = 'braum.concussiveImmune';
const P_MAX = 4; // StackCap
const P_DURATION = 4; // StackDuration
const P_ONHIT = 0.4; // AlreadyStunnedDamageAmp

// Winter's Bite
const Q_BASE = [75, 120, 165, 210, 255];
const Q_HP = 0.025; // MaxHPDamageValue (Braum's maximum health)
const Q_CD = [8, 7.5, 7, 6.5, 6];
const Q_CAST = 0.25;

// Stand Behind Me
const W_CD = [12, 11, 10, 9, 8];
const W_RESISTS = [20, 25, 30, 35, 40];
const W_SELF_RATIO = 0.36; // BraumArmorPercent (of bonus armor / bonus MR)

// Unbreakable
const E_CD = [16, 14, 12, 10, 8];
const E_DR = [0.35, 0.4, 0.45, 0.5, 0.55];
const E_DURATION = [3, 3.25, 3.5, 3.75, 4];

// Glacial Fissure
const R_BASE = [150, 250, 350];
const R_CD = [130, 115, 100];
const R_CAST = 0.5;
const R_KNOCKUP = 0.6; // MinKnockup: the first target is airborne 0.6 s or more (by distance)

/** Concussive Blows stun damage: 16 + 10 per level (game data: 26 at level 1 to 196 at 18). */
export const concussiveDamage = (level: number) => 16 + 10 * Math.min(18, level);
/** Per-target immunity after a stun: 8 / 6 / 4 s at levels 1 / 6 / 11. */
const immunityDuration = (level: number) => (level >= 11 ? 4 : level >= 6 ? 6 : 8);
/** Stun: 1.25 / 1.5 / 1.75 s at levels 1 / 7 / 13. */
const stunDuration = (level: number) => (level >= 13 ? 1.75 : level >= 7 ? 1.5 : 1.25);

const qDamage = (rank: number, maxHealth: number) => rankValue(Q_BASE, rank) + Q_HP * maxHealth;

/**
 * One Concussive Blows stack from Braum. At 4 stacks the target takes the stun damage (with the
 * attack if it came from one) and can't be stacked again for a while; during that time Braum's
 * attacks deal 40% of it as bonus magic damage.
 */
function applyConcussive(sim: SimApi, h?: AttackHit) {
  const t = sim.target;
  if (t.hasDebuff(P_IMMUNE)) {
    if (h) h.addOnHit(hit(ID, 'P', 'Passive · Concussive Blows on-hit', 'magic', P_ONHIT * concussiveDamage(sim.level), ['onHit']));
    return;
  }
  if (t.addStacks(P_STACKS, 1, P_MAX, P_DURATION) < P_MAX) return;
  t.clearStacks(P_STACKS);
  const inst = hit(ID, 'P', 'Passive · Concussive Blows stun', 'magic', concussiveDamage(sim.level), ['proc']);
  if (h) h.addOnHit(inst);
  else sim.deal(inst);
  sim.applyCC('stun', stunDuration(sim.level));
  t.setDebuff(P_IMMUNE, immunityDuration(sim.level));
}

const wResists = (rank: number, bonusResist: number) => rankValue(W_RESISTS, rank) + W_SELF_RATIO * bonusResist;

/**
 * Concussive Blows: 4 stacks (attacks and Winter's Bite) stun, then the target is immune for
 * 8/6/4 s, during which attacks deal 40% of the damage on-hit.
 */
function concussive(ctx: AnalyticContext, w: AnalyticWindow) {
  const hits = w.autos + (w.castsBySlot.Q ?? 0);
  const immune = immunityDuration(ctx.level);
  if (!(hits > 0)) return { procs: 0, immuneAutos: 0 };
  if (w.fresh) {
    const procs = hits >= P_MAX ? 1 : 0;
    // The hits after the stun land during the immunity.
    return { procs, immuneAutos: procs ? Math.min(w.autos, hits - P_MAX) : 0 };
  }
  const rate = hits / w.duration;
  const cycle = P_MAX / rate + immune;
  return { procs: w.duration / cycle, immuneAutos: w.autos * (immune / cycle) };
}

const effect: Effect = {
  id: ID,
  name: 'Braum',
  kind: 'kit',
  analytic: {
    onHit: true,
    damage: (ctx, w) => {
      const c = concussive(ctx, w);
      return [
        { source: 'Passive · Concussive Blows stun', magic: c.procs * concussiveDamage(ctx.level) },
        { source: 'Passive · Concussive Blows on-hit', magic: c.immuneAutos * P_ONHIT * concussiveDamage(ctx.level) },
      ];
    },
    adjust: (ctx, w) => {
      const n = concussive(ctx, w).procs;
      w.cc += n;
      w.immobilizes += n;
    },
  },
  options: [
    {
      id: 'standBehindMe',
      label: 'Stand Behind Me (W) resists in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: 'Braum gains 20–40 (+36% bonus) armor and magic resist for 3 s.',
    },
    {
      id: 'unbreakable',
      label: 'Unbreakable (E) damage reduction in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: '35–55% less damage from one direction for 3–4 s (the first hit is fully blocked, not counted).',
    },
  ],
  notes: ['Only Braum’s own attacks and Winter’s Bite add Concussive Blows stacks (allies’ attacks also do in game).'],
  hooks: {
    onAttack(sim, h) {
      applyConcussive(sim, h);
    },
  },
  defense(ctx) {
    const w = ctx.opt<boolean>('standBehindMe') ? ctx.rank('W') : 0;
    const e = ctx.opt<boolean>('unbreakable') ? ctx.rank('E') : 0;
    if (w <= 0 && e <= 0) return undefined;
    const armor = w > 0 ? wResists(w, bonus(ctx.sheet, 'armor')) : 0;
    const mr = w > 0 ? wResists(w, bonus(ctx.sheet, 'mr')) : 0;
    const dr = e > 0 ? rankValue(E_DR, e) : 0;
    return {
      armor,
      mr,
      reduction: dr ? { all: dr } : undefined,
      describe: () => [
        ...(w > 0 ? [`Stand Behind Me: +${fmt(armor)} armor, +${fmt(mr)} magic resist`] : []),
        ...(e > 0 ? [`Unbreakable: ${fmt(dr * 100)}% damage reduction`] : []),
      ],
    };
  },
};

export const braum: ChampionKit = {
  key: 'Braum',
  effect,
  passive: {
    name: 'Concussive Blows',
    icon: kitIcon('Braum', 'P'),
    describe(_sheet, level) {
      const d = concussiveDamage(level);
      return [
        `4 stacks: ${fmt(d)} magic damage and a ${fmt(stunDuration(level), 2)} s stun`,
        `Then for ${immunityDuration(level)} s Braum's attacks deal +${fmt(P_ONHIT * d)} magic damage`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // Winter's Bite plus three attacks procs the stun; Glacial Fissure, then an attack with the bonus.
  defaultCombo: ['Q', 'AA', 'AA', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'AA'],
  abilities: {
    // "Braum propels ice from his shield, dealing 75–255 (+2.5% of Braum's maximum health) magic
    // damage to the first enemy hit and slowing them by 70% decaying over 2 s. Applies a stack of
    // Concussive Blows." Cast time 0.25 s.
    Q: {
      slot: 'Q',
      name: 'Winter’s Bite',
      icon: kitIcon('Braum', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet.total.health) }), cc: 1 },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Winter’s Bite', 'magic', qDamage(rank, sim.sheet.total.health)));
          sim.applyCC('slow', 2);
          applyConcussive(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet.total.health))} (${fmt(rankValue(Q_BASE, rank))} + 2.5% max health)`];
      },
    },
    // "Braum leaps to an allied champion or minion (or self-casts). Braum and the ally gain 20–40
    // (+36% bonus armor / MR for Braum) armor and magic resist for 3 s." Only the resists (eHP) matter.
    W: {
      slot: 'W',
      name: 'Stand Behind Me',
      icon: kitIcon('Braum', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank, sheet) {
        return [
          `Braum: +${fmt(wResists(rank, bonus(sheet, 'armor')))} armor, +${fmt(wResists(rank, bonus(sheet, 'mr')))} magic resist for 3 s`,
        ];
      },
    },
    // "Braum raises his shield for 3–4 s. The first champion damage instance from that direction
    // is negated, later ones are reduced by 35–55%." Cooldown starts after the effect ends.
    E: {
      slot: 'E',
      name: 'Unbreakable',
      icon: kitIcon('Braum', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank) {
        return [`${fmt(rankValue(E_DR, rank) * 100)}% damage reduction from one direction for ${fmt(rankValue(E_DURATION, rank), 2)} s`];
      },
    },
    // "Braum slams the ground after 0.5 s, dealing 150/250/350 (+60% AP) magic damage to enemies in a
    // line and around him. The first target is knocked up for 0.6 s or more."
    R: {
      slot: 'R',
      name: 'Glacial Fissure',
      icon: kitIcon('Braum', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rankValue(R_BASE, rank) + 0.6 * ctx.sheet.total.ap }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Glacial Fissure', 'magic', rankValue(R_BASE, rank) + 0.6 * sim.sheet.total.ap, ['ability', 'aoe']));
          sim.applyCC('knockup', R_KNOCKUP);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rankValue(R_BASE, rank) + 0.6 * sheet.total.ap)}`];
      },
    },
  },
};
