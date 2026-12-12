/**
 * Olaf — numbers from CommunityDragon game data (reference/kits/Olaf.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { attacksPerSecond, simState, type ChampionKit, type Effect, type Modifier, type SimApi, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { byLevelGrowth, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Olaf';

const P_MISSING_CAP = 0.7; // full bonus at 70% missing health (MaxStatsThreshold 0.3 health left)

const Q_BASE = [70, 120, 170, 220, 270];
const Q_CD = 9;
const Q_CAST = 0.25;
const Q_TRAVEL = 0.25; // ~400 units at 1600 speed
const Q_SHRED = 0.2;
const Q_SHRED_DURATION = 4;
const Q_SHRED_DEBUFF = 'olaf.qShred';
const Q_PICKUP_DELAY = 1; // walking to the axe, which lands beyond the target
const Q_PICKUP_CD = 2.5; // MinimumCooldown (× cooldown multiplier: reduced by haste)

const W_AS = [40, 50, 60, 70, 80];
const W_DURATION = 5;
const W_CD = [16, 15, 14, 13, 12];
const W_SHIELD = [10, 40, 70, 100, 130];
const W_SHIELD_MISSING = 0.175;
const W_BUFF = 'olaf.w';

const E_BASE = [70, 115, 160, 205, 250];
const E_AD = 0.5;
const E_CD = [11, 10, 9, 8, 7];
const E_CDR_PER_ATTACK = 1;
const E_CAST = 0.25;
const E_CAST_MIN = 0.175;
const E_CAST_AS_CAP = 125;

const R_RESISTS = [10, 15, 20];
const R_AD = [10, 20, 30];
const R_AD_AMP = 0.25;
const R_CD = [100, 90, 80];
const R_DURATION = 3;
const R_EXTEND = 2.5;
const R_BUFF = 'olaf.r';

/** Berserker Rage's maximum bonus attack speed (%), 50% → 100% on the standard growth curve. */
export const rageMaxAS = (level: number) => byLevelGrowth(50, 100, level);
const missingFraction = (selfHealthPct: number) => Math.min(1, Math.max(0, 1 - selfHealthPct / 100) / P_MISSING_CAP);

const bonusAd = (sheet: StatSheet) => sheet.total.ad - sheet.base.ad;
const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + bonusAd(sheet);
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AD * sheet.total.ad;
/** Reckless Swing cast time: 0.25 s → 0.175 s at 125% bonus attack speed. */
const eCast = (sheet?: StatSheet) =>
  E_CAST - (E_CAST - E_CAST_MIN) * Math.min(1, Math.max(0, (sheet?.total.attackSpeed ?? 0) / E_CAST_AS_CAP));
/** Tough It Out shield: 10–130 + 17.5% missing health (missing health capped at 70%). */
export const wShield = (rank: number, maxHealth: number, selfHealthPct: number) =>
  rankValue(W_SHIELD, rank) + W_SHIELD_MISSING * Math.min(P_MISSING_CAP, Math.max(0, 1 - selfHealthPct / 100)) * maxHealth;

/** Ragnarok: +10–30 (+25% AD) bonus AD; the 25% is of his AD before the buff (it doesn't amplify the flat part). */
const rMods = (rank: number): Modifier[] => [
  { stat: 'ad', op: 'add', stage: 3, value: (s: StatSheet) => rankValue(R_AD, rank) + R_AD_AMP * s.total.ad, kind: 'buff', source: 'Ragnarok' },
];
const rState = simState(() => ({ until: -1 }));

/** Attacks and Reckless Swing on a champion extend Ragnarok to at least 2.5 s remaining. */
function extendRagnarok(sim: SimApi) {
  const st = sim.state(rState);
  if (st.until <= sim.t) return;
  if (st.until < sim.t + R_EXTEND) {
    st.until = sim.t + R_EXTEND;
    sim.setBuff(R_BUFF, rMods(sim.rank('R')), R_EXTEND);
  }
}

/** Ragnarok: attacks keep extending it, so it lasts the rest of a fight once cast. */
const ragnarokUp = (w: AnalyticWindow) => {
  const r = w.castTimes?.R?.[0];
  if (r !== undefined) return w.duration > 0 ? Math.max(0, (w.duration - r) / w.duration) : 0;
  return (w.castsBySlot.R ?? 0) > 0 ? 1 : 0;
};

const effect: Effect = {
  id: ID,
  name: 'Olaf',
  kind: 'kit',
  analytic: {
    stats: (ctx, w) => {
      const mods: Modifier[] = [];
      const wr = ctx.rank('W');
      const up = wr > 0 ? uptime(w.castsBySlot.W ?? 0, w, W_DURATION) : 0;
      if (up > 0) mods.push({ stat: 'attackSpeed', op: 'add', value: up * rankValue(W_AS, wr), kind: 'buff', source: 'Tough It Out' });
      const r = ctx.rank('R');
      const rag = r > 0 ? ragnarokUp(w) : 0;
      if (rag > 0) for (const m of rMods(r)) mods.push({ ...m, value: (s: StatSheet) => rag * (m.value as (s: StatSheet) => number)(s) });
      return mods;
    },
    shred: (ctx, type, w) => (type === 'physical' && ctx.rank('Q') > 0 ? { pct: Q_SHRED * uptime(w.castsBySlot.Q ?? 0, w, Q_CAST + Q_TRAVEL + Q_SHRED_DURATION) } : undefined),
  },
  assumptions: ['selfHealthPct'],
  options: [
    {
      id: 'qPickup',
      label: 'Pick up Undertow’s axe (cooldown drops to 2.5 s)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Assumes the axe is picked up 1 s after it lands.',
    },
    {
      id: 'wShield',
      label: 'Tough It Out shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: 'Scales with missing health (your health setting).',
    },
  ],
  notes: [
    'Berserker Rage and Tough It Out scale with your health setting (Olaf’s missing health).',
    'Undertow’s axe is picked up 1 s after landing when the option is on.',
  ],
  modifiers(ctx) {
    const mods: Modifier[] = [];
    const f = missingFraction(ctx.selfHealthPct);
    if (f > 0)
      mods.push(
        { stat: 'attackSpeed', op: 'add', value: f * rageMaxAS(ctx.level), kind: 'kit', source: 'Berserker Rage' },
        { stat: 'lifeSteal', op: 'add', value: f * byLevelGrowth(8, 25, ctx.level), kind: 'kit', source: 'Berserker Rage' },
      );
    const r = ctx.rank('R');
    if (r > 0) {
      const v = rankValue(R_RESISTS, r);
      mods.push({ stat: 'armor', op: 'add', value: v, kind: 'kit', source: 'Ragnarok' });
      mods.push({ stat: 'mr', op: 'add', value: v, kind: 'kit', source: 'Ragnarok' });
    }
    return mods;
  },
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      if (sim.rank('E') > 0) sim.setCooldownRemaining('E', Math.max(0, sim.cooldownRemaining('E') - E_CDR_PER_ATTACK));
      extendRagnarok(sim);
    },
    resistReduction(sim, type) {
      if (type === 'physical' && sim.target.hasDebuff(Q_SHRED_DEBUFF)) return { pct: Q_SHRED };
      return undefined;
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('wShield') || rank <= 0) return undefined;
    const shield = wShield(rank, ctx.sheet.total.health, ctx.setting<number>('selfHealthPct'));
    return { shield, describe: () => [`Tough It Out shield: ${fmt(shield)}`] };
  },
};

export const olaf: ChampionKit = {
  key: 'Olaf',
  effect,
  passive: {
    name: 'Berserker Rage',
    icon: kitIcon('Olaf', 'P'),
    describe(_sheet, level) {
      return [`Up to +${fmt(rageMaxAS(level), 1)}% attack speed at 70% missing health (scales linearly).`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['Q', 'R', 'W', 'AA', 'E', 'AA', 'AA', 'Q', 'AA', 'E'],
  defaultPriority: ['R', 'W', 'E', 'Q', 'AA'],
  abilities: {
    // "Throws an axe dealing 70–270 (+100% bonus AD) physical damage and reducing armor by 20%
    // for 4 s. Picking up the axe sets the cooldown to 2.5 s." Cast time 0.25 s.
    Q: {
      slot: 'Q',
      name: 'Undertow',
      icon: kitIcon('Olaf', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
        // Picking up the axe brings the cooldown down to 2.5 s.
        period: (_rank, ctx, cd) =>
          ctx.opt<boolean>('qPickup') ? Math.min(cd, Q_CAST + Q_TRAVEL + Q_PICKUP_DELAY + (Q_PICKUP_CD * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste)) : cd,
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (sim.target.targetable) {
            sim.deal(hit(ID, 'Q', 'Q · Undertow', 'physical', qDamage(rank, sim.sheet), ['ability', 'aoe']));
            sim.target.setDebuff(Q_SHRED_DEBUFF, Q_SHRED_DURATION);
            sim.applyCC('slow', 2);
          }
          if (!sim.opt<boolean>(ID, 'qPickup')) return;
          sim.schedule(Q_PICKUP_DELAY, () => {
            const before = sim.cooldownRemaining('Q');
            sim.setCooldown('Q', Q_PICKUP_CD);
            if (sim.cooldownRemaining('Q') > before) sim.setCooldownRemaining('Q', before);
          });
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet))}; −20% armor for 4 s`];
      },
    },
    // "Gains 40–80% attack speed for 5 s and a 10–130 (+17.5% missing health) shield for 2.5 s.
    // Resets the attack timer."
    W: {
      slot: 'W',
      name: 'Tough It Out',
      icon: kitIcon('Olaf', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        resets: 1,
        restore: (rank, ctx) => [{ type: 'shield', amount: wShield(rank, ctx.sheet.total.health, ctx.setting<number>('selfHealthPct')), inEhp: ctx.opt<boolean>('wShield') }],
      },
      cast(sim, rank) {
        sim.setBuff(W_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(W_AS, rank), kind: 'buff', source: 'Tough It Out' }], W_DURATION);
        shield(sim, 'Olaf', 'W', 'W · Tough It Out', wShield(rank, sim.sheet.total.health, sim.setting<number>('selfHealthPct')), { inEhp: sim.opt<boolean>(ID, 'wShield') });
        sim.resetAttack();
      },
      describe(rank, sheet) {
        return [
          `+${fmt(rankValue(W_AS, rank))}% attack speed for 5 s; resets the attack timer`,
          `Shield: ${fmt(rankValue(W_SHIELD, rank))} + 17.5% missing health (max ${fmt(wShield(rank, sheet.total.health, 30))})`,
        ];
      },
    },
    // "Swings for 70–250 (+50% AD) true damage (costs health). Basic attacks reduce the cooldown by
    // 1 s." Cast time 0.25 → 0.175 s with bonus attack speed.
    E: {
      slot: 'E',
      name: 'Reckless Swing',
      icon: kitIcon('Olaf', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: (_rank, sheet) => eCast(sheet),
      analytic: {
        damage: (rank, ctx) => ({ true: eDamage(rank, ctx.sheet) }),
        lockout: (_rank, ctx) => eCast(ctx.sheet),
        // Each attack takes 1 s off it.
        period: (_rank, ctx, cd) => cd / (1 + E_CDR_PER_ATTACK * attacksPerSecond(ctx.sheet)),
      },
      cast(sim, rank) {
        extendRagnarok(sim);
        sim.schedule(eCast(sim.sheet), () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Reckless Swing', 'true', eDamage(rank, sim.sheet)));
        });
      },
      describe(rank, sheet) {
        return [`True damage: ${fmt(eDamage(rank, sheet))}`, 'Basic attacks reduce the cooldown by 1 s.'];
      },
    },
    // "Passive: 10/15/20 armor and MR. Active: 3 s of CC immunity and 10/20/30 (+25% AD) bonus AD;
    // attacks and Reckless Swing on champions extend it by up to 2.5 s."
    R: {
      slot: 'R',
      name: 'Ragnarok',
      icon: kitIcon('Olaf', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim, rank) {
        sim.state(rState).until = sim.t + R_DURATION;
        sim.setBuff(R_BUFF, rMods(rank), R_DURATION);
      },
      describe(rank, sheet) {
        const ad = (sheet.total.ad + rankValue(R_AD, rank)) * (1 + R_AD_AMP) - sheet.total.ad;
        return [
          `Passive: +${fmt(rankValue(R_RESISTS, rank))} armor and MR`,
          `Active: +${fmt(ad)} AD (${fmt(rankValue(R_AD, rank))} + 25% AD) for 3 s, extended by attacks`,
        ];
      },
    },
  },
};
