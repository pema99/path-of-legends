/**
 * Kog'Maw — values from CommunityDragon game data (reference/kits/KogMaw.json, patch 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { bonus, type ChampionKit, type Effect, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:KogMaw';

// Caustic Spittle
const Q_AS = [5, 10, 15, 20, 25]; // passive bonus attack speed (%)
const Q_BASE = [80, 125, 170, 215, 260];
const Q_AP = 0.9;
const Q_SHRED = [0.16, 0.2, 0.24, 0.28, 0.32]; // armor and MR reduction
const Q_SHRED_DURATION = 4;
const Q_SHRED_DEBUFF = 'kogmaw.q';
const Q_CD = 7;
const Q_CAST = 0.25;

// Bio-Arcane Barrage
const W_PCT = [3, 3.75, 4.5, 5.25, 6]; // % target max health on-hit
const W_AP_PCT = 0.015; // +1.5% per 100 AP
const W_DURATION = 8;
const W_CD = 17;
const W_BUFF = 'kogmaw.w';

// Void Ooze
const E_BASE = [70, 110, 150, 190, 230];
const E_AP = 0.65;
const E_CD = 12;
const E_CAST = 0.25;

// Living Artillery
const R_BASE = [100, 140, 180];
const R_AP = [0.35, 0.4, 0.45];
const R_BONUS_AD = 0.75;
const R_CD = [2, 1.5, 1];
const R_CAST = 0.25;
const R_DELAY = 0.6; // the globule lands 0.6 s after the cast
const R_AMP_PER_MISSING = 0.83333; // TooltipMissingHealthDamageAmp: +50% at 40% health
const R_EXECUTE_THRESHOLD = 0.4; // FinalDamageMult 2 below 40% health

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
const wPct = (rank: number, sheet: StatSheet) => (rankValue(W_PCT, rank) + W_AP_PCT * sheet.total.ap) / 100;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) =>
  rankValue(R_BASE, rank) + rankValue(R_AP, rank) * sheet.total.ap + R_BONUS_AD * bonus(sheet, 'ad');

/** Living Artillery multiplier at a given health fraction: 1 → 1.5 from 100% to 40%, then 2. */
export function rMultiplier(healthPct: number) {
  if (healthPct < R_EXECUTE_THRESHOLD) return 2;
  return 1 + R_AMP_PER_MISSING * Math.min(1 - R_EXECUTE_THRESHOLD, Math.max(0, 1 - healthPct));
}

/** Living Artillery's multiplier: by health at each cast in a combo; averaged over a target's life in a rotation. */
const rMult = (ctx: AnalyticContext, w: AnalyticWindow) => {
  const times = w.castTimes?.R;
  if (times?.length) return times.reduce((a, t) => a + rMultiplier(ctx.targetHpAt(t)), 0) / times.length;
  const below = ctx.targetBelow(R_EXECUTE_THRESHOLD);
  return below * 2 + (1 - below) * rMultiplier(Math.max(R_EXECUTE_THRESHOLD, ctx.targetHp));
};

const effect: Effect = {
  id: ID,
  name: 'Kog’Maw',
  kind: 'kit',
  analytic: {
    onHit: true,
    damage: (ctx, w) => {
      const r = ctx.rank('W');
      return r > 0 ? [{ source: 'W · Bio-Arcane Barrage', magic: w.attacks * uptime(w.castsBySlot.W ?? 0, w, W_DURATION) * wPct(r, ctx.sheet) * ctx.target.maxHealth }] : {};
    },
    // Caustic Spittle: armor and magic resistance reduction for 4 s.
    shred: (ctx, _type, w) => (ctx.rank('Q') > 0 ? { pct: rankValue(Q_SHRED, ctx.rank('Q')) * uptime(w.castsBySlot.Q ?? 0, w, Q_CAST + Q_SHRED_DURATION) } : undefined),
  },
  modifiers(ctx) {
    const rank = ctx.rank('Q');
    if (rank <= 0) return [];
    return [{ stat: 'attackSpeed', op: 'add', value: rankValue(Q_AS, rank), kind: 'kit', source: 'Caustic Spittle' }];
  },
  hooks: {
    onAttack(sim, h) {
      if (!sim.hasBuff(W_BUFF)) return;
      h.addOnHit({
        source: 'W · Bio-Arcane Barrage',
        effectId: ID,
        type: 'magic',
        raw: wPct(sim.rank('W'), sim.sheet) * sim.target.maxHp,
        tags: ['onHit'],
        slot: 'W',
      });
    },
    resistReduction(sim) {
      if (!sim.target.hasDebuff(Q_SHRED_DEBUFF)) return undefined;
      return { pct: rankValue(Q_SHRED, sim.rank('Q')) };
    },
  },
};

export const kogMaw: ChampionKit = {
  key: 'KogMaw',
  effect,
  passive: {
    name: 'Icathian Surprise',
    icon: kitIcon('KogMaw', 'P'),
    describe() {
      return ['On death, explodes after 4 s for true damage (not part of any metric).'];
    },
  },
  defaultMaxOrder: ['W', 'Q', 'E'],
  defaultCombo: ['W', 'Q', 'AA', 'E', 'AA', 'AA', 'AA', 'R'],
  // Living Artillery's rising mana cost limits it in long fights; mana isn't modelled, so the
  // rotation leaves it out rather than casting it every 1–2 s.
  defaultPriority: ['W', 'Q', 'E', 'AA'],
  abilities: {
    /**
     * Caustic Spittle. Passive: 5–25% bonus attack speed. Active: 80–260 (+90% AP) magic damage
     * to the first enemy hit, reducing its armor and magic resistance by 16–32% for 4 s.
     */
    Q: {
      slot: 'Q',
      name: 'Caustic Spittle',
      icon: kitIcon('KogMaw', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }) },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Caustic Spittle', 'magic', qDamage(rank, sim.sheet)));
          sim.target.setDebuff(Q_SHRED_DEBUFF, Q_SHRED_DURATION);
        });
      },
      describe(rank, sheet) {
        return [
          `Passive: +${fmt(rankValue(Q_AS, rank))}% attack speed`,
          `Magic damage: ${fmt(qDamage(rank, sheet))}; −${fmt(rankValue(Q_SHRED, rank) * 100)}% armor and MR for 4 s`,
        ];
      },
    },
    /**
     * Bio-Arcane Barrage: for 8 s, attacks gain 130–210 range and deal 3–6% (+1.5% per 100 AP)
     * of the target's maximum health as bonus magic damage on-hit.
     */
    W: {
      slot: 'W',
      name: 'Bio-Arcane Barrage',
      icon: kitIcon('KogMaw', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim) {
        sim.setBuff(W_BUFF, [], W_DURATION);
      },
      describe(rank, sheet, target) {
        const pct = wPct(rank, sheet);
        return [`For 8 s, attacks deal ${fmt(pct * 100, 2)}% max health on-hit (${fmt(pct * target.maxHealth)} magic)`];
      },
    },
    /** Void Ooze: 70–230 (+65% AP) magic damage to enemies hit; leaves a slowing trail. */
    E: {
      slot: 'E',
      name: 'Void Ooze',
      icon: kitIcon('KogMaw', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Void Ooze', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 3);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}`];
      },
    },
    /**
     * Living Artillery: after 0.6 s, 100–180 (+75% bonus AD) (+35–45% AP) magic damage,
     * increased by 0–50% based on missing health; doubled below 40% health.
     */
    R: {
      slot: 'R',
      name: 'Living Artillery',
      icon: kitIcon('KogMaw', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx, w) => ({ magic: rDamage(rank, ctx.sheet) * rMult(ctx, w) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(R_CAST + R_DELAY, () => {
          if (!sim.target.targetable) return;
          const mult = rMultiplier(sim.target.hp / sim.target.maxHp);
          sim.deal(hit(ID, 'R', 'R · Living Artillery', 'magic', rDamage(rank, sim.sheet) * mult, ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        const d = rDamage(rank, sheet);
        return [
          `Magic damage: ${fmt(d)} – ${fmt(d * 1.5)} (by missing health); ${fmt(d * 2)} below 40% health`,
        ];
      },
    },
  },
};
