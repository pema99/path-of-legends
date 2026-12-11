/**
 * Viego — numbers from CommunityDragon game data (reference/kits/Viego.json, patch 16.24),
 * mechanics from the League Wiki (Template:Data_Viego/*).
 */
import { attacksPerSecond, bonus, type ChampionKit, type Effect, type SimApi, type StatSheet, totalCritDamage } from '../../engine/types';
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

const effect: Effect = {
  id: ID,
  name: 'Viego',
  kind: 'kit',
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
