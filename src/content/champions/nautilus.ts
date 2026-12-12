/**
 * Nautilus — numbers from CommunityDragon game data (reference/kits/Nautilus.json, 16.24),
 * mechanics from the League Wiki.
 */
import { attackProcs } from '../../engine/analytic';
import { simState, type ChampionKit, type Effect, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Nautilus';

// Staggering Blow: game data ByCharLevel [8, 14, 20, ...] indexed by level = 8 + 6 × level
// (wiki: 14 at level 1 to 116 at 18).
const P_CD = 6; // per-target cooldown
const P_CD_DEBUFF = 'nautilus.pCd';
export const staggeringBlow = (level: number) => 8 + 6 * level;
const pRoot = (level: number) => (level >= 16 ? 1.5 : level >= 11 ? 1.25 : level >= 6 ? 1 : 0.75);

const Q_BASE = [85, 125, 165, 205, 245];
const Q_AP = 0.9;
const Q_CD = [14, 13, 12, 11, 10];
const Q_CAST = 0.25;
const Q_TRAVEL = 0.3; // ~600 units at 2000 missile speed
const Q_PULL = 0.9; // Nautilus can't attack while dragging himself in

const W_CD = 12;
const W_DURATION = 6;
const W_SHIELD = [50, 60, 70, 80, 90];
const W_SHIELD_HP = [0.08, 0.09, 0.1, 0.11, 0.12];
const W_BASE = [30, 40, 50, 60, 70]; // total over two instances
const W_AP = 0.4;
const W_SECOND = 1.25;
const W_DEBUFF = 'nautilus.wrath';

const E_BASE = [55, 90, 125, 160, 195];
const E_AP = 0.5;
const E_CD = [7, 6.5, 6, 5.5, 5];
const E_CAST = 0.25;
const E_WAVES = [0, 0.297, 0.561];
const E_REPEAT = 0.5; // later waves deal 50% to enemies already hit

const R_BASE = [150, 275, 400];
const R_AP = 0.8;
const R_CD = [120, 100, 80];
const R_STUN = [1, 1.5, 2];
const R_CAST = 0.46;
const R_TRAVEL = 0.75; // the charge accelerates from 275 speed: ~300 units

const qDamage = (rank: number, ap: number) => rankValue(Q_BASE, rank) + Q_AP * ap;
const wDamage = (rank: number, ap: number) => rankValue(W_BASE, rank) + W_AP * ap;
const eDamage = (rank: number, ap: number) => rankValue(E_BASE, rank) + E_AP * ap;
const rDamage = (rank: number, ap: number) => rankValue(R_BASE, rank) + R_AP * ap;
const wShield = (rank: number, sheet: StatSheet) => rankValue(W_SHIELD, rank) + rankValue(W_SHIELD_HP, rank) * sheet.total.health;

/** Titan's Wrath shield (and empowered attacks) active until. */
const wState = simState(() => ({ until: -1 }));

/** Titan's Wrath: attacks in its 6 s deal its damage (in two halves), at most one per 1.25 s. */
const wrathHits = (_ctx: AnalyticContext, w: AnalyticWindow) => {
  const wc = w.castsBySlot.W ?? 0;
  if (!(wc > 0) || !(w.autos > 0)) return 0;
  const perAttack = w.duration / w.autos;
  const per = Math.min(W_DURATION / Math.max(perAttack, W_SECOND), w.fresh ? w.autos / wc : W_DURATION / perAttack);
  return Math.min(w.autos, wc * per);
};
const eWavesOf = (ctx: AnalyticContext) => Math.max(1, Math.min(3, Math.round(ctx.opt<number>('eWaves'))));

const effect: Effect = {
  id: ID,
  name: 'Nautilus',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [
      { source: 'Passive · Staggering Blow', physical: attackProcs(w, P_CD) * staggeringBlow(ctx.level), onHit: true },
      { source: 'W · Pain of Wrath', magic: wrathHits(ctx, w) * wDamage(Math.max(1, ctx.rank('W')), ctx.sheet.total.ap), aoe: true },
    ],
    adjust: (_ctx, w) => {
      const roots = attackProcs(w, P_CD);
      w.cc += roots;
      w.immobilizes += roots;
    },
  },
  options: [
    {
      id: 'eWaves',
      label: 'Riptide waves hitting the target',
      type: 'number',
      default: 3,
      min: 1,
      max: 3,
      step: 1,
      affects: ['damage'],
      help: 'The first wave deals full damage, the next two 50% each. A target next to Nautilus takes all three.',
    },
    {
      id: 'wShield',
      label: 'Titan’s Wrath shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Titan’s Wrath empowers attacks for its full 6 s, even if the shield breaks earlier.',
    'Depth Charge reaches the target 0.75 s after its cast (it travels further from range).',
  ],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      // "Basic attacks deal 14–116 bonus physical damage and root the target; once per target
      // every 6 s."
      if (!sim.target.hasDebuff(P_CD_DEBUFF)) {
        sim.target.setDebuff(P_CD_DEBUFF, P_CD);
        h.addOnHit(hit(ID, 'P', 'Passive · Staggering Blow', 'physical', staggeringBlow(sim.level), ['onHit']));
        sim.applyCC('root', pRoot(sim.level));
      }
      // Pain of Wrath: half now, half after 1.25 s; reapplying while active adds nothing.
      if (sim.state(wState).until >= sim.t && !sim.target.hasDebuff(W_DEBUFF)) {
        const rank = sim.rank('W');
        const half = wDamage(rank, sim.sheet.total.ap) / 2;
        sim.target.setDebuff(W_DEBUFF, W_SECOND);
        h.addOnHit(hit(ID, 'W', 'W · Pain of Wrath', 'magic', half, ['ability', 'aoe']));
        sim.schedule(W_SECOND, () => {
          if (sim.target.targetable) sim.deal(hit(ID, 'W', 'W · Pain of Wrath', 'magic', half, ['ability', 'aoe', 'dot']));
        });
      }
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (rank <= 0 || !ctx.opt<boolean>('wShield')) return undefined;
    const shield = wShield(rank, ctx.sheet);
    return { shield, describe: () => [`Titan’s Wrath: ${fmt(shield)} shield`] };
  },
};

export const nautilus: ChampionKit = {
  key: 'Nautilus',
  effect,
  passive: {
    name: 'Staggering Blow',
    icon: kitIcon('Nautilus', 'P'),
    describe(_sheet, level) {
      return [
        `First attack on a target: +${fmt(staggeringBlow(level))} physical and ${fmt(pRoot(level), 2)} s root (6 s per target)`,
      ];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['Q', 'AA', 'W', 'AA', 'E', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Nautilus hurls his anchor; on an enemy hit it deals 85–245 (+90% AP) magic damage and
    // pulls them and Nautilus together."
    Q: {
      slot: 'Q',
      name: 'Dredge Line',
      icon: kitIcon('Nautilus', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet.total.ap) }), cc: 1, immobilize: 1, dash: 1, lockout: () => Q_CAST + Q_TRAVEL + Q_PULL },
      cast(sim, rank) {
        sim.blockAttacks(Q_CAST + Q_TRAVEL + Q_PULL);
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Dredge Line', 'magic', qDamage(rank, sim.sheet.total.ap)));
          sim.applyCC('stun', 1);
          sim.dash();
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet.total.ap))}; pulls Nautilus and the target together`];
      },
    },
    // "Nautilus gains a 50–90 (+8–12% max health) shield for 6 s. While it holds, his attacks
    // deal 30–70 (+40% AP) magic damage (half on hit, half after 1.25 s) to the target and
    // nearby enemies." Resets the attack timer.
    W: {
      slot: 'W',
      name: 'Titan’s Wrath',
      icon: kitIcon('Nautilus', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        resets: 1,
        restore: (rank, ctx) => [{ type: 'shield', amount: wShield(rank, ctx.sheet), inEhp: ctx.opt<boolean>('wShield') }],
      },
      cast(sim, rank) {
        shield(sim, 'Nautilus', 'W', "W · Titan's Wrath", wShield(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'wShield') });
        sim.state(wState).until = sim.t + W_DURATION;
        sim.resetAttack();
      },
      describe(rank, sheet) {
        return [
          `Shield: ${fmt(wShield(rank, sheet))} for 6 s`,
          `Attacks: +${fmt(wDamage(rank, sheet.total.ap))} magic over 1.25 s`,
        ];
      },
    },
    // "Three waves explode around Nautilus, each dealing 55–195 (+50% AP) magic damage; waves 2
    // and 3 deal 50% to enemies already hit."
    E: {
      slot: 'E',
      name: 'Riptide',
      icon: kitIcon('Nautilus', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet.total.ap) * (1 + E_REPEAT * (eWavesOf(ctx) - 1)) }),
        aoe: true,
        hits: (_rank, ctx) => eWavesOf(ctx),
        cc: 1,
      },
      cast(sim, rank) {
        const waves = Math.max(1, Math.min(3, Math.round(sim.opt<number>(ID, 'eWaves'))));
        for (let i = 0; i < waves; i++)
          sim.schedule(E_CAST + E_WAVES[i], () => {
            if (!sim.target.targetable) return;
            const raw = eDamage(rank, sim.sheet.total.ap) * (i === 0 ? 1 : E_REPEAT);
            sim.deal(hit(ID, 'E', 'E · Riptide', 'magic', raw, ['ability', 'aoe']));
            sim.applyCC('slow', 1.5);
          });
      },
      describe(rank, sheet) {
        const d = eDamage(rank, sheet.total.ap);
        return [`Magic damage: ${fmt(d)} first wave, ${fmt(d * E_REPEAT)} each later wave (${fmt(2 * d)} max)`];
      },
    },
    // "A shockwave chases the target; on reaching it, it deals 150/275/400 (+80% AP) magic damage,
    // knocks it up and stuns it for 1/1.5/2 s."
    R: {
      slot: 'R',
      name: 'Depth Charge',
      icon: kitIcon('Nautilus', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet.total.ap) }), cc: 2, immobilize: 2 },
      cast(sim, rank) {
        sim.schedule(R_CAST + R_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Depth Charge', 'magic', rDamage(rank, sim.sheet.total.ap)));
          sim.applyCC('knockup', rankValue(R_STUN, rank));
          sim.applyCC('stun', rankValue(R_STUN, rank));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet.total.ap))}; ${fmt(rankValue(R_STUN, rank), 1)} s knockup and stun`];
      },
    },
  },
};
