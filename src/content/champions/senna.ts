/**
 * Senna — numbers from CommunityDragon game data (reference/kits/Senna.json, 16.24),
 * mechanics from the League Wiki.
 */
import { attacksPerSecond, bonus, totalCritDamage, type ChampionKit, type Effect, type EffectContext, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon, shield } from './shared';

const ID = 'kit:Senna';

const AD_PER_MIST = 0.75;
const MIST_PER_CRIT = 20; // every 20 Mist: +10% crit chance (and +20 range)
const CRIT_PER_STEP = 10;
const CRIT_DAMAGE_MOD = 0.8; // Senna's crits deal 80% of the usual crit damage
const RELIC_AD = 0.2;
const MARK = 'senna.mark';
const MARK_DURATION = 4;
const MARK_IMMUNE = 'senna.markImmune';

const Q_BASE = [30, 55, 80, 105, 130];
const Q_BONUS_AD = 0.6;
const Q_CD = 15;
const Q_CAST = 0.4; // 80% of the attack windup (0.4 s at base attack speed)
/** Piercing Darkness cast time: 80% of Senna's current windup (wiki; her windup modifier is 0.6). */
const qCast = (sim?: SimApi) => (sim ? 0.8 * sim.attackWindup() : Q_CAST);
const Q_CDR_PER_ATTACK = 1;

const W_BASE = [70, 110, 150, 190, 230];
const W_BONUS_AD = 0.9;
const W_CD = 11;
const W_CAST = 0.25;
const W_TRAVEL = 0.5; // ~600 units at 1200 speed
const W_DELAY = 1;
const W_ROOT = [1.25, 1.5, 1.75, 2, 2.25];

const E_CD = [26, 24.5, 23, 21.5, 20];

const R_BASE = [250, 400, 550];
const R_BONUS_AD = 1.15;
const R_AP = 0.7;
const R_CD = [140, 120, 100];
const R_CAST = 1;

/** Mist stacks from the options: a fixed count, or a rate × game time. */
function mistFor(ctx: EffectContext) {
  const n = ctx.opt<string>('mistMode') === 'fixed' ? ctx.opt<number>('mist') : ctx.opt<number>('mistPerMinute') * ctx.gameMinute;
  return Math.max(0, Math.floor(n));
}

/** The Mist AD is Senna's only 'kit' AD, so the sheet carries the stack count. */
const mistOf = (sheet: StatSheet) => Math.round((sheet.flatByKind.kit?.ad ?? 0) / AD_PER_MIST);
/** Dawning Shadow ally shield: 120/160/200 (+50% AP) (+1.5 per Mist). */
const rShield = (rank: number, sheet: StatSheet) => [120, 160, 200][rank - 1] + 0.5 * sheet.total.ap + 1.5 * mistOf(sheet);

/** Weakened Soul: 1% of current health per level, up to 10% at level 10. */
export const soulPct = (level: number) => Math.min(level, 10) / 100;
/** Mark immunity after consuming it: 6 / 5 / 4 s at levels 1 / 6 / 11. */
const immunity = (level: number) => (level >= 11 ? 4 : level >= 6 ? 5 : 6);

/** Senna's crit damage: 80% of the total (160% at the base 200%). */
export const sennaCritDamage = (s: StatSheet) => CRIT_DAMAGE_MOD * totalCritDamage(s);

/**
 * A hit on the champion: consumes the mark (bonus physical damage, returned) or marks it.
 * Returns 0 when no damage is due.
 */
function weakenedSoul(sim: SimApi) {
  const t = sim.target;
  if (t.getStacks(MARK) > 0) {
    t.clearStacks(MARK);
    t.setStacks(MARK_IMMUNE, 1, immunity(sim.level));
    return soulPct(sim.level) * t.hp;
  }
  if (t.getStacks(MARK_IMMUNE) <= 0) t.setStacks(MARK, 1, MARK_DURATION);
  return 0;
}

function soulOnAbility(sim: SimApi, slot: string) {
  const raw = weakenedSoul(sim);
  if (raw > 0) sim.deal(hit(ID, slot, 'P · Weakened Soul', 'physical', raw, ['proc']));
}

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_BONUS_AD * bonus(s, 'ad');
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + W_BONUS_AD * bonus(s, 'ad');
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_BONUS_AD * bonus(s, 'ad') + R_AP * s.total.ap;

/**
 * Weakened Soul: a hit marks the target, the next one takes a share of its current health, then
 * it is immune for a while. Followed along a combo; in a rotation a cycle is the immunity plus
 * a hit and a half.
 */
function souls(ctx: AnalyticContext, w: AnalyticWindow) {
  const imm = immunity(ctx.level);
  if (!w.castTimes) {
    const n = w.autos + (w.castsBySlot.Q ?? 0) + (w.castsBySlot.W ?? 0) + (w.castsBySlot.R ?? 0);
    if (!(n > 0)) return 0;
    return (w.duration / (imm + (1.5 * w.duration) / n)) * soulPct(ctx.level) * ctx.targetHp * ctx.target.maxHealth;
  }
  const ts = [
    ...(w.autoTimes ?? []),
    ...(w.castTimes.Q ?? []).map((t) => t + Q_CAST),
    ...(w.castTimes.W ?? []).map((t) => t + W_CAST + W_TRAVEL),
    ...(w.castTimes.R ?? []).map((t) => t + R_CAST),
  ].sort((a, b) => a - b);
  let marked = false;
  let immuneUntil = -1;
  let sum = 0;
  for (const t of ts) {
    if (marked) {
      marked = false;
      immuneUntil = t + imm;
      sum += soulPct(ctx.level) * ctx.targetHpAt(t) * ctx.target.maxHealth;
    } else if (t >= immuneUntil) marked = true;
  }
  return sum;
}

const effect: Effect = {
  id: ID,
  name: 'Senna',
  kind: 'kit',
  analytic: {
    // Senna's crits deal 80% of the usual crit damage.
    autoAttack: (ctx) => ctx.sheet.total.ad * (1 + Math.min(1, ctx.sheet.total.critChance / 100) * (sennaCritDamage(ctx.sheet) - 1)),
    damage: (ctx, w) => [
      { source: 'P · Relic Cannon', physical: (w.autos + (w.castsBySlot.Q ?? 0)) * RELIC_AD * ctx.sheet.total.ad, onHit: true },
      { source: 'P · Weakened Soul', physical: souls(ctx, w) },
    ],
  },
  assumptions: ['gameMinute'],
  options: [
    {
      id: 'mistMode',
      label: 'Mist stacks',
      type: 'select',
      default: 'time',
      choices: [
        { value: 'time', label: 'From game time' },
        { value: 'fixed', label: 'Fixed number' },
      ],
      affects: ['damage'],
      help: 'Each Mist stack gives 0.75 AD; every 20 give 10% crit chance. "From game time" uses stacks per minute × the game time setting.',
    },
    {
      id: 'mistPerMinute',
      label: 'Mist stacks per minute (from game time)',
      type: 'number',
      default: 3,
      min: 0,
      max: 10,
      step: 0.1,
      affects: ['damage'],
    },
    {
      id: 'mist',
      label: 'Mist stacks (fixed number)',
      type: 'number',
      default: 60,
      min: 0,
      max: 500,
      step: 1,
      affects: ['damage'],
    },
  ],
  notes: [
    'Mist stacks gained during the fight (souls, Weakened Soul) are not added.',
    'Last Embrace hits 0.5 s after its cast (travel time at mid range).',
  ],
  modifiers(ctx) {
    const n = mistFor(ctx);
    if (!n) return [];
    return [
      { stat: 'ad', op: 'add', value: AD_PER_MIST * n, kind: 'kit', source: 'Absolution' },
      { stat: 'critChance', op: 'add', value: CRIT_PER_STEP * Math.floor(n / MIST_PER_CRIT), kind: 'kit', source: 'Absolution' },
    ];
  },
  hooks: {
    onAttack(sim, h) {
      if (h.basic) {
        // Crits deal 80% of the usual crit damage: folded into the multiplier.
        h.basic.multiplier *= sim.critMultiplier(sennaCritDamage(sim.sheet));
        h.basic.canCrit = false;
        if (sim.rank('Q') > 0) sim.setCooldownRemaining('Q', Math.max(0, sim.cooldownRemaining('Q') - Q_CDR_PER_ATTACK));
      }
      // Relic Cannon on-hit (also on Piercing Darkness, which applies on-hit effects).
      h.addOnHit(hit(ID, 'P', 'P · Relic Cannon', 'physical', RELIC_AD * sim.sheet.total.ad, ['onHit']));
      const soul = weakenedSoul(sim);
      if (soul > 0) h.addOnHit(hit(ID, 'P', 'P · Weakened Soul', 'physical', soul, ['proc']));
    },
  },
};

export const senna: ChampionKit = {
  key: 'Senna',
  effect,
  passive: {
    name: 'Absolution',
    icon: kitIcon('Senna', 'P'),
    describe(sheet, level) {
      const n = mistOf(sheet);
      return [
        `Mist: ${n} stacks → +${fmt(AD_PER_MIST * n, 1)} AD, +${CRIT_PER_STEP * Math.floor(n / MIST_PER_CRIT)}% crit chance`,
        `On-hit: ${fmt(RELIC_AD * sheet.total.ad)} physical; crits deal ${fmt(sennaCritDamage(sheet) * 100)}%`,
        `Weakened Soul: ${fmt(soulPct(level) * 100)}% current health (every other hit, then ${immunity(level)} s immunity)`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['W', 'AA', 'Q', 'AA', 'AA', 'R'],
  defaultPriority: ['R', 'Q', 'W', 'AA'],
  abilities: {
    // "Senna fires a beam through a target, dealing 30–130 (+60% bonus AD) physical damage to
    // enemies. Applies on-hit effects. Attacks reduce its cooldown by 1 s."
    Q: {
      slot: 'Q',
      name: 'Piercing Darkness',
      icon: kitIcon('Senna', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: (_rank, _sheet, sim) => qCast(sim),
      analytic: {
        damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }),
        aoe: true,
        attacks: 1,
        // Each attack takes 1 s off it.
        period: (_rank, ctx, cd) => cd / (1 + Q_CDR_PER_ATTACK * attacksPerSecond(ctx.sheet)),
        restore: (rank, ctx) => [{ type: 'heal', amount: [40, 60, 80, 100, 120][rank - 1] + 0.35 * ctx.sheet.total.ap + 0.4 * bonus(ctx.sheet, 'ad'), ally: true }],
      },
      cast(sim, rank) {
        sim.schedule(qCast(sim), () => {
          // Applies on-attack and on-hit effects to its target (wiki), so it counts as an attack.
          sim.strike(hit(ID, 'Q', 'Q · Piercing Darkness', 'physical', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          heal(sim, 'Senna', 'Q', 'Q · Piercing Darkness', [40, 60, 80, 100, 120][rank - 1] + 0.35 * sim.sheet.total.ap + 0.4 * bonus(sim.sheet, 'ad'), { ally: true });
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet))} + on-hit effects`];
      },
    },
    // "Senna sends forth Black Mist, dealing 70–230 (+90% bonus AD) physical damage to the first
    // enemy hit. After 1 s, it roots them for 1.25–2.25 s."
    W: {
      slot: 'W',
      name: 'Last Embrace',
      icon: kitIcon('Senna', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: () => W_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: wDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(W_CAST + W_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Last Embrace', 'physical', wDamage(rank, sim.sheet)));
          soulOnAbility(sim, 'W');
          sim.schedule(W_DELAY, () => sim.applyCC('root', rankValue(W_ROOT, rank)));
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(wDamage(rank, sheet))}; root ${rankValue(W_ROOT, rank)} s after 1 s`];
      },
    },
    // Curse of the Black Mist: camouflage and movement speed only.
    E: {
      slot: 'E',
      name: 'Curse of the Black Mist',
      icon: kitIcon('Senna', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Camouflage and bonus movement speed (no damage).'];
      },
    },
    // "After 1 s, Senna fires a global beam dealing 250/400/550 (+115% bonus AD) (+70% AP)
    // physical damage to enemy champions hit." (The ally shield doesn't cover Senna.)
    R: {
      slot: 'R',
      name: 'Dawning Shadow',
      icon: kitIcon('Senna', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet) }),
        aoe: true,
        restore: (rank, ctx) => [{ type: 'shield', amount: rShield(rank, ctx.sheet), ally: true }],
      },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          shield(sim, 'Senna', 'R', 'R · Dawning Shadow', rShield(rank, sim.sheet), { ally: true });
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Dawning Shadow', 'physical', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          soulOnAbility(sim, 'R');
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(rDamage(rank, sheet))}`, `Ally shield: ${fmt(rShield(rank, sheet))}`];
      },
    },
  },
};
