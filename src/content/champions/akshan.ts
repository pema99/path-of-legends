/**
 * Akshan — numbers from CommunityDragon game data (reference/kits/Akshan.json, 16.24),
 * mechanics from the League Wiki (Akshan page, Template:Data_Akshan/*).
 */
import { addStrikes, autoHits, procs } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, totalCritDamage, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevelGrowth, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Akshan';

// Dirty Fighting
const DF = 'akshan.df';
const DF_MAX = 3;
const DF_DURATION = 4.5; // game data DebuffDuration; the wiki says 5 s
const DF_LEVELS = [1, 6, 11, 16];
const DF_DAMAGE = [15, 40, 80, 150];
const DF_AP = 0.6;
const DF_SHIELD_BONUS_AD = 0.35;
const DF_SHIELD_DURATION = 2;
// PassiveCooldown: 16/12/8/4 s (levels 1/6/11/16), no haste, starting when the shield expires.
const DF_SHIELD_CD = [16, 12, 8, 4];
// Game data SecondAutoADRatio. Going Rogue's PassiveSecondAutoRatio (46–70%) is unused (wiki: 50%).
const SECOND_SHOT_AD = 0.5;
const SECOND_SHOT_DELAY = 0.35; // −0.075 s per 100% bonus attack speed

// Avengerang
const Q_BASE = [45, 75, 105, 135, 165];
const Q_BONUS_AD = 0.7;
const Q_CD = [9, 8, 7, 6, 5];
const Q_CAST = 0.25;
const Q_OUT = 0.3;
const Q_BACK = 1.0;

// Going Rogue
const W_CD = [18, 14, 10, 6, 2];

// Heroic Swing
const E_BASE = [12, 21, 30, 39, 48];
const E_AD = 0.25; // total AD
const E_AS = 0.3; // × (1 + 30% of bonus attack speed)
const E_CRIT_MOD = 0.5;
const E_ON_HIT = 0.3;
const E_CD = [18, 16.5, 15, 13.5, 12];
const E_HOOK = 0.35; // 0.1 s cast + the hook reaching terrain
const E_SHOT_INTERVAL = 0.231;
const E_JUMP = 0.25;

// Comeuppance
const R_BASE = [25, 35, 45];
const R_AD = 0.15; // total AD
const R_BULLETS = [5, 6, 7];
const R_CRIT_MOD = 0.3;
const R_ON_HIT = 0.3;
const R_CD = [100, 85, 70]; // post-effect
const R_CHANNEL = 2.5;
const R_PER_BULLET = 0.15; // CastTimePerBullet

const atLevel = (levels: number[], values: number[], level: number) => {
  let i = 0;
  while (i + 1 < levels.length && level >= levels[i + 1]) i++;
  return values[i];
};

/** Dirty Fighting third-hit damage: 15/40/80/150 (levels 1/6/11/16) + 60% AP magic. */
export const dfDamage = (sheet: StatSheet) => atLevel(DF_LEVELS, DF_DAMAGE, sheet.level) + DF_AP * sheet.total.ap;
const dfShield = (sheet: StatSheet) => byLevelGrowth(40, 280, sheet.level) + DF_SHIELD_BONUS_AD * bonus(sheet, 'ad');

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_BONUS_AD * bonus(sheet, 'ad');
/** One Heroic Swing shot before crits. */
export const eShot = (rank: number, sheet: StatSheet) =>
  (rankValue(E_BASE, rank) + E_AD * sheet.total.ad) * (1 + (E_AS * Math.max(0, sheet.total.attackSpeed)) / 100);
/** One Comeuppance bullet before missing health: crit chance raises it by up to 30% of crit damage. */
export const rBullet = (rank: number, sheet: StatSheet) =>
  (rankValue(R_BASE, rank) + R_AD * sheet.total.ad) *
  (1 + R_CRIT_MOD * Math.min(1, sheet.total.critChance / 100) * (totalCritDamage(sheet) - 1));
/**
 * Bullet damage +0–200% by missing health: the wiki's formula (2% per 1% missing). Its
 * "damage at 67% missing health" line implies 3% per 1% (cap at 66.7%); game data only gives the ×3 cap.
 */
export const rMissingMultiplier = (missingFraction: number) => 1 + Math.min(2, 2 * Math.max(0, missingFraction));

/** Re-entrancy guards for strikes; when the swing ends. */
const st = simState(() => ({ inAbility: false, inSecondShot: false, swingEnd: -1, shieldReadyAt: -Infinity }));

/** One Dirty Fighting hit: the third consumes the stacks for bonus magic damage. */
function dirtyFighting(sim: SimApi) {
  if (!sim.target.targetable) return;
  if (sim.target.addStacks(DF, 1, DF_MAX, DF_DURATION) < DF_MAX) return;
  sim.target.clearStacks(DF);
  sim.deal(hit(ID, 'P', 'P · Dirty Fighting', 'magic', dfDamage(sim.sheet), ['proc']));
  // "...and grants him a shield if the target was a champion", at most once per cooldown
  // (counted from when the 2 s shield expires).
  const s = sim.state(st);
  if (sim.t + 1e-9 < s.shieldReadyAt) return;
  s.shieldReadyAt = sim.t + DF_SHIELD_DURATION + atLevel(DF_LEVELS, DF_SHIELD_CD, sim.level);
  shield(sim, 'Akshan', 'P', 'P · Dirty Fighting', dfShield(sim.sheet), { inEhp: sim.opt<boolean>(ID, 'dfShield') });
}

/** A shot that applies on-hit effects at 30% (Heroic Swing, Comeuppance). */
function abilityShot(sim: SimApi, slot: 'E' | 'R', source: string, raw: number, onHitScale: number) {
  if (!sim.target.targetable) return;
  const s = sim.state(st);
  s.inAbility = true;
  sim.strike(hit(ID, slot, source, 'physical', raw), { isAttack: false, onHitScale });
  s.inAbility = false;
  dirtyFighting(sim);
}

function swingShot(sim: SimApi, rank: number, source: string) {
  const crit = sim.critMultiplier(1 + E_CRIT_MOD * (totalCritDamage(sim.sheet) - 1));
  abilityShot(sim, 'E', source, eShot(rank, sim.sheet) * crit, E_ON_HIT);
}

const secondShotDelay = (sheet: StatSheet) => Math.max(0.1, SECOND_SHOT_DELAY - (0.075 * Math.max(0, sheet.total.attackSpeed)) / 100);

/** Dirty Fighting: every 3rd hit (attacks and their second shots, ability hits). */
const dfProcs = (w: AnalyticWindow) => {
  const hits = 2 * w.autos + w.abilityHits;
  return w.fresh ? Math.floor(hits / 3) : hits / 3;
};
/**
 * Dirty Fighting shields: in a combo, along its hits (attacks and second shots, ability shots,
 * Avengerang's) with the cooldown from each; else spread procs.
 */
function dfShields(ctx: AnalyticContext, w: AnalyticWindow) {
  const icd = DF_SHIELD_DURATION + atLevel(DF_LEVELS, DF_SHIELD_CD, ctx.level);
  if (!w.castTimes || !w.attackTimes) return procs(dfProcs(w), w, icd);
  const back = ctx.opt<boolean>('qReturn');
  const hits = [
    ...(w.attackHits ?? w.attackTimes),
    ...(w.castTimes.Q ?? []).flatMap((t) => (back ? [t + Q_CAST + Q_OUT, t + Q_CAST + Q_OUT + Q_BACK] : [t + Q_CAST + Q_OUT])),
  ].sort((a, b) => a - b);
  let readyAt = -Infinity;
  let n = 0;
  for (let i = DF_MAX - 1; i < hits.length; i += DF_MAX)
    if (hits[i] >= readyAt) {
      n++;
      readyAt = hits[i] + icd;
    }
  return n;
}
const eShots = (ctx: AnalyticContext) => Math.max(0, Math.round(ctx.opt<number>('eShots'))) + 1;
/** Expected multiplier of a shot that crits for a share `mod` of the bonus crit damage. */
const shotCrit = (sheet: StatSheet, mod: number) => 1 + mod * Math.min(1, sheet.total.critChance / 100) * (totalCritDamage(sheet) - 1);

const effect: Effect = {
  id: ID,
  name: 'Akshan',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [
      { source: 'P · Second shot', physical: w.autos * SECOND_SHOT_AD * ctx.sheet.total.ad * shotCrit(ctx.sheet, 1), basic: true, onHit: true },
      { source: 'P · Dirty Fighting', magic: dfProcs(w) * dfDamage(ctx.sheet) },
    ],
    restore: (ctx, w) => [
      { type: 'shield', source: 'P · Dirty Fighting', amount: dfShields(ctx, w) * dfShield(ctx.sheet), inEhp: ctx.opt<boolean>('dfShield') },
    ],
    // The second shot applies on-hit effects again (in a combo, on the attack timeline).
    adjust: (ctx, w) => {
      w.attacks += w.autos;
      const d = secondShotDelay(ctx.sheet);
      addStrikes(w, autoHits(w).map((h) => [h + d, 1, h + d]));
    },
  },
  options: [
    {
      id: 'qReturn',
      label: 'Avengerang hits on the way back too',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'eShots',
      label: 'Heroic Swing shots during the swing',
      type: 'number',
      default: 4,
      min: 0,
      max: 12,
      step: 1,
      affects: ['damage'],
      help: 'One shot every 0.23 s while swinging (4 ≈ a 1 s swing), plus the final shot on the jump.',
    },
    {
      id: 'dfShield',
      label: 'Dirty Fighting shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: ['Comeuppance always channels fully (all bullets stored) before firing.'],
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(st);
      if (s.inAbility) return;
      if (s.inSecondShot) {
        dirtyFighting(sim);
        return;
      }
      if (!h.basic) return;
      dirtyFighting(sim);
      // The second shot: 50% AD, crits independently, applies on-hits and counts as an attack.
      sim.schedule(secondShotDelay(sim.sheet), () => {
        if (!sim.target.targetable) return;
        s.inSecondShot = true;
        const raw = SECOND_SHOT_AD * sim.sheet.total.ad * sim.critMultiplier();
        sim.strike(hit(ID, 'P', 'P · Second shot', 'physical', raw, ['basic']));
        s.inSecondShot = false;
      });
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('dfShield')) return undefined;
    const shield = dfShield(ctx.sheet);
    return { shield, describe: () => [`Dirty Fighting shield: ${fmt(shield)}`] };
  },
};

export const akshan: ChampionKit = {
  key: 'Akshan',
  effect,
  passive: {
    name: 'Dirty Fighting',
    icon: kitIcon('Akshan', 'P'),
    describe(sheet) {
      return [
        `Every 3rd hit: +${fmt(dfDamage(sheet))} magic damage and a ${fmt(dfShield(sheet))} shield (cooldown ${atLevel(DF_LEVELS, DF_SHIELD_CD, sheet.level)} s)`,
        `Attacks fire a second shot for 50% AD (${fmt(SECOND_SHOT_AD * sheet.total.ad)}) after ${fmt(secondShotDelay(sheet), 2)} s`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['Q', 'AA', 'E', 'E', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'AA'],
  abilities: {
    /** "Akshan throws a boomerang dealing 45–165 (+70% bonus AD) physical damage on the way out and back." */
    Q: {
      slot: 'Q',
      name: 'Avengerang',
      icon: kitIcon('Akshan', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) * (ctx.opt<boolean>('qReturn') ? 2 : 1) }),
        hits: (_rank, ctx) => (ctx.opt<boolean>('qReturn') ? 2 : 1),
        aoe: true,
      },
      cast(sim, rank) {
        const pass = (source: string) => () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', source, 'physical', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          dirtyFighting(sim);
        };
        sim.schedule(Q_CAST + Q_OUT, pass('Q · Avengerang'));
        if (sim.opt<boolean>(ID, 'qReturn')) sim.schedule(Q_CAST + Q_BACK, pass('Q · Avengerang (return)'));
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet);
        return [`Physical damage: ${fmt(d)} out + ${fmt(d)} back`];
      },
    },
    /** "Akshan enters camouflage and gains move speed towards Scoundrels." No damage. */
    W: {
      slot: 'W',
      name: 'Going Rogue',
      icon: kitIcon('Akshan', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0.5,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Camouflage and move speed (no damage).'];
      },
    },
    /**
     * "Akshan hooks terrain and swings, firing at the nearest enemy every 0.23 s for 12–48
     * (+25% AD) physical damage, increased by 30% of bonus attack speed. Shots crit for 50%
     * crit damage and apply on-hit at 30%. Recast: jump off and fire one more shot."
     */
    E: {
      slot: 'E',
      name: 'Heroic Swing',
      icon: kitIcon('Akshan', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_HOOK,
      analytic: {
        damage: (rank, ctx) => ({ physical: eShots(ctx) * eShot(rank, ctx.sheet) * shotCrit(ctx.sheet, E_CRIT_MOD) }),
        hits: (_rank, ctx) => eShots(ctx),
        attacks: (_rank, ctx) => eShots(ctx),
        onHitScale: E_ON_HIT,
        attackSpacing: E_SHOT_INTERVAL,
        // From the recast, pressed as the hook lands (a combo's presses).
        attackDelay: E_SHOT_INTERVAL,
        dash: 2,
        lockout: (_rank, ctx) => E_HOOK + (eShots(ctx) - 1) * E_SHOT_INTERVAL + E_JUMP,
        // The swing blocks attacks; the recast waits for it to end, then jumps.
        comboPresses: (_rank, ctx) => {
          const swing = E_HOOK + (eShots(ctx) - 1) * E_SHOT_INTERVAL;
          return [{ lockout: E_HOOK, block: swing }, { lockout: swing - E_HOOK + E_JUMP }];
        },
      },
      cast(sim, rank) {
        const shots = Math.max(0, Math.round(sim.opt<number>(ID, 'eShots')));
        const swing = E_HOOK + shots * E_SHOT_INTERVAL;
        sim.state(st).swingEnd = sim.t + swing;
        sim.blockAttacks(swing);
        sim.schedule(E_HOOK, () => sim.dash());
        for (let i = 1; i <= shots; i++) sim.schedule(E_HOOK + i * E_SHOT_INTERVAL, () => swingShot(sim, rank, 'E · Heroic Swing'));
      },
      recast: {
        window: 6,
        // The jump waits for the planned swing to end.
        lockout: (_rank, _sheet, sim) => (sim ? Math.max(0, sim.state(st).swingEnd - sim.t) : 0) + E_JUMP,
        cast(sim, rank) {
          const wait = Math.max(0, sim.state(st).swingEnd - sim.t);
          sim.schedule(wait, () => sim.dash());
          sim.schedule(wait + E_JUMP, () => swingShot(sim, rank, 'E · Heroic Swing (jump)'));
        },
      },
      describe(rank, sheet) {
        return [`Physical damage per shot: ${fmt(eShot(rank, sheet))} (crits for 50% crit damage)`];
      },
    },
    /**
     * "Akshan channels for 2.5 s, storing 5/6/7 bullets, then fires them: each deals 25/35/45
     * (+15% AD) physical damage, increased by 0–200% based on the target's missing health and
     * by up to 30% with critical strike chance. On-hit effects apply at 30%."
     */
    R: {
      slot: 'R',
      name: 'Comeuppance',
      icon: kitIcon('Akshan', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: (rank) => R_CHANNEL + rankValue(R_BULLETS, rank) * R_PER_BULLET,
      analytic: {
        damage: (rank, ctx) => ({ physical: rankValue(R_BULLETS, rank) * rBullet(rank, ctx.sheet) * rMissingMultiplier(1 - ctx.targetHpEnd) }),
        hits: (rank) => rankValue(R_BULLETS, rank),
        attacks: (rank) => rankValue(R_BULLETS, rank),
        onHitScale: R_ON_HIT,
        attackSpacing: R_PER_BULLET,
        attackDelay: (rank) => R_CHANNEL + rankValue(R_BULLETS, rank) * R_PER_BULLET,
        cycleExtra: (rank) => R_CHANNEL + rankValue(R_BULLETS, rank) * R_PER_BULLET,
      },
      cast(sim, rank) {
        const n = rankValue(R_BULLETS, rank);
        // Post-effect cooldown: it starts once the bullets are fired.
        sim.setCooldownRemaining('R', sim.cooldownRemaining('R') + R_CHANNEL + n * R_PER_BULLET);
        for (let i = 1; i <= n; i++)
          sim.schedule(R_CHANNEL + i * R_PER_BULLET, () => {
            if (!sim.target.targetable) return;
            const missing = 1 - sim.target.hp / sim.target.maxHp;
            abilityShot(sim, 'R', 'R · Comeuppance', rBullet(rank, sim.sheet) * rMissingMultiplier(missing), R_ON_HIT);
          });
      },
      describe(rank, sheet) {
        const n = rankValue(R_BULLETS, rank);
        const b = rBullet(rank, sheet);
        return [`${n} bullets × ${fmt(b)}–${fmt(3 * b)} physical (by missing health) = ${fmt(n * b)}–${fmt(3 * n * b)}`];
      },
    },
  },
};
