/**
 * Shen — numbers from CommunityDragon game data (reference/kits/Shen.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Shen/*).
 */
import { procs, uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Shen';

// Ki Barrier: byLevel(47 → 120) + 13% bonus health (game data; the wiki lists 47–128.59).
const P_SHIELD_FROM = 47;
const P_SHIELD_TO = 120;
const P_SHIELD_BONUS_HP = 0.13;

const Q_CD = [8, 7.25, 6.5, 5.75, 5];
const Q_PCT = [0.02, 0.025, 0.03, 0.035, 0.04];
const Q_PCT_AP = 0.00015; // +1.5% per 100 AP
const Q_EMP_PCT = [0.05, 0.055, 0.06, 0.065, 0.07];
const Q_EMP_PCT_AP = 0.0002; // +2% per 100 AP
const Q_ATTACKS = 3;
const Q_DURATION = 8;
const Q_AS = 50;
const Q_AS_BUFF = 'shen.qAS';

const W_CD = [16, 14.5, 13, 11.5, 10];

const E_BASE = [60, 85, 110, 135, 160];
const E_BONUS_HP = 0.11;
const E_CD = [18, 16, 14, 12, 10];
const E_HIT = 0.25; // dash at 800 + move speed: reaches a target in front of Shen quickly
const E_DASH = 0.45;
const E_TAUNT = 1.5;

const R_CD = [200, 180, 160];
const R_SHIELD = [120, 220, 320];

/** Twilight Assault's flat on-hit: 10 at level 1, +6 at levels 4, 7, 10, 13 and 16. */
export const qFlat = (level: number) => 10 + 6 * [4, 7, 10, 13, 16].filter((l) => level >= l).length;
/** Twilight Assault on-hit magic damage. */
export const qOnHit = (rank: number, sheet: StatSheet, targetMaxHp: number, empowered: boolean) =>
  qFlat(sheet.level) +
  (empowered ? rankValue(Q_EMP_PCT, rank) + Q_EMP_PCT_AP * sheet.total.ap : rankValue(Q_PCT, rank) + Q_PCT_AP * sheet.total.ap) * targetMaxHp;

const kiState = simState(() => ({ readyAt: 0 }));
export const kiBarrier = (sheet: StatSheet) => byLevel(P_SHIELD_FROM, P_SHIELD_TO, sheet.level) + P_SHIELD_BONUS_HP * bonus(sheet, 'health');
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_BONUS_HP * bonus(sheet, 'health');

/** Empowered attacks left from Twilight Assault. */
const st = simState(() => ({ attacks: 0, until: -1, empowered: false }));

/** Twilight Assault attacks per cast: the next three within 8 s (before the next cast). */
function qAttacks(w: AnalyticWindow) {
  const qs = w.castTimes?.Q;
  const n = w.castsBySlot.Q ?? 0;
  if (!qs) return n > 0 ? Math.min(Q_ATTACKS, w.autos / n) : 0;
  const autos = w.autoTimes ?? [];
  let sum = 0;
  qs.forEach((t, i) => (sum += Math.min(Q_ATTACKS, autos.filter((a) => a >= t && a <= Math.min(t + Q_DURATION, qs[i + 1] ?? Infinity)).length)));
  return sum / Math.max(1, qs.length);
}

const effect: Effect = {
  id: ID,
  name: 'Shen',
  kind: 'kit',
  analytic: {
    restore: (ctx, w) => [{ type: 'shield', source: 'P · Ki Barrier', amount: procs(w.casts, w, 11, true) * kiBarrier(ctx.sheet), inEhp: ctx.opt<boolean>('kiBarrier') }],
    stats: (ctx, w) => {
      if (ctx.rank('Q') <= 0 || !ctx.opt<boolean>('qHitsChampion')) return [];
      const n = w.castsBySlot.Q ?? 0;
      const lasts = Math.min(Q_DURATION, Q_ATTACKS / attacksPerSecond(ctx.sheet));
      const up = w.fresh ? uptime(n, w, lasts) : Math.min(1, (n * lasts) / Math.max(1e-9, w.duration));
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: Q_AS * up, kind: 'buff', source: 'Twilight Assault' }] : [];
    },
  },
  options: [
    {
      id: 'qHitsChampion',
      label: 'Twilight Assault passes through an enemy champion',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Empowered attacks: 5–7% max health instead of 2–4%, and +50% attack speed.',
    },
    {
      id: 'kiBarrier',
      label: 'Ki Barrier shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: ['Twilight Assault empowers attacks as soon as it is cast (the blade’s return trip is ignored).'],
  hooks: {
    onCast(sim) {
      const s = sim.state(kiState);
      if (sim.t < s.readyAt) return;
      s.readyAt = sim.t + 11;
      shield(sim, 'Shen', 'P', 'P · Ki Barrier', kiBarrier(sim.sheet), { inEhp: sim.opt<boolean>(ID, 'kiBarrier') });
    },
    onAttack(sim, h) {
      const s = sim.state(st);
      if (s.attacks <= 0 || sim.t > s.until + 1e-9) return;
      s.attacks--;
      h.addOnHit(
        hit(ID, 'Q', 'Q · Twilight Assault', 'magic', qOnHit(sim.rank('Q'), sim.sheet, sim.target.maxHp, s.empowered), ['onHit']),
      );
      if (s.attacks === 0) sim.clearBuff(Q_AS_BUFF);
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('kiBarrier')) return undefined;
    const shield = kiBarrier(ctx.sheet);
    return { shield, describe: () => [`Ki Barrier: ${fmt(shield)} shield`] };
  },
};

export const shen: ChampionKit = {
  key: 'Shen',
  effect,
  passive: {
    name: 'Ki Barrier',
    icon: kitIcon('Shen', 'P'),
    describe(sheet) {
      return [`After casting an ability: ${fmt(kiBarrier(sheet))} shield for 2.5 s (11 s cooldown)`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'Q', 'AA', 'AA', 'AA'],
  defaultPriority: ['Q', 'E', 'AA'],
  abilities: {
    // "Shen recalls his Spirit Blade. Once it arrives, his next 3 basic attacks within 8 s deal
    // 10–40 (+2–4% (+1.5% per 100 AP) of the target's max health) bonus magic damage on-hit.
    // If the blade hit an enemy champion: 5–7% (+2% per 100 AP) instead, and +50% attack speed."
    Q: {
      slot: 'Q',
      name: 'Twilight Assault',
      icon: kitIcon('Shen', 'Q'),
      maxRank: 5,
      // Only empowers attacks (proc damage on-hit).
      targetsEnemy: false,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx, w) => [{ source: 'Q · Twilight Assault', magic: qAttacks(w) * qOnHit(rank, ctx.sheet, ctx.target.maxHealth, ctx.opt<boolean>('qHitsChampion')), onHit: true }],
        cc: 1,
      },
      cast(sim) {
        const s = sim.state(st);
        s.attacks = Q_ATTACKS;
        s.until = sim.t + Q_DURATION;
        s.empowered = sim.opt<boolean>(ID, 'qHitsChampion');
        if (s.empowered) {
          sim.applyCC('slow', 2);
          sim.setBuff(Q_AS_BUFF, [{ stat: 'attackSpeed', op: 'add', value: Q_AS, kind: 'buff', source: 'Twilight Assault' }], Q_DURATION);
        } else sim.clearBuff(Q_AS_BUFF);
      },
      describe(rank, sheet, target) {
        return [
          `Next 3 attacks: +${fmt(qOnHit(rank, sheet, target.maxHealth, false))} magic each`,
          `Through a champion: +${fmt(qOnHit(rank, sheet, target.maxHealth, true))} magic each and +50% attack speed`,
        ];
      },
    },
    // "Attacks that would hit Shen or allies in the zone are blocked for 1.75 s."
    W: {
      slot: 'W',
      name: "Spirit's Refuge",
      icon: kitIcon('Shen', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Blocks basic attacks against Shen and allies in the zone for 1.75 s'];
      },
    },
    // "Shen dashes, dealing 60–160 (+11% bonus health) physical damage and taunting enemies
    // for 1.5 s."
    E: {
      slot: 'E',
      name: 'Shadow Dash',
      icon: kitIcon('Shen', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DASH,
      analytic: { damage: (rank, ctx) => ({ physical: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1, dash: 1 },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(E_HIT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Shadow Dash', 'physical', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('taunt', E_TAUNT);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDamage(rank, sheet))}, 1.5 s taunt`];
      },
    },
    // "Shen shields an allied champion for 120–320 (+135% AP) (+15% bonus health), up to 60% more
    // by its missing health, then teleports to it after a 3 s channel."
    R: {
      slot: 'R',
      name: 'Stand United',
      icon: kitIcon('Shen', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [{ type: 'shield', amount: rankValue(R_SHIELD, rank) + 1.35 * ctx.sheet.total.ap + 0.15 * bonus(ctx.sheet, 'health'), ally: true }],
      },
      cast(sim, rank) {
        shield(sim, 'Shen', 'R', 'R · Stand United', rankValue(R_SHIELD, rank) + 1.35 * sim.sheet.total.ap + 0.15 * bonus(sim.sheet, 'health'), { ally: true });
      },
      describe(rank, sheet) {
        return [`Ally shield: ${fmt(rankValue(R_SHIELD, rank) + 1.35 * sheet.total.ap + 0.15 * bonus(sheet, 'health'))}`];
      },
    },
  },
};
