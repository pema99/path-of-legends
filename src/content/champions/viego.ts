/**
 * Viego — numbers from CommunityDragon game data (reference/kits/Viego.json, patch 16.24),
 * mechanics from the League Wiki (Template:Data_Viego/*).
 */
import { critFactor, uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, type ChampionKit, type Effect, type SimApi, type StatSheet, totalCritDamage, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Viego';
const MARK = 'viego.mark';
const MARK_DURATION = 4;

// Blade of the Ruined King
const Q_BASE = [25, 40, 55, 70, 85];
const Q_AD = 0.7;
const Q_CRIT_MOD = 0.6; // ActiveCritMod: + 60% of crit damage × crit chance
const Q_CD = [5, 4.5, 4, 3.5, 3];
const Q_PCT = [0.02, 0.03, 0.04, 0.05, 0.06]; // of the target's current health, on-hit
const Q_MIN = [10, 15, 20, 25, 30];
const Q_HEALTH_CRIT_MOD = 0.7; // HealthCritMod
const Q_SECOND_AD = 0.2;
const Q_SECOND_AP = 0.15;
// Cast time: 140% of Viego's attack windup, 0.25 s at 32.6% bonus attack speed (wiki).
const Q_CAST_K = 0.25 * 0.658 * 1.326; // = cast time × attacks per second

// Spectral Maw
const W_BASE = [80, 135, 190, 245, 300];
const W_CD = 8;
const W_TRAVEL = 0.15; // dash + mist missile at 1300 units/s to a nearby target

// Harrowed Path
const E_AS = [30, 35, 40, 45, 50];
const E_CD = [14, 12, 10, 8, 6];
const E_DURATION = 8; // MistDuration
const E_BUFF = 'viego.mist';

// Heartbreaker
const R_PCT = [0.12, 0.16, 0.2]; // of missing health, + 5% per 100 bonus AD
const R_AD = 1.2;
const R_CRIT_MOD = 0.7; // CritMod
const R_CD = [120, 100, 80];
const R_CAST = 0.5;
const R_AFTER = 0.25; // cast time after striking a champion

/** Total crit damage multiplier (1.75 at base). */
const critDamage = (sheet: StatSheet) => totalCritDamage(sheet);

export const qCastTime = (sheet?: StatSheet) => Q_CAST_K / (sheet ? attacksPerSecond(sheet) : 0.658);

const qActive = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AD * sheet.total.ad;
const qSecond = (sheet: StatSheet) => Q_SECOND_AD * sheet.total.ad + Q_SECOND_AP * sheet.total.ap;
const rPct = (rank: number, sheet: StatSheet) => rankValue(R_PCT, rank) + 0.0005 * bonus(sheet, 'ad');

/** Blade of the Ruined King on-hit: 2–6% current health (crits for 70% of crit damage), at least 10–30. */
function qOnHit(sim: SimApi, rank: number) {
  const crit = sim.critMultiplier(1 + Q_HEALTH_CRIT_MOD * (critDamage(sim.sheet) - 1));
  return Math.max(rankValue(Q_MIN, rank), rankValue(Q_PCT, rank) * sim.target.hp * crit);
}

/** Expected crit multiplier when crits deal `mod` of the bonus crit damage. */
const critOf = (sheet: StatSheet, mod: number) => 1 + Math.min(1, sheet.total.critChance / 100) * mod * (critDamage(sheet) - 1);
const wChargeOf = (ctx: AnalyticContext) => Math.min(1, Math.max(0, ctx.opt<number>('wCharge')));
/** Marks consumed: Blade of the Ruined King and Spectral Maw mark; the next attack strikes again. */
function marks(ctx: AnalyticContext, w: AnalyticWindow) {
  if (!w.castTimes) return Math.min(w.autos, (w.castsBySlot.Q ?? 0) + (w.castsBySlot.W ?? 0));
  const ev: { t: number; mark: boolean }[] = (w.autoTimes ?? []).map((t) => ({ t, mark: false }));
  for (const t of w.castTimes.Q ?? []) ev.push({ t: t + qCastTime(ctx.sheet), mark: true });
  for (const t of w.castTimes.W ?? []) ev.push({ t: t + wChargeOf(ctx) + W_TRAVEL, mark: true });
  ev.sort((a, b) => a.t - b.t);
  let until = -1;
  let n = 0;
  for (const e of ev)
    if (e.mark) until = e.t + MARK_DURATION;
    else if (e.t <= until) {
      n++;
      until = -1;
    }
  return n;
}

const effect: Effect = {
  id: ID,
  name: 'Viego',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const r = ctx.rank('Q');
      if (r <= 0) return [];
      const s = ctx.sheet;
      const crit = critOf(s, Q_HEALTH_CRIT_MOD);
      // On attacks, and on the second strike and Heartbreaker (strikes too).
      const m = marks(ctx, w);
      const ts = w.autoTimes ? [...w.autoTimes, ...(w.castTimes?.R ?? []).map((t) => t + R_CAST)] : undefined;
      const per = (hp: number) => Math.max(rankValue(Q_MIN, r), rankValue(Q_PCT, r) * hp * ctx.target.maxHealth * crit);
      const onHit = ts
        ? ts.reduce((a, t) => a + per(ctx.targetHpAt(t)), 0) + (m * ts.reduce((a, t) => a + per(ctx.targetHpAt(t)), 0)) / Math.max(1, ts.length)
        : (w.autos + m + (w.castsBySlot.R ?? 0)) * per(ctx.targetHp);
      return [
        { source: 'Q · on-hit', physical: onHit, onHit: true },
        { source: 'Q · Second strike', physical: marks(ctx, w) * qSecond(s) * critFactor(s), basic: true },
      ];
    },
    // The second strike heals for 150% of its damage.
    restore: (ctx, w) => (ctx.rank('Q') > 0 ? [{ type: 'heal', source: 'Q · Second strike', amount: 1.5 * marks(ctx, w) * qSecond(ctx.sheet) * critFactor(ctx.sheet) * ctx.mult('physical') }] : []),
    stats: (ctx, w) => {
      const r = ctx.rank('E');
      const up = r > 0 && ctx.opt<boolean>('inMist') ? uptime(w.castsBySlot.E ?? 0, w, E_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * rankValue(E_AS, r), kind: 'buff', source: 'Harrowed Path' }] : [];
    },
  },
  options: [
    {
      id: 'inMist',
      label: 'Fights inside Harrowed Path’s Mist',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'The Mist (8 s) grants 30–50% bonus attack speed while Viego stands in it.',
    },
    {
      id: 'wCharge',
      label: 'Spectral Maw charge time (s)',
      type: 'number',
      default: 0.25,
      min: 0,
      max: 1,
      step: 0.25,
      affects: ['damage'],
      help: 'Longer charges stun longer (0.25 s + charge time) but delay the hit.',
    },
  ],
  notes: [
    'Possession (Sovereign’s Domination) needs a takedown, so it is outside this fight.',
    'The mark’s second strike lands together with the attack that consumes it.',
  ],
  hooks: {
    onDamage(sim, d) {
      if (d.effectId === ID && d.source === 'Q · Second strike') heal(sim, 'Viego', 'Q', 'Q · Second strike', 1.5 * d.final);
    },
    // Basic attacks and on-hit strikes (Heartbreaker, the second strike) apply the on-hit and
    // consume the mark.
    onAttack(sim, h) {
      const rank = sim.rank('Q');
      if (rank <= 0) return;
      h.addOnHit({
        source: 'Q · on-hit',
        effectId: ID,
        type: 'physical',
        raw: qOnHit(sim, rank),
        tags: ['onHit'],
        slot: 'Q',
      });
      if (sim.target.getStacks(MARK) <= 0) return;
      sim.target.clearStacks(MARK);
      // The second strike applies on-hit effects and can crit; not a separate attack.
      sim.schedule(0, () =>
        sim.strike(hit(ID, 'Q', 'Q · Second strike', 'physical', qSecond(sim.sheet) * sim.critMultiplier(), ['basic']), {
          isAttack: false,
        }),
      );
    },
  },
};

/** Damaging abilities (Q active, W) mark the target. */
const mark = (sim: SimApi) => sim.target.setStacks(MARK, 1, MARK_DURATION);

export const viego: ChampionKit = {
  key: 'Viego',
  effect,
  passive: {
    name: 'Sovereign’s Domination',
    icon: kitIcon('Viego', 'P'),
    describe() {
      return ['Possesses slain enemies (needs a takedown): not part of a single-target fight.'];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'W', 'AA', 'Q', 'AA', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'W', 'AA'],
  abilities: {
    /**
     * Passive: attacks deal 2–6% of the target's current health (min 10–30) bonus physical
     * damage on-hit. Damaging abilities mark enemies for 4 s; the next attack consumes the
     * mark to strike again for 20% AD (+15% AP) physical damage (applies on-hit, can crit).
     * Active: thrust for 25–85 (+70% AD) physical damage, + 60% of crit damage × crit chance.
     */
    Q: {
      slot: 'Q',
      name: 'Blade of the Ruined King',
      icon: kitIcon('Viego', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: (_rank, sheet) => qCastTime(sheet),
      analytic: {
        damage: (rank, ctx) => ({ physical: qActive(rank, ctx.sheet) * critOf(ctx.sheet, Q_CRIT_MOD) }),
        aoe: true,
        lockout: (_rank, ctx) => qCastTime(ctx.sheet),
      },
      cast(sim, rank) {
        sim.schedule(qCastTime(sim.sheet), () => {
          if (!sim.target.targetable) return;
          const crit = sim.critMultiplier(1 + Q_CRIT_MOD * (critDamage(sim.sheet) - 1));
          sim.deal(hit(ID, 'Q', 'Q · Blade of the Ruined King', 'physical', qActive(rank, sim.sheet) * crit, ['ability', 'aoe']));
          mark(sim);
        });
      },
      describe(rank, sheet, target) {
        return [
          `On-hit: ${fmt(rankValue(Q_PCT, rank) * 100)}% current health (min ${rankValue(Q_MIN, rank)}; ${fmt(rankValue(Q_PCT, rank) * target.maxHealth * target.startHealthPct)} at the target's starting health)`,
          `Marked target: second strike ${fmt(qSecond(sheet))} physical`,
          `Thrust: ${fmt(qActive(rank, sheet))} physical (before crit chance)`,
        ];
      },
    },
    /**
     * Spectral Maw: charge up to 1 s (stun 0.25–1.25 s), then dash and hurl a mist blast for
     * 80–300 (+100% AP) magic damage at the first enemy hit. Resets the attack timer.
     * Cooldown 8 s, starting when the charge ends.
     */
    W: {
      slot: 'W',
      name: 'Spectral Maw',
      icon: kitIcon('Viego', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: (_rank, _sheet, sim) => (sim ? sim.opt<number>(ID, 'wCharge') : 0.25),
      analytic: {
        damage: (rank, ctx) => ({ magic: rankValue(W_BASE, rank) + ctx.sheet.total.ap }),
        cc: 1,
        immobilize: 1,
        dash: 1,
        resets: 1,
        lockout: (_rank, ctx) => wChargeOf(ctx),
        cycleExtra: (_rank, ctx) => wChargeOf(ctx),
      },
      cast(sim, rank) {
        const charge = Math.min(1, Math.max(0, sim.opt<number>(ID, 'wCharge')));
        sim.setCooldownRemaining('W', sim.cooldownRemaining('W') + charge);
        sim.schedule(charge, () => {
          sim.dash();
          sim.resetAttack();
          sim.schedule(W_TRAVEL, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'W', 'W · Spectral Maw', 'magic', rankValue(W_BASE, rank) + sim.sheet.total.ap));
            sim.applyCC('stun', 0.25 + charge);
            mark(sim);
          });
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rankValue(W_BASE, rank) + sheet.total.ap)}; stun 0.25–1.25 s by charge`];
      },
    },
    /**
     * Harrowed Path: a Mist trail lasting 8 s; inside it Viego gains 30–50% bonus attack speed
     * (and camouflage / movement speed when not attacking).
     */
    E: {
      slot: 'E',
      name: 'Harrowed Path',
      icon: kitIcon('Viego', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: (sim) => sim.opt<boolean>(ID, 'inMist'),
      cast(sim, rank) {
        if (!sim.opt<boolean>(ID, 'inMist')) return;
        sim.setBuff(E_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(E_AS, rank), kind: 'buff', source: 'Harrowed Path' }], E_DURATION);
      },
      describe(rank) {
        return [`In the Mist: +${rankValue(E_AS, rank)}% bonus attack speed for up to 8 s`];
      },
    },
    /**
     * Heartbreaker: after 0.5 s Viego blinks and strikes the most wounded champion for 120% AD
     * physical damage (+ 70% of crit damage × crit chance) plus 12–20% (+5% per 100 bonus AD)
     * of its missing health, applying on-hit effects.
     */
    R: {
      slot: 'R',
      name: 'Heartbreaker',
      icon: kitIcon('Viego', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST + R_AFTER,
      analytic: {
        damage: (rank, ctx, w) => {
          const rs = w.castTimes?.R;
          const missing = rs?.length ? rs.reduce((a, t) => a + (1 - ctx.targetHpAt(t + R_CAST - 0.01)), 0) / rs.length : 1 - ctx.targetHp;
          return { physical: R_AD * ctx.sheet.total.ad * critOf(ctx.sheet, R_CRIT_MOD) + rPct(rank, ctx.sheet) * missing * ctx.target.maxHealth };
        },
        attacks: 1,
        dash: 1,
        cc: 1,
      },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          sim.dash();
          if (!sim.target.targetable) return;
          const missing = Math.max(0, sim.target.maxHp - sim.target.hp);
          const crit = sim.critMultiplier(1 + R_CRIT_MOD * (critDamage(sim.sheet) - 1));
          const raw = R_AD * sim.sheet.total.ad * crit + rPct(rank, sim.sheet) * missing;
          sim.strike(hit(ID, 'R', 'R · Heartbreaker', 'physical', raw), { isAttack: false });
          sim.applyCC('slow', 0.25);
        });
      },
      describe(rank, sheet, target) {
        const missing = target.maxHealth * (1 - target.startHealthPct);
        return [
          `Physical damage: ${fmt(R_AD * sheet.total.ad)} + ${fmt(rPct(rank, sheet) * 100, 1)}% missing health` +
            ` (${fmt(R_AD * sheet.total.ad + rPct(rank, sheet) * missing)} at the target's starting health), applies on-hit`,
        ];
      },
    },
  },
};
