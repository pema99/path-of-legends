/**
 * Sett — numbers from CommunityDragon game data (reference/kits/Sett.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Sett/*).
 */
import { critFactor } from '../../engine/analytic';
import { champions } from '../../data';
import { statAtLevel } from '../../engine/stats';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type TargetProfile, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon, shield } from './shared';

const ID = 'kit:Sett';

const RIGHT_PER_LEVEL = 5; // RightPunchBonus: 5 × level (5 at 1, 90 at 18)
const RIGHT_BONUS_AD = 0.55;
const RIGHT_TIMEOUT = 2;

const Q_BASE = [10, 20, 30, 40, 50];
const Q_PCT = 0.01; // EnemyMaxHealthDamage
const Q_PCT_PER_AD = [0.0001, 0.00015, 0.0002, 0.00025, 0.0003]; // MaxHealthTADRatio: 1–3% per 100 AD
const Q_CD = [9, 8, 7, 6, 5];
const Q_ATTACKS = 2;
const Q_DURATION = 4; // game data Duration 4 (the wiki says 5 s)

const W_BASE = [80, 100, 120, 140, 160];
const W_CD = [18, 16.5, 15, 13.5, 12];
const W_CAST = 0.75;
const W_CONVERSION = 0.25; // DamageConversion: 25% + 0.25% per bonus AD of expended Grit
const W_CONVERSION_PER_BONUS_AD = 0.0025;
const W_MAX_GRIT = 0.5; // StoredHealth × max health

const E_BASE = [50, 70, 90, 110, 130];
const E_AD = 0.6;
const E_CD = [16, 14.5, 13, 11.5, 10];
const E_CAST = 0.25;
const E_LOCK = 0.25; // can't move or attack for 0.25 s after the cast time

const R_BASE = [200, 300, 400];
const R_BONUS_AD = 1.2;
const R_BONUS_HP = [0.4, 0.5, 0.6];
const R_CD = [120, 100, 80];
const R_SLAM = 1.25; // wiki: the slam lands ~1.23 s after the cast at max range
const R_LOCK = 1.5;

/** Right Punch bonus physical damage. */
export const rightPunchBonus = (sheet: StatSheet) => RIGHT_PER_LEVEL * Math.min(sheet.level, 18) + RIGHT_BONUS_AD * bonus(sheet, 'ad');

/** Knuckle Down bonus damage per empowered attack (on top of the attack itself). */
export const knuckleDownBonus = (rank: number, sheet: StatSheet, targetMaxHp: number) =>
  rankValue(Q_BASE, rank) + (Q_PCT + rankValue(Q_PCT_PER_AD, rank) * sheet.total.ad) * targetMaxHp;

const gritSpent = (sheet: StatSheet, fraction: number) => W_MAX_GRIT * sheet.total.health * fraction;
export const haymakerDamage = (rank: number, sheet: StatSheet, grit: number) =>
  rankValue(W_BASE, rank) + (W_CONVERSION + W_CONVERSION_PER_BONUS_AD * bonus(sheet, 'ad')) * grit;

/** The enemy's bonus health: max health minus its base health at its level. */
function targetBonusHealth(p: TargetProfile) {
  const c = champions[p.champion];
  return c ? Math.max(0, p.maxHealth - statAtLevel(c.stats.hp, p.level)) : 0;
}
export const showStopperDamage = (rank: number, sheet: StatSheet, target: TargetProfile) =>
  rankValue(R_BASE, rank) + R_BONUS_AD * bonus(sheet, 'ad') + rankValue(R_BONUS_HP, rank) * targetBonusHealth(target);

/**
 * Heart of the Half-Beast: health regeneration per second per 1% missing health, 0.03 / 0.10 /
 * 0.20 / 0.40 from levels 1 / 6 / 11 / 16 (game data; the wiki's "0.075–1 every 0.5 s per 5%").
 */
export const regenPerMissingPct = (level: number) => (level >= 16 ? 0.4 : level >= 11 ? 0.2 : level >= 6 ? 0.1 : 0.03);
const REGEN_TICK = 0.5;

/** Pit Grit punch alternation and Knuckle Down empowered attacks. */
const st = simState(() => ({ nextRight: false, leftAt: -Infinity, qAttacks: 0, qUntil: -1 }));

const gritFraction = (sim: SimApi) => Math.max(0, Math.min(100, sim.opt<number>(ID, 'grit'))) / 100;

const gritOf = (ctx: AnalyticContext) => gritSpent(ctx.sheet, Math.max(0, Math.min(100, ctx.opt<number>('grit'))) / 100);
/**
 * Right Punches and Knuckle Down attacks: punches alternate (a Right Punch within 2 s of a left),
 * Knuckle Down empowers the next two attacks (left then right). Followed along a combo; half the
 * attacks in a rotation.
 */
function punches(w: AnalyticWindow) {
  if (!w.castTimes) {
    const q = Math.min(w.autos, Q_ATTACKS * (w.castsBySlot.Q ?? 0));
    return { right: w.autos / 2, q };
  }
  const ev: { t: number; q: boolean }[] = (w.castTimes.Q ?? []).map((t) => ({ t, q: true }));
  for (const t of w.autoTimes ?? []) ev.push({ t, q: false });
  ev.sort((a, b) => a.t - b.t);
  let next = false;
  let leftAt = -Infinity;
  let qLeft = 0;
  let qUntil = -1;
  let right = 0;
  let q = 0;
  for (const e of ev) {
    if (e.q) {
      qLeft = Q_ATTACKS;
      qUntil = e.t + Q_DURATION;
      next = false;
      continue;
    }
    const inQ = qLeft > 0 && e.t <= qUntil;
    if (!inQ) qLeft = 0;
    if (next && (inQ || e.t - leftAt <= RIGHT_TIMEOUT)) {
      next = false;
      right++;
    } else {
      next = true;
      leftAt = e.t;
    }
    if (inQ) {
      qLeft--;
      q++;
    }
  }
  return { right, q };
}

const effect: Effect = {
  id: ID,
  name: 'Sett',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · Right Punch', physical: punches(w).right * rightPunchBonus(ctx.sheet) * critFactor(ctx.sheet), basic: true }],
    restore: (ctx, w) => {
      const missing = 100 - ctx.setting<number>('selfHealthPct');
      if (!(missing > 0)) return [];
      const seconds = w.fresh ? Math.floor(w.duration / REGEN_TICK) * REGEN_TICK : w.duration;
      return [{ type: 'heal', source: 'P · Heart of the Half-Beast', amount: regenPerMissingPct(ctx.level) * missing * seconds, power: false }];
    },
  },
  assumptions: ['selfHealthPct'],
  options: [
    {
      id: 'grit',
      label: 'Grit stored when casting Haymaker (% of max)',
      type: 'number',
      default: 50,
      min: 0,
      max: 100,
      step: 5,
      affects: ['damage', 'ehp'],
      help: 'Grit stores damage taken, up to 50% of max health. 50% here = 25% of max health.',
    },
    {
      id: 'wCenter',
      label: 'Haymaker hits the target with its center (true damage)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'wShield',
      label: 'Haymaker shield (expended Grit) in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
    {
      id: 'eStun',
      label: 'Facebreaker has enemies on both sides (stun)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Only changes crowd control (stun instead of slow), e.g. for Aftershock.',
    },
  ],
  notes: [
    "Right Punch's shorter windup is not modelled (it doesn't change the attack rate).",
    'Grit stored is a fixed fraction of max Grit (option), not tracked from damage taken.',
    'Heart of the Half-Beast regenerates at the health setting’s missing health (regeneration: not scaled by heal and shield power).',
  ],
  hooks: {
    init(sim) {
      const missing = 100 - sim.setting<number>('selfHealthPct');
      if (!(missing > 0)) return;
      const tick = () => {
        heal(sim, 'Sett', 'P', 'P · Heart of the Half-Beast', regenPerMissingPct(sim.level) * missing * REGEN_TICK, { power: false });
        sim.schedule(REGEN_TICK, tick, 'periodic');
      };
      sim.schedule(REGEN_TICK, tick, 'periodic');
    },
    onAttack(sim, h) {
      if (!h.basic) return;
      const s = sim.state(st);
      const q = s.qAttacks > 0 && sim.t <= s.qUntil + 1e-9;
      if (!q) s.qAttacks = 0;
      // Knuckle Down guarantees Left then Right and ignores the Right Punch timeout.
      const right = s.nextRight && (q || sim.t - s.leftAt <= RIGHT_TIMEOUT + 1e-9);
      if (right) {
        s.nextRight = false;
        h.basic.flat += rightPunchBonus(sim.sheet);
        h.basic.source = 'Passive · Right Punch';
      } else {
        s.nextRight = true;
        s.leftAt = sim.t;
      }
      if (q) {
        s.qAttacks--;
        if (s.qAttacks === 0) sim.restartCooldown('Q'); // cooldown starts after the 2nd attack (wiki: post-effect)
        h.basic.flat += knuckleDownBonus(sim.rank('Q'), sim.sheet, sim.target.maxHp);
        h.basic.source = 'Q · Knuckle Down';
      }
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('wShield') || ctx.rank('W') <= 0) return undefined;
    const shield = gritSpent(ctx.sheet, Math.max(0, Math.min(100, ctx.opt<number>('grit'))) / 100);
    if (shield <= 0) return undefined;
    return { shield, describe: () => [`Haymaker: ${fmt(shield)} shield (expended Grit)`] };
  },
};

export const sett: ChampionKit = {
  key: 'Sett',
  effect,
  passive: {
    name: 'Pit Grit',
    icon: kitIcon('Sett', 'P'),
    describe(sheet) {
      return [
        `Every second attack is a Right Punch: +${fmt(rightPunchBonus(sheet))} physical (${fmt(RIGHT_PER_LEVEL * Math.min(sheet.level, 18))} + 55% bonus AD)`,
        `Regenerates ${fmt(regenPerMissingPct(sheet.level), 2)} health per second per 1% missing health`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['Q', 'AA', 'E', 'AA', 'R', 'W', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Sett's next two basic attacks within 5 s deal 10–50 (+1% (+1–3% per 100 AD) of the
    // target's max health) bonus physical damage. Resets Sett's basic attack timer; the attacks
    // are a Left Punch then a Right Punch."
    Q: {
      slot: 'Q',
      name: 'Knuckle Down',
      icon: kitIcon('Sett', 'Q'),
      maxRank: 5,
      // Only empowers the next attacks: no damage of its own.
      targetsEnemy: false,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx, w) => {
          const q = w.castsBySlot.Q ?? 0;
          const per = q > 0 ? punches(w).q / q : Q_ATTACKS;
          return [{ source: 'Q · Knuckle Down', physical: per * knuckleDownBonus(rank, ctx.sheet, ctx.target.maxHealth) * critFactor(ctx.sheet), basic: true }];
        },
        resets: 1,
        // Its cooldown starts after the second attack.
        cycleExtra: (_rank, ctx) => 0.25 / attacksPerSecond(ctx.sheet),
      },
      cast(sim) {
        const s = sim.state(st);
        s.qAttacks = Q_ATTACKS;
        s.qUntil = sim.t + Q_DURATION;
        s.nextRight = false;
        sim.resetAttack();
      },
      describe(rank, sheet, target) {
        return [
          `Next 2 attacks: +${fmt(knuckleDownBonus(rank, sheet, target.maxHealth))} physical each ` +
            `(${fmt(rankValue(Q_BASE, rank))} + ${fmt((Q_PCT + rankValue(Q_PCT_PER_AD, rank) * sheet.total.ad) * 100, 2)}% max health); resets the attack timer`,
        ];
      },
    },
    // "Passive: stores 100% of damage taken as Grit, up to 50% max health. Active: expends all
    // Grit for a shield and punches, dealing 80–160 (+25% (+25% per 100 bonus AD) of expended
    // Grit) physical damage; true damage to enemies in the center."
    W: {
      slot: 'W',
      name: 'Haymaker',
      icon: kitIcon('Sett', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => {
          const raw = haymakerDamage(rank, ctx.sheet, gritOf(ctx));
          return ctx.opt<boolean>('wCenter') ? { true: raw } : { physical: raw };
        },
        aoe: true,
        restore: (_rank, ctx) => (gritOf(ctx) > 0 ? [{ type: 'shield', amount: gritOf(ctx), inEhp: ctx.opt<boolean>('wShield') }] : []),
      },
      cast(sim, rank) {
        const grit = gritSpent(sim.sheet, gritFraction(sim));
        if (grit > 0) shield(sim, 'Sett', 'W', 'W · Haymaker', grit, { inEhp: sim.opt<boolean>(ID, 'wShield') });
        const type = sim.opt<boolean>(ID, 'wCenter') ? 'true' : 'physical';
        sim.schedule(W_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Haymaker', type, haymakerDamage(rank, sim.sheet, grit), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [
          `Damage: ${fmt(rankValue(W_BASE, rank))} + ${fmt((W_CONVERSION + W_CONVERSION_PER_BONUS_AD * bonus(sheet, 'ad')) * 100)}% of expended Grit (max Grit ${fmt(W_MAX_GRIT * sheet.total.health)})`,
          'True damage in the center, physical on the sides; shield equal to the Grit',
        ];
      },
    },
    // "Sett pulls in enemies on both sides, dealing 50–130 (+60% AD) physical damage and stunning
    // them for 1 s if there were enemies on each side (else a 70% slow for 0.5 s)."
    E: {
      slot: 'E',
      name: 'Facebreaker',
      icon: kitIcon('Sett', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST + E_LOCK,
      analytic: {
        damage: (rank, ctx) => ({ physical: rankValue(E_BASE, rank) + E_AD * ctx.sheet.total.ad }),
        aoe: true,
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Facebreaker', 'physical', rankValue(E_BASE, rank) + E_AD * sim.sheet.total.ad, ['ability', 'aoe']));
          if (sim.opt<boolean>(ID, 'eStun')) sim.applyCC('stun', 1);
          else sim.applyCC('slow', 0.5);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(rankValue(E_BASE, rank) + E_AD * sheet.total.ad)}; 1 s stun with enemies on both sides`];
      },
    },
    // "Sett grabs an enemy champion, carries it forward and slams it, dealing 200/300/400
    // (+120% bonus AD) (+40/50/60% of the primary target's bonus health) physical damage."
    R: {
      slot: 'R',
      name: 'The Show Stopper',
      icon: kitIcon('Sett', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_LOCK,
      analytic: {
        damage: (rank, ctx) => ({ physical: showStopperDamage(rank, ctx.sheet, ctx.target) }),
        aoe: true,
        cc: 2,
        immobilize: 1,
        dash: 1,
      },
      cast(sim, rank) {
        sim.dash();
        sim.applyCC('suppress', R_SLAM);
        sim.schedule(R_SLAM, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · The Show Stopper', 'physical', showStopperDamage(rank, sim.sheet, sim.target.profile), ['ability', 'aoe']));
          sim.applyCC('slow', 1);
        });
      },
      describe(rank, sheet, target) {
        return [
          `Physical damage: ${fmt(showStopperDamage(rank, sheet, target))} = ${fmt(rankValue(R_BASE, rank))} + 120% bonus AD + ` +
            `${fmt(rankValue(R_BONUS_HP, rank) * 100)}% of the target's bonus health (${fmt(targetBonusHealth(target))})`,
        ];
      },
    },
  },
};
