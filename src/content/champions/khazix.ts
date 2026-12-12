/**
 * Kha'Zix — numbers from CommunityDragon game data (reference/kits/Khazix.json, 16.24),
 * mechanics from the League Wiki.
 *
 * Game data note: the rendered formulas name `effect2` for Q/W/E base damage, but that is off by
 * one (Q's effect2 is 110, E's effect2 is 30–50); the real base damage is effect1, which matches
 * the wiki and E's own BaseDamage data value.
 */
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Khazix';

const P_BONUS_AD = 0.5;

const Q_BASE = [80, 105, 130, 155, 180];
const Q_BONUS_AD = 1.05;
const Q_ISOLATED = 2.1;
const Q_CD = 4;
const Q_CAST = 0.25;
const Q_EVOLVED_REFUND = 0.45;

const W_BASE = [75, 105, 135, 165, 195];
const W_BONUS_AD = 1;
const W_CD = 9;
const W_CAST = 0.25;
const W_TRAVEL = 0.25; // ~400 units at 1700 speed

const E_BASE = [65, 100, 135, 170, 205];
const E_BONUS_AD = 0.4;
const E_CD = [20, 18, 16, 14, 12];
const E_CAST = 0.25;
const E_LAND = 0.5; // leap duration before the landing damage

const R_CD = [100, 85, 70];
const R_RECAST_WINDOW = 12;
const R_RECAST_CD = 2;

/** Unseen Threat: 15 + 7 per level (22–141, game data) + 50% bonus AD. */
export const unseenThreat = (sheet: StatSheet) => 15 + 7 * Math.min(18, sheet.level) + P_BONUS_AD * bonus(sheet, 'ad');

const qDamage = (rank: number, sheet: StatSheet, isolated: boolean) =>
  (rankValue(Q_BASE, rank) + Q_BONUS_AD * bonus(sheet, 'ad')) * (isolated ? Q_ISOLATED : 1);
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + W_BONUS_AD * bonus(sheet, 'ad');
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_BONUS_AD * bonus(sheet, 'ad');

/** One evolution per rank of Void Assault, in the chosen order. */
function evolved(sim: SimApi, slot: 'Q' | 'W' | 'E' | 'R') {
  const i = sim.opt<string>(ID, 'evolutions').indexOf(slot);
  return i >= 0 && i < sim.rank('R');
}

const st = simState((sim) => ({
  unseen: sim.opt<boolean>(ID, 'unseenOpener'),
  rCastsLeft: 0,
  rWindowUntil: -1,
  rId: 0,
}));

const isEvolved = (ctx: AnalyticContext, slot: 'Q' | 'W' | 'E' | 'R') => {
  const i = ctx.opt<string>('evolutions').indexOf(slot);
  return i >= 0 && i < ctx.rank('R');
};
const rCasts = (ctx: AnalyticContext) => (isEvolved(ctx, 'R') ? 3 : 2);
/** Unseen Threat: the attack after each Void Assault (and an unseen opener). */
const unseen = (ctx: AnalyticContext, w: AnalyticWindow) =>
  Math.min(w.autos, (w.castsBySlot.R ?? 0) + (w.fresh && ctx.opt<boolean>('unseenOpener') ? 1 : 0));

const effect: Effect = {
  id: ID,
  name: "Kha'Zix",
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'P · Unseen Threat', magic: unseen(ctx, w) * unseenThreat(ctx.sheet), onHit: true }],
    adjust: (ctx, w) => {
      w.cc += unseen(ctx, w);
    },
  },
  options: [
    { id: 'wInExplosion', label: 'Void Spike explodes on Kha’Zix too (heals him)', type: 'boolean', default: true, affects: ['damage'] },
    {
      id: 'isolated',
      label: 'Target is Isolated (no allies nearby)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Taste Their Fear deals 210% damage to Isolated targets.',
    },
    {
      id: 'evolutions',
      label: 'Evolution order (one per Void Assault rank)',
      type: 'select',
      default: 'QRE',
      choices: [
        { value: 'QRE', label: 'Q → R → E' },
        { value: 'QER', label: 'Q → E → R' },
        { value: 'QEW', label: 'Q → E → W' },
        { value: 'QWE', label: 'Q → W → E' },
        { value: 'EQR', label: 'E → Q → R' },
        { value: 'WQE', label: 'W → Q → E' },
      ],
      affects: ['damage'],
      help: 'Evolved Claws: −45% Q cooldown on Isolated targets. Evolved Cloaking: a third Void Assault.',
    },
    {
      id: 'unseenOpener',
      label: 'Opens the fight unseen (first attack has Unseen Threat)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
  ],
  notes: ['Void Assault recasts are available 2 s after each cast, for 12 s.'],
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(st);
      if (!s.unseen || !h.basic) return;
      s.unseen = false;
      h.addOnHit(hit(ID, 'P', 'P · Unseen Threat', 'magic', unseenThreat(sim.sheet), ['onHit']));
      sim.applyCC('slow', 2);
    },
  },
};

export const khazix: ChampionKit = {
  key: 'Khazix',
  effect,
  passive: {
    name: 'Unseen Threat',
    icon: kitIcon('Khazix', 'P'),
    describe(sheet) {
      return [`Next attack after going unseen: +${fmt(unseenThreat(sheet))} magic (15 + 7 per level + 50% bonus AD)`];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['W', 'E', 'Q', 'AA', 'R', 'AA', 'Q', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Deals 80–180 (+105% bonus AD) physical damage, 210% against Isolated targets. Evolved Reaper Claws:
    // +50 range; cooldown reduced by 45% against Isolated targets."
    Q: {
      slot: 'Q',
      name: 'Taste Their Fear',
      icon: kitIcon('Khazix', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet, ctx.opt<boolean>('isolated')) }),
        // Evolved, isolated targets refund 45% of its cooldown.
        period: (_rank, ctx, cd) => (ctx.opt<boolean>('isolated') && isEvolved(ctx, 'Q') ? cd * (1 - Q_EVOLVED_REFUND) : cd),
      },
      cast(sim, rank) {
        const isolated = sim.opt<boolean>(ID, 'isolated');
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Taste Their Fear', 'physical', qDamage(rank, sim.sheet, isolated)));
          if (isolated && evolved(sim, 'Q')) sim.refundCooldown('Q', Q_EVOLVED_REFUND);
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(qDamage(rank, sheet, false))}; Isolated ${fmt(qDamage(rank, sheet, true))}`,
          'Evolved: −45% cooldown against Isolated targets',
        ];
      },
    },
    // "Fires spikes that explode for 75–195 (+100% bonus AD) physical damage. Evolved: three spike clusters
    // (one hit per target)."
    W: {
      slot: 'W',
      name: 'Void Spike',
      icon: kitIcon('Khazix', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => ({ physical: wDamage(rank, ctx.sheet) }),
        aoe: true,
        restore: (rank, ctx) => (ctx.opt<boolean>('wInExplosion') ? [{ type: 'heal', amount: [55, 75, 95, 115, 135][rank - 1] + 0.5 * ctx.sheet.total.ap }] : []),
      },
      cast(sim, rank) {
        sim.schedule(W_CAST + W_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Void Spike', 'physical', wDamage(rank, sim.sheet), ['ability', 'aoe']));
          if (sim.opt<boolean>(ID, 'wInExplosion'))
            heal(sim, 'Khazix', 'W', 'W · Void Spike', [55, 75, 95, 115, 135][rank - 1] + 0.5 * sim.sheet.total.ap);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(wDamage(rank, sheet))}`];
      },
    },
    // "Leaps to an area, dealing 65–205 (+40% bonus AD) physical damage on landing. Can cast Taste Their
    // Fear mid-leap."
    E: {
      slot: 'E',
      name: 'Leap',
      icon: kitIcon('Khazix', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: eDamage(rank, ctx.sheet) }), aoe: true, dash: 1, lockout: () => E_LAND },
      cast(sim, rank) {
        sim.blockAttacks(E_LAND);
        sim.dash();
        sim.schedule(E_LAND, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Leap', 'physical', eDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDamage(rank, sheet))}`];
      },
    },
    // "Becomes invisible for 1.25 s and gains Unseen Threat. Can be recast 2 s later, within 12 s
    // (2 casts; Evolved Adaptive Cloaking: 3 casts, 2 s invisibility). Deals no damage itself."
    R: {
      slot: 'R',
      name: 'Void Assault',
      icon: kitIcon('Khazix', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        // Two casts (three evolved) per cooldown.
        period: (_rank, ctx, cd) => cd / rCasts(ctx),
      },
      cast(sim, rank) {
        // ENGINE-GAP: RecastDef allows one recast; the evolved third cast needs a manual window.
        const s = sim.state(st);
        if (s.rWindowUntil >= sim.t && s.rCastsLeft > 0) s.rCastsLeft--;
        else s.rCastsLeft = (evolved(sim, 'R') ? 3 : 2) - 1;
        s.unseen = true;
        const id = ++s.rId;
        if (s.rCastsLeft > 0) {
          s.rWindowUntil = sim.t + R_RECAST_WINDOW;
          sim.setCooldownRemaining('R', R_RECAST_CD);
          // Unused recasts: the cooldown starts when the window closes.
          sim.schedule(
            R_RECAST_WINDOW,
            () => {
              if (s.rId !== id) return;
              s.rCastsLeft = 0;
              s.rWindowUntil = -1;
              sim.setCooldown('R', rankValue(R_CD, rank));
            },
            'dot',
          );
        } else {
          s.rWindowUntil = -1;
          sim.setCooldown('R', rankValue(R_CD, rank));
        }
      },
      describe(_rank, sheet) {
        return [`Invisible, grants Unseen Threat (+${fmt(unseenThreat(sheet))} magic on the next attack); 2 casts (3 evolved)`];
      },
    },
  },
};
