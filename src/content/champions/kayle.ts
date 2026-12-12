/**
 * Kayle — numbers from CommunityDragon game data (reference/kits/Kayle.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Kayle/*).
 *
 * Divine Ascent changes Kayle by level: 1 Zealous (stacking attack speed), 6 Arisen (ranged,
 * 525 range), 11 Aflame (fire waves while Exalted), 16 Transcendent (625 range, permanently
 * Exalted). Current game data has no true-damage step at 16.
 */
import { critFactor, stacksOf, unfollowed, uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Kayle';

// Passive
const ZEAL_AS = 6; // bonus attack speed per stack, percent
const ZEAL_MAX = 5;
const ZEAL_DURATION = 5;
const ZEAL_BUFF = 'kayle.zeal';
const ARISEN = 6;
const AFLAME = 11;
const TRANSCENDENT = 16;

// Q — game data cooldown 12/11/10/9/8 (Data Dragon and the wiki: 10–8).
const Q_BASE = [60, 90, 120, 150, 180];
const Q_CD = [10, 9.5, 9, 8.5, 8]; // Data Dragon + wiki
const Q_DELAY = 0.25; // portal delay before the sword launches
const Q_WINDUP = 0.193555; // cast time = attack windup: 0.193555 / attack speed (wiki)
const Q_SHRED = 0.15;
const Q_SHRED_DURATION = 4;
const Q_SHRED_DEBUFF = 'kayle.qShred';

// W
const W_CD = 15;

// E
const E_PASSIVE = [15, 20, 25, 30, 35];
const E_EXECUTE = [8, 8.5, 9, 9.5, 10]; // percent of missing health
const E_CD = [8, 7.5, 7, 6.5, 6];

// R — game data cooldown 160/120/80 (Data Dragon and the wiki: 140/110/80).
const R_BASE = [200, 300, 400];
const R_CD = [140, 110, 80]; // Data Dragon + wiki
const R_CAST = 0.5;
const R_DELAY = 2.5; // the swords fall 2.5 s after the cast starts

/** Fire wave: 20, +3 per level from 12 (game data levelBreakpoints), + 10% bonus AD + 25% AP. */
export const waveDamage = (sheet: StatSheet) =>
  20 + 3 * Math.max(0, sheet.level - AFLAME) + 0.1 * bonus(sheet, 'ad') + 0.25 * sheet.total.ap;

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.6 * bonus(s, 'ad') + 0.5 * s.total.ap;
export const ePassiveDamage = (rank: number, s: StatSheet) => rankValue(E_PASSIVE, rank) + 0.1 * bonus(s, 'ad') + 0.2 * s.total.ap;
/** Starfire Spellblade active: (8–10% + 1.5% per 100 AP) of missing health. */
export const eExecuteRatio = (rank: number, s: StatSheet) => (rankValue(E_EXECUTE, rank) + 0.015 * s.total.ap) / 100;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + bonus(s, 'ad') + 0.7 * s.total.ap;

const kayleState = simState(() => ({ zeal: 0, zealUntil: -1, ePending: false, eCastAt: -1 }));

function eExecute(sim: SimApi, rank: number) {
  const missing = Math.max(0, sim.target.maxHp - sim.target.hp);
  return hit(ID, 'E', 'E · Starfire Spellblade', 'magic', eExecuteRatio(rank, sim.sheet) * missing, ['onHit']);
}

/** Starfire Spellblade's cooldown starts when the empowered attack lands (post-effect). */
function startECooldown(sim: SimApi, castAt: number) {
  sim.setCooldownRemaining('E', sim.cooldownRemaining('E') + (sim.t - castAt));
}

/** Zeal stacks (5 s, up to 5); from level 16 she is always Exalted. */
const zeal = (ctx: AnalyticContext, w: AnalyticWindow) => (ctx.level >= TRANSCENDENT ? ZEAL_MAX : stacksOf(w.autos, w, ZEAL_DURATION, ZEAL_MAX, 1));
/** Share of attacks while Exalted (5 stacks; the 5th attack already counts). */
const exaltedShare = (ctx: AnalyticContext, w: AnalyticWindow) => {
  if (ctx.level >= TRANSCENDENT) return 1;
  if (!w.fresh) return zeal(ctx, w) >= ZEAL_MAX - 1e-6 ? 1 : 0;
  return w.autos > 0 ? Math.max(0, w.autos - (ZEAL_MAX - 1)) / w.autos : 0;
};

const effect: Effect = {
  id: ID,
  name: 'Kayle',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const e = ctx.rank('E');
      return [
        { source: 'E · Passive on-hit', magic: e > 0 ? w.attacks * ePassiveDamage(e, ctx.sheet) : 0, onHit: true },
        { source: 'Passive · Fire wave', magic: ctx.level >= AFLAME ? w.autos * exaltedShare(ctx, w) * waveDamage(ctx.sheet) * critFactor(ctx.sheet) : 0, aoe: true },
      ];
    },
    stats: (ctx, w) => {
      if (ctx.level >= TRANSCENDENT) return [];
      const n = zeal(ctx, w);
      return n > 0 ? [{ stat: 'attackSpeed', op: 'add', value: ZEAL_AS * n, kind: 'buff', source: 'Zeal' }] : [];
    },
    // Radiant Blast: 15% resistance reduction for 4 s.
    shred: (_ctx, _type, w) => ({ pct: Q_SHRED * uptime(w.castsBySlot.Q ?? 0, w, Q_DELAY + Q_SHRED_DURATION) }),
  },
  notes: [
    'Zeal stacks start at 0 each fight (permanent from level 16).',
    'Kayle is ranged from level 6: items, runes and the simulation all use her range at the chosen level.',
    'If no attack follows Starfire Spellblade, its on-hit damage is still counted (as if the attack landed).',
  ],
  modifiers(ctx) {
    if (ctx.level < TRANSCENDENT) return [];
    return [{ stat: 'attackSpeed', op: 'add', value: ZEAL_AS * ZEAL_MAX, kind: 'kit', source: 'Transcendent' }];
  },
  hooks: {
    onAttack(sim, h) {
      const st = sim.state(kayleState);
      const eRank = sim.rank('E');
      if (eRank > 0) h.addOnHit(hit(ID, 'E', 'E · Passive on-hit', 'magic', ePassiveDamage(eRank, sim.sheet), ['onHit']));
      if (st.ePending && h.basic) {
        st.ePending = false;
        h.addOnHit(eExecute(sim, eRank)); // missing health before this attack's damage
        startECooldown(sim, st.eCastAt);
      }
      // Zealous: each attack grants a stack (6% AS, up to 5) for 5 s; at 16 it's permanent.
      let exalted = sim.level >= TRANSCENDENT;
      if (!exalted && h.basic) {
        st.zeal = st.zealUntil >= sim.t ? Math.min(ZEAL_MAX, st.zeal + 1) : 1;
        st.zealUntil = sim.t + ZEAL_DURATION;
        sim.setBuff(ZEAL_BUFF, [{ stat: 'attackSpeed', op: 'add', value: ZEAL_AS * st.zeal, kind: 'buff', source: 'Zeal' }], ZEAL_DURATION);
        exalted = st.zeal >= ZEAL_MAX; // the attack reaching the 5th stack already fires a wave
      }
      // Aflame: while Exalted, attacks launch a fire wave (rolls crit).
      if (h.basic && exalted && sim.level >= AFLAME)
        sim.deal(hit(ID, 'P', 'Passive · Fire wave', 'magic', waveDamage(sim.sheet) * sim.critMultiplier(), ['ability', 'aoe']));
    },
    resistReduction(sim) {
      return sim.target.hasDebuff(Q_SHRED_DEBUFF) ? { pct: Q_SHRED } : undefined;
    },
  },
};

export const kayle: ChampionKit = {
  // Ranged from Aflame (level 6): items, runes and eHP use it too.
  isMelee: (level) => level < ARISEN,
  key: 'Kayle',
  effect,
  passive: {
    name: 'Divine Ascent',
    icon: kitIcon('Kayle', 'P'),
    describe(sheet, level) {
      const lines = [
        level >= TRANSCENDENT
          ? 'Transcendent: permanently Exalted (+30% attack speed), 625 range'
          : 'Zealous: +6% attack speed per attack (5 stacks, 5 s)' + (level >= ARISEN ? '; ranged (525)' : ''),
      ];
      if (level >= AFLAME) lines.push(`Fire wave while Exalted: ${fmt(waveDamage(sheet))} magic (20 + 3/level from 12, +10% bonus AD, +25% AP)`);
      return lines;
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['Q', 'AA', 'E', 'AA', 'AA', 'R', 'AA', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'AA', 'W'],
  abilities: {
    // "After 0.25 s a sword launches forward, dealing 60–180 (+60% bonus AD) (+50% AP) magic
    // damage, slowing, and reducing armor and MR by 15% for 4 s. Cast time = attack windup."
    Q: {
      slot: 'Q',
      name: 'Radiant Blast',
      icon: kitIcon('Kayle', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: (_rank, sheet) => (sheet ? Q_WINDUP / attacksPerSecond(sheet) : 0.31),
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        // Damage at the portal delay (missile travel time ignored).
        sim.schedule(Q_DELAY, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Radiant Blast', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 2);
          // The shred applies after the damage (wiki).
          sim.target.setDebuff(Q_SHRED_DEBUFF, Q_SHRED_DURATION);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}`, 'Then −15% armor and magic resist for 4 s'];
      },
    },
    // "Heals Kayle and the nearest ally and grants movement speed." No damage.
    W: {
      slot: 'W',
      name: 'Celestial Blessing',
      icon: kitIcon('Kayle', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => 0.25,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => {
          const amount = [55, 80, 105, 130, 155][rank - 1] + 0.25 * ctx.sheet.total.ap;
          return [{ type: 'heal', amount }, { type: 'heal', amount, ally: true }];
        },
      },
      cast(sim, rank) {
        const amount = [55, 80, 105, 130, 155][rank - 1] + 0.25 * sim.sheet.total.ap;
        heal(sim, 'Kayle', 'W', 'W · Celestial Blessing', amount);
        heal(sim, 'Kayle', 'W', 'W · Celestial Blessing', amount, { ally: true });
      },
      describe(rank, sheet) {
        return [`Heals her and an ally for ${fmt([55, 80, 105, 130, 155][rank - 1] + 0.25 * sheet.total.ap)}; movement speed`];
      },
    },
    // "Passive: 15–35 (+10% bonus AD) (+20% AP) bonus magic damage on-hit. Active: the next attack
    // deals 8–10% (+1.5% per 100 AP) of the target's missing health as bonus magic damage on-hit.
    // Resets the attack timer." Cooldown 8–6 s, post-effect.
    E: {
      slot: 'E',
      name: 'Starfire Spellblade',
      icon: kitIcon('Kayle', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        // The empowered attack's execute: a share of missing health.
        // With no attack after it, its on-hit still counts once.
        damage: (rank, ctx, w) => [
          { source: 'E · Starfire Spellblade', magic: eExecuteRatio(rank, ctx.sheet) * Math.max(0, 1 - ctx.targetHp) * ctx.target.maxHealth },
          { source: 'E · Passive on-hit', magic: unfollowed(w, 'E') * ePassiveDamage(rank, ctx.sheet), onHit: true },
        ],
        resets: 1,
        cycleExtra: (_rank, ctx) => 0.25 / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        const st = sim.state(kayleState);
        const castAt = sim.t;
        st.ePending = true;
        st.eCastAt = castAt;
        sim.resetAttack();
        // If no attack follows within one attack period (combo without AA, analytical mode),
        // count the bonus damage anyway.
        sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
          if (!st.ePending || st.eCastAt !== castAt) return;
          st.ePending = false;
          if (sim.target.targetable) {
            sim.deal(eExecute(sim, rank));
            sim.deal(hit(ID, 'E', 'E · Passive on-hit', 'magic', ePassiveDamage(rank, sim.sheet), ['onHit']));
          }
          startECooldown(sim, castAt);
        });
      },
      describe(rank, sheet, target) {
        const ratio = eExecuteRatio(rank, sheet);
        return [
          `On-hit: ${fmt(ePassiveDamage(rank, sheet))} magic`,
          `Next attack: +${fmt(ratio * 100, 1)}% missing health magic` +
            ` (${fmt(ratio * target.maxHealth * (1 - target.startHealthPct))} at the target's starting health)`,
        ];
      },
    },
    // "Kayle makes an ally (or herself) invulnerable for 2.5 s; then swords rain down for
    // 200/300/400 (+100% bonus AD) (+70% AP) magic damage." Cast time 0.5 s.
    R: {
      slot: 'R',
      name: 'Divine Judgment',
      icon: kitIcon('Kayle', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(R_DELAY, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Divine Judgment', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage after 2.5 s: ${fmt(rDamage(rank, sheet))}`, 'Invulnerability for 2.5 s (not counted in eHP)'];
      },
    },
  },
};
