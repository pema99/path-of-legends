/**
 * Garen — numbers from CommunityDragon game data (reference/kits/Garen.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, totalCritDamage, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Garen';

const Q_BASE = [30, 60, 90, 120, 150];
const Q_AD = 0.5; // game data: TotalDamage = BaseDamage + 1.5 × AD, i.e. the attack (1.0 AD) + 0.5 AD bonus
const Q_CD = 8;
const Q_SILENCE = 1.5;

const W_CD = [22, 19.5, 17, 14.5, 12];
const W_DR = [0.25, 0.29, 0.33, 0.37, 0.41];
const W_SHIELD = [65, 85, 105, 125, 145];
const W_SHIELD_HP = 0.18;
const W_RESIST_MAX = 30;

const E_CD = [9, 8.25, 7.5, 6.75, 6];
const E_BASE = [4, 7, 10, 13, 16];
const E_AD = [0.4, 0.43, 0.46, 0.49, 0.52];
const E_DURATION = 3;
const E_SPINS = 7;
const E_AS_PER_SPIN = 25; // +1 spin per 25% bonus attack speed
const E_CRIT_MOD = 0.3;
const E_NEAREST = 0.25;
const E_SHRED = 0.25;
const E_SHRED_HITS = 6;
const E_SHRED_DURATION = 6;
const E_SHRED_DEBUFF = 'garen.eShred';

const R_BASE = [125, 200, 275];
const R_MISSING = [0.25, 0.3, 0.35];
const R_CD = [120, 100, 80];
const R_CAST = 0.435;

const qBonus = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AD * sheet.total.ad;

/** Judgment spins: 7 + 1 per 25% bonus attack speed. */
export const judgmentSpins = (sheet: StatSheet) => E_SPINS + Math.floor(Math.max(0, sheet.total.attackSpeed) / E_AS_PER_SPIN);

const eSpin = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + rankValue(E_AD, rank) * sheet.total.ad;

/** Judgment's crit damage: 1 + 30% × (crit damage − 1), e.g. 130% at the base 200%. */
const eCritDamage = (sheet: StatSheet) => 1 + E_CRIT_MOD * (totalCritDamage(sheet) - 1);

/** An empowered Decisive Strike waiting for the next basic attack (identified by its cast time). */
const qState = simState(() => ({ pending: false, castAt: -1 }));
/** The current Judgment spin (id cancels its remaining spins when Demacian Justice interrupts it). */
const spinState = simState(() => ({ id: 0, until: -1 }));

/** Decisive Strike's cooldown starts when the empowered attack lands (post-effect). */
function startQCooldown(sim: SimApi, _castAt: number) {
  sim.restartCooldown('Q');
}

const eCritFactor = (s: StatSheet) => 1 + Math.min(1, s.total.critChance / 100) * (eCritDamage(s) - 1);
const rHp = (ctx: AnalyticContext, w: AnalyticWindow) => {
  const t = w.castTimes?.R?.[0];
  return t !== undefined ? ctx.targetHpAt(t) : ctx.targetHp;
};

const effect: Effect = {
  id: ID,
  name: 'Garen',
  kind: 'kit',
  analytic: {
    // Judgment's armor shred after 6 spin hits (6 s).
    shred: (ctx, type, w) =>
      type === 'physical' && ctx.rank('E') > 0 && judgmentSpins(ctx.sheet) >= E_SHRED_HITS
        ? { pct: E_SHRED * uptime(w.castsBySlot.E ?? 0, w, E_DURATION + E_SHRED_DURATION) }
        : undefined,
  },
  options: [
    {
      id: 'courageResists',
      label: 'Courage bonus armor and MR from kills',
      type: 'number',
      default: W_RESIST_MAX,
      min: 0,
      max: W_RESIST_MAX,
      step: 1,
      affects: ['ehp'],
      help: '0.2 per kill, up to 30 (150 kills): usually full by mid game.',
    },
    {
      id: 'courageActive',
      label: 'Courage (W) active in eHP',
      type: 'select',
      default: 'full',
      choices: [
        { value: 'off', label: 'Not counted' },
        { value: 'dr', label: 'Damage reduction only (4 s)' },
        { value: 'full', label: 'Damage reduction and shield' },
      ],
      affects: ['ehp'],
      help: 'Courage reduces damage taken for 4 s; the shield only lasts the first 0.75 s.',
    },
    {
      id: 'eNearest',
      label: 'Target is the enemy nearest to Garen (Judgment +25% damage)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
  ],
  notes: [
    'If no basic attack follows Decisive Strike, its bonus damage is still counted (as if the attack landed).',
    'Demacian Justice during Judgment ends the spin, but attacks stay blocked until it would have ended.',
    'Judgment spins count all bonus attack speed (in game, only items and level growth).',
  ],
  modifiers(ctx) {
    // The passive only stacks once Courage is learned (patch 25.23).
    const r = ctx.rank('W') > 0 ? Math.min(W_RESIST_MAX, Math.max(0, ctx.opt<number>('courageResists'))) : 0;
    if (!r) return [];
    return [
      { stat: 'armor', op: 'add', value: r, kind: 'kit', source: 'Courage' },
      { stat: 'mr', op: 'add', value: r, kind: 'kit', source: 'Courage' },
    ];
  },
  hooks: {
    onAttack(sim, h) {
      const st = sim.state(qState);
      if (!st.pending || !h.basic) return;
      st.pending = false;
      // The attack crits as normal; the bonus damage doesn't (wiki).
      h.basic.flat += qBonus(sim.rank('Q'), sim.sheet);
      h.basic.source = 'Q · Decisive Strike';
      sim.applyCC('silence', Q_SILENCE);
      startQCooldown(sim, st.castAt);
    },
    resistReduction(sim, type) {
      if (type === 'physical' && sim.target.hasDebuff(E_SHRED_DEBUFF)) return { pct: E_SHRED };
      return undefined;
    },
  },
  defense(ctx) {
    const mode = ctx.opt<string>('courageActive');
    const rank = ctx.rank('W');
    if (mode === 'off' || rank <= 0) return undefined;
    const dr = rankValue(W_DR, rank);
    const shield = mode === 'full' ? rankValue(W_SHIELD, rank) + W_SHIELD_HP * bonus(ctx.sheet, 'health') : 0;
    return {
      reduction: { all: dr },
      shield,
      describe: () => [
        `Courage: ${fmt(dr * 100)}% damage reduction` + (shield ? ` + ${fmt(shield)} shield` : ''),
      ],
    };
  },
};

export const garen: ChampionKit = {
  key: 'Garen',
  effect,
  passive: {
    name: 'Perseverance',
    icon: kitIcon('Garen', 'P'),
    describe() {
      return ['Regenerates a percentage of max health when out of combat.'];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  // R interrupts the spin, so the combo attacks once after it ends before casting R.
  defaultCombo: ['AA', 'Q', 'AA', 'E', 'AA', 'R'],
  defaultPriority: ['R', 'Q', 'AA', 'E', 'W'],
  abilities: {
    // "Garen's next basic attack within 4.5 seconds [...] deals 30–150 (+50% AD) bonus physical
    // damage and silences the target. Resets Garen's basic attack timer." Cooldown 8 s, post-effect.
    Q: {
      slot: 'Q',
      name: 'Decisive Strike',
      icon: kitIcon('Garen', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ physical: qBonus(rank, ctx.sheet) }),
        resets: 1,
        cc: 1,
        cycleExtra: (_rank, ctx) => 0.25 / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        const st = sim.state(qState);
        const castAt = sim.t;
        st.pending = true;
        st.castAt = castAt;
        sim.resetAttack();
        // Castable during Judgment, but the empowered attack waits for the spin to end.
        const spinLeft = Math.max(0, sim.state(spinState).until - sim.t);
        if (spinLeft > 0) sim.blockAttacks(spinLeft);
        // If no attack consumes the empowerment within one attack period (combo without AA, or
        // analytical mode), count the bonus damage anyway.
        sim.schedule(spinLeft + 1 / attacksPerSecond(sim.sheet), () => {
          if (!st.pending || st.castAt !== castAt) return;
          st.pending = false;
          if (sim.target.targetable) {
            sim.deal(hit(ID, 'Q', 'Q · Decisive Strike', 'physical', qBonus(rank, sim.sheet), ['basic']));
            sim.applyCC('silence', Q_SILENCE);
          }
          startQCooldown(sim, castAt);
        });
      },
      describe(rank, sheet) {
        return [
          `Next attack: +${fmt(qBonus(rank, sheet))} physical (${fmt(rankValue(Q_BASE, rank))} + 50% AD), resets the attack timer`,
        ];
      },
    },
    // "Passive: 0.2 bonus armor and MR per kill, up to 30. Active: Garen reduces incoming damage by
    // 25–41% for 4 s, and gains a 65–145 (+18% bonus health) shield for 0.75 s."
    W: {
      slot: 'W',
      name: 'Courage',
      icon: kitIcon('Garen', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [{ type: 'shield', amount: rankValue(W_SHIELD, rank) + W_SHIELD_HP * bonus(ctx.sheet, 'health'), inEhp: ctx.opt<string>('courageActive') === 'full' }],
      },
      cast(sim, rank) {
        shield(sim, 'Garen', 'W', 'W · Courage', rankValue(W_SHIELD, rank) + W_SHIELD_HP * bonus(sim.sheet, 'health'), { inEhp: sim.opt<string>(ID, 'courageActive') === 'full' });
      },
      describe(rank, sheet) {
        const shield = rankValue(W_SHIELD, rank) + W_SHIELD_HP * bonus(sheet, 'health');
        return [`Damage reduction: ${fmt(rankValue(W_DR, rank) * 100)}% for 4 s; shield ${fmt(shield)} for 0.75 s`];
      },
    },
    // "Garen spins for 3 s, dealing 4–16 (+40–52% AD) physical damage per spin; 7 spins + 1 per 25%
    // bonus attack speed. Spins can crit for 30% bonus crit damage (scaled by crit damage). The
    // nearest enemy takes 25% more damage. Champions hit 6 times lose 25% armor for 6 s."
    // Cooldown 9–6 s, post-effect.
    E: {
      slot: 'E',
      name: 'Judgment',
      icon: kitIcon('Garen', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      // No attacks while spinning; Q and W stay castable, R interrupts the spin (wiki).
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ physical: judgmentSpins(ctx.sheet) * eSpin(rank, ctx.sheet) * (ctx.opt<boolean>('eNearest') ? 1 + E_NEAREST : 1) * eCritFactor(ctx.sheet) }),
        hits: (_rank, ctx) => judgmentSpins(ctx.sheet),
        aoe: true,
        lockout: () => E_DURATION,
        cycleExtra: () => E_DURATION,
      },
      cast(sim, rank) {
        // Post-effect cooldown: the cooldown runs after the 3 s spin.
        sim.setCooldownRemaining('E', sim.cooldownRemaining('E') + E_DURATION);
        sim.blockAttacks(E_DURATION);
        const spin = sim.state(spinState);
        const id = ++spin.id;
        spin.until = sim.t + E_DURATION;
        const spins = judgmentSpins(sim.sheet);
        const interval = E_DURATION / spins;
        const nearest = sim.opt<boolean>(ID, 'eNearest') ? 1 + E_NEAREST : 1;
        let hits = 0;
        for (let i = 1; i <= spins; i++)
          sim.schedule(i * interval, () => {
            if (spin.id !== id || !sim.target.targetable) return;
            const raw = eSpin(rank, sim.sheet) * nearest * sim.critMultiplier(eCritDamage(sim.sheet));
            sim.deal(hit(ID, 'E', 'E · Judgment', 'physical', raw, ['ability', 'aoe']));
            hits++;
            if (hits >= E_SHRED_HITS) sim.target.setDebuff(E_SHRED_DEBUFF, E_SHRED_DURATION);
          });
      },
      describe(rank, sheet) {
        const spins = judgmentSpins(sheet);
        return [
          `${spins} spins × ${fmt(eSpin(rank, sheet))} physical = ${fmt(spins * eSpin(rank, sheet))} (before crits; +25% on the nearest enemy)`,
          `After 6 hits: −25% armor for 6 s`,
        ];
      },
    },
    // "Garen deals 125/200/275 (+25/30/35% of the target's missing health) true damage."
    R: {
      slot: 'R',
      name: 'Demacian Justice',
      icon: kitIcon('Garen', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx, w) => ({ true: rankValue(R_BASE, rank) + rankValue(R_MISSING, rank) * (1 - rHp(ctx, w)) * ctx.target.maxHealth }) },
      cast(sim, rank) {
        // Demacian Justice interrupts Judgment: the remaining spins are lost and E's post-effect
        // cooldown starts now.
        const spin = sim.state(spinState);
        if (spin.until > sim.t) {
          sim.setCooldownRemaining('E', sim.cooldownRemaining('E') - (spin.until - sim.t));
          // ENGINE-GAP: attacks stay blocked until the spin would have ended (blockAttacks can't be lifted).
          spin.id++;
          spin.until = sim.t;
        }
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          const missing = Math.max(0, sim.target.maxHp - sim.target.hp);
          sim.deal(hit(ID, 'R', 'R · Demacian Justice', 'true', rankValue(R_BASE, rank) + rankValue(R_MISSING, rank) * missing));
        });
      },
      describe(rank, _sheet, target) {
        const missing = target.maxHealth * (1 - target.startHealthPct);
        return [
          `True damage: ${fmt(rankValue(R_BASE, rank))} + ${fmt(rankValue(R_MISSING, rank) * 100)}% missing health` +
            ` (${fmt(rankValue(R_BASE, rank) + rankValue(R_MISSING, rank) * missing)} at the target's starting health)`,
        ];
      },
    },
  },
};
