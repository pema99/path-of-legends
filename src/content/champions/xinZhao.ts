/**
 * Xin Zhao — numbers from CommunityDragon game data (reference/kits/XinZhao.json, 16.24),
 * mechanics from the League Wiki (V26.21).
 */
import { critFactor, uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:XinZhao';

// Determination: 15/30/45/60% AD (+5/10/15/20% AP) at levels 1/6/11/16 (CDragon levelBreakpoints).
const P_STACKS = 3;

const Q_BASE = [15, 30, 45, 60, 75];
const Q_BAD = 0.45;
const Q_CD = [7, 6.5, 6, 5.5, 5];
const Q_HITS = 3;
const Q_DURATION = 5;
const Q_CDR = 1; // each empowered attack: other abilities' cooldowns −1 s
const Q_KNOCKUP = 0.75;

const W_SLASH = [30, 40, 50, 60, 70]; // four slashes in total (+30% AD)
const W_THRUST = [50, 85, 120, 155, 190];
const W_CRIT_AMP = 0.333; // thrust +0–33.3% by crit chance
const W_CD = [12, 11, 10, 9, 8];
// Game data castTime 0.6 (the wiki lists 0.5). The four slashes land 0.05 s apart (DelayTime).
const W_CAST = 0.6;
const W_SLASHES = 4;
const W_SLASH_GAP = 0.05;

const E_BASE = [50, 75, 100, 125, 150];
const E_AS = [38, 46, 54, 62, 70];
const E_AS_DURATION = 5;
const E_CD = 11;
const E_DASH = 0.25; // ≈ 650 units at 2500 speed
const E_BUFF = 'xinZhao.eAS';

const R_BASE = [75, 175, 275];
const R_CURRENT = 0.15;
const R_CD = [120, 110, 100];
const R_CAST = 0.35;

const tier = (level: number) => 1 + (level >= 6 ? 1 : 0) + (level >= 11 ? 1 : 0) + (level >= 16 ? 1 : 0);
/** Determination bonus physical damage (can't crit). */
export const passiveDamage = (s: StatSheet) => 0.15 * tier(s.level) * s.total.ad + 0.05 * tier(s.level) * s.total.ap;

const qBonus = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_BAD * bonus(s, 'ad');
const wSlashes = (rank: number, s: StatSheet) => rankValue(W_SLASH, rank) + 0.3 * s.total.ad;
const wThrust = (rank: number, s: StatSheet) => rankValue(W_THRUST, rank) + 0.9 * s.total.ad + 0.65 * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + 1.2 * s.total.ap;
const rFlat = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + bonus(s, 'ad') + 1.1 * s.total.ap;

/** Audacious Charge bonus AS (%): 38–70 + 10 per 100 AP + 1 per 4% bonus AS from non-buff sources. */
export function eAttackSpeed(rank: number, s: StatSheet) {
  const permanent = Math.max(0, s.total.attackSpeed - (s.flatByKind.buff?.attackSpeed ?? 0));
  return rankValue(E_AS, rank) + 0.1 * s.total.ap + permanent / 4;
}

const st = simState(() => ({
  /** Determination stacks (basic attacks, W's first slash and thrust). */
  pStacks: 0,
  /** Three Talon Strike: empowered attacks left, until when, which cast. */
  qLeft: 0,
  qUntil: -1,
  qCast: 0,
}));

/** Add a Determination stack; the third deals the bonus damage. */
function addPassiveStack(sim: SimApi, onAttack?: (inst: ReturnType<typeof hit>) => void) {
  const s = sim.state(st);
  s.pStacks++;
  if (s.pStacks < P_STACKS) return;
  s.pStacks = 0;
  const inst = hit(ID, 'P', 'Passive · Determination', 'physical', passiveDamage(sim.sheet), ['proc']);
  const L = sim.level;
  heal(sim, 'XinZhao', 'P', 'Passive · Determination', (L >= 11 ? 0.05 : L >= 6 ? 0.035 : 0.02) * sim.sheet.total.health + (L >= 11 ? 0.7 : L >= 6 ? 0.5 : 0.4) * sim.sheet.total.ap);
  if (onAttack) onAttack(inst);
  else sim.deal(inst);
}

/** One empowered Three Talon Strike attack: cooldown refunds and the knock-up on the third. */
function qAttackEffects(sim: SimApi) {
  const s = sim.state(st);
  s.qLeft--;
  s.qUntil = sim.t + Q_DURATION;
  for (const slot of ['W', 'E', 'R'] as const) sim.setCooldownRemaining(slot, sim.cooldownRemaining(slot) - Q_CDR);
  if (s.qLeft === 0) {
    sim.applyCC('knockup', Q_KNOCKUP);
    sim.restartCooldown('Q'); // cooldown starts after the third attack (wiki: post-effect)
  }
}

/** Three Talon Strike attacks per cast: the next three within 5 s of each other (one if none follows). */
function talonAttacks(w: AnalyticWindow) {
  const qs = w.castTimes?.Q;
  const n = w.castsBySlot.Q ?? 0;
  if (!qs) return n > 0 ? Math.min(Q_HITS, w.autos / n) : 0;
  const autos = w.autoTimes ?? [];
  let sum = 0;
  qs.forEach((t, i) => {
    let last = t;
    let k = 0;
    for (const a of autos)
      if (a >= t && a < (qs[i + 1] ?? Infinity) && a <= last + Q_DURATION && k < Q_HITS) {
        k++;
        last = a;
      }
    sum += Math.max(1, k);
  });
  return sum / Math.max(1, qs.length);
}
/** Determination: every third hit (attacks, Wind Becomes Lightning's first slash and thrust). */
const determinations = (w: AnalyticWindow) => (w.fresh ? Math.floor((w.autos + 2 * (w.castsBySlot.W ?? 0)) / P_STACKS) : (w.autos + 2 * (w.castsBySlot.W ?? 0)) / P_STACKS);

const effect: Effect = {
  id: ID,
  name: 'Xin Zhao',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · Determination', physical: determinations(w) * passiveDamage(ctx.sheet) }],
    restore: (ctx, w) => {
      const L = ctx.level;
      return [{ type: 'heal', source: 'Passive · Determination', amount: determinations(w) * ((L >= 11 ? 0.05 : L >= 6 ? 0.035 : 0.02) * ctx.sheet.total.health + (L >= 11 ? 0.7 : L >= 6 ? 0.5 : 0.4) * ctx.sheet.total.ap) }];
    },
    stats: (ctx, w) => {
      const r = ctx.rank('E');
      const up = r > 0 ? uptime(w.castsBySlot.E ?? 0, w, E_AS_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * eAttackSpeed(r, ctx.sheet), kind: 'buff', source: 'Audacious Charge' }] : [];
    },
    // Each Three Talon Strike attack takes 1 s off the other cooldowns.
    cooldownRate: (ctx, slot) => {
      const r = ctx.rank('Q');
      if (slot === 'Q' || r <= 0) return 1;
      const cd = (rankValue(Q_CD, r) * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);
      return 1 + (Q_CDR * Q_HITS) / (cd + Q_HITS / attacksPerSecond(ctx.sheet));
    },
  },
  notes: [
    'If no basic attack follows Three Talon Strike, one empowered hit is still counted.',
    'Wind Becomes Lightning hits can complete Determination’s third stack and deal its bonus damage.',
    'Crescent Guard’s immunity to champions outside the circle is not part of eHP.',
  ],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      const s = sim.state(st);
      if (s.qLeft > 0 && sim.t <= s.qUntil) {
        // The bonus is affected by crits (wiki): fold it into the attack's AD multiplier.
        h.basic.multiplier += qBonus(sim.rank('Q'), sim.sheet) / Math.max(1, sim.sheet.total.ad);
        h.basic.source = 'Q · Three Talon Strike';
        qAttackEffects(sim);
      }
      addPassiveStack(sim, (inst) => h.addOnHit(inst));
    },
  },
};

export const xinZhao: ChampionKit = {
  key: 'XinZhao',
  effect,
  passive: {
    name: 'Determination',
    icon: kitIcon('XinZhao', 'P'),
    describe(sheet) {
      const t = tier(sheet.level);
      return [
        `Every third attack: +${fmt(passiveDamage(sheet))} physical (${15 * t}% AD + ${5 * t}% AP), can't crit`,
        'Wind Becomes Lightning’s first slash and thrust also add stacks.',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'Q', 'AA', 'AA', 'AA', 'W', 'R', 'AA', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'W', 'AA'],
  abilities: {
    // "Xin Zhao's next 3 attacks within 5 s deal 15–75 (+45% bonus AD) bonus physical damage and
    // reduce his other abilities' cooldowns by 1 s. The third attack knocks up for 0.75 s.
    // Resets the basic attack timer."
    Q: {
      slot: 'Q',
      name: 'Three Talon Strike',
      icon: kitIcon('XinZhao', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx, w) => [{ source: 'Q · Three Talon Strike', physical: talonAttacks(w) * qBonus(rank, ctx.sheet) * critFactor(ctx.sheet), basic: true }],
        cc: 1,
        immobilize: 1,
        resets: 1,
        // Its cooldown starts after the third attack.
        cycleExtra: (_rank, ctx) => Q_HITS / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const id = ++s.qCast;
        s.qLeft = Q_HITS;
        s.qUntil = sim.t + Q_DURATION;
        sim.resetAttack();
        // No attack within one attack period (combo without AA, analytical mode): count one hit.
        sim.schedule(0.5 + 1 / attacksPerSecond(sim.sheet), () => {
          if (s.qCast !== id || s.qLeft !== Q_HITS) return;
          s.qLeft = 0;
          sim.restartCooldown('Q');
          if (sim.target.targetable) sim.deal(hit(ID, 'Q', 'Q · Three Talon Strike', 'physical', qBonus(rank, sim.sheet), ['basic']));
        });
      },
      describe(rank, sheet) {
        return [
          `Next 3 attacks: +${fmt(qBonus(rank, sheet))} physical each (${fmt(rankValue(Q_BASE, rank))} + 45% bonus AD), crits with the attack`,
          'Each hit: other cooldowns −1 s. Third hit knocks up for 0.75 s.',
        ];
      },
    },
    // "Xin Zhao slashes (4 hits, 30–70 (+30% AD) physical in total), then thrusts for 50–190
    // (+90% AD) (+65% AP) physical, increased by 0–33.3% by crit chance; slows and Challenges."
    W: {
      slot: 'W',
      name: 'Wind Becomes Lightning',
      icon: kitIcon('XinZhao', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'W · Slash', physical: wSlashes(rank, ctx.sheet), aoe: true },
          { source: 'W · Thrust', physical: wThrust(rank, ctx.sheet) * (1 + W_CRIT_AMP * Math.min(1, ctx.sheet.total.critChance / 100)), aoe: true },
        ],
        hits: W_SLASHES + 1,
        cc: 1,
      },
      cast(sim, rank) {
        for (let i = 0; i < W_SLASHES; i++)
          sim.schedule(i * W_SLASH_GAP, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'W', 'W · Slash', 'physical', wSlashes(rank, sim.sheet) / W_SLASHES, ['ability', 'aoe']));
            if (i === 0) addPassiveStack(sim);
          });
        sim.schedule(W_CAST, () => {
          if (!sim.target.targetable) return;
          const crit = 1 + W_CRIT_AMP * Math.min(1, sim.sheet.total.critChance / 100);
          sim.deal(hit(ID, 'W', 'W · Thrust', 'physical', wThrust(rank, sim.sheet) * crit, ['ability', 'aoe']));
          sim.applyCC('slow', 1.5);
          addPassiveStack(sim);
        });
      },
      describe(rank, sheet) {
        const crit = 1 + W_CRIT_AMP * Math.min(1, sheet.total.critChance / 100);
        return [
          `Slashes: ${fmt(wSlashes(rank, sheet))} physical; thrust: ${fmt(wThrust(rank, sheet) * crit)} physical (×${fmt(crit, 3)} from crit chance)`,
        ];
      },
    },
    // "Charges to an enemy, dealing 50–150 (+120% AP) magic damage around it and gaining 38–70%
    // (+10% per 100 AP) (+1% per 4% bonus AS from non-buff sources) bonus attack speed for 5 s."
    E: {
      slot: 'E',
      name: 'Audacious Charge',
      icon: kitIcon('XinZhao', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_DASH,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1, dash: 1 },
      cast(sim, rank) {
        sim.dash();
        const as = eAttackSpeed(rank, sim.sheet);
        sim.schedule(E_DASH, () => {
          sim.setBuff(E_BUFF, [{ stat: 'attackSpeed', op: 'add', value: as, kind: 'buff', source: 'Audacious Charge' }], E_AS_DURATION);
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Audacious Charge', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 0.5);
        });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(eDamage(rank, sheet))}`,
          `Bonus attack speed: ${fmt(eAttackSpeed(rank, sheet), 1)}% for 5 s`,
        ];
      },
    },
    // "Deals 75/175/275 (+100% bonus AD) (+110% AP) (+15% of the target's current health) physical
    // damage around Xin Zhao; knocks back non-Challenged enemies."
    R: {
      slot: 'R',
      name: 'Crescent Guard',
      icon: kitIcon('XinZhao', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx, w) => {
          const rs = w.castTimes?.R;
          const hp = rs?.length ? rs.reduce((a, t) => a + ctx.targetHpAt(t + R_CAST - 0.01), 0) / rs.length : ctx.targetHp;
          return { physical: rFlat(rank, ctx.sheet) + R_CURRENT * hp * ctx.target.maxHealth };
        },
        aoe: true,
      },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          const raw = rFlat(rank, sim.sheet) + R_CURRENT * sim.target.hp;
          sim.deal(hit(ID, 'R', 'R · Crescent Guard', 'physical', raw, ['ability', 'aoe']));
        });
      },
      describe(rank, sheet, target) {
        const hp = target.maxHealth * target.startHealthPct;
        return [
          `Physical damage: ${fmt(rFlat(rank, sheet))} + 15% current health (${fmt(rFlat(rank, sheet) + R_CURRENT * hp)} at the target's starting health)`,
        ];
      },
    },
  },
};
