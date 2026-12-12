/**
 * Ekko — numbers from CommunityDragon game data (reference/kits/Ekko.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Ekko/*).
 */
import { attacksPerSecond, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon, shield } from './shared';

const ID = 'kit:Ekko';

// Z-Drive Resonance
const RESONANCE = 'ekko.resonance';
const RESONANCE_DURATION = 4;
const RESONANCE_LOCKOUT = 4; // LockoutTime: no stacks on that target for 4 s after a proc
const PASSIVE_AP = 0.8;

// Timewinder
const Q_OUT = [80, 95, 110, 125, 140];
const Q_OUT_AP = 0.3;
const Q_BACK = [40, 65, 90, 115, 140];
const Q_BACK_AP = 0.7;
const Q_CD = [9, 8.5, 8, 7.5, 7];
const Q_CAST = 0.25;
const Q_RETURN_AT = 2.25; // after the cast: 1.75 s expansion plus the trips out and back

// Parallel Convergence
const W_ONHIT = 0.03; // of missing health, + 3% per 100 AP, below 30% health
const W_THRESHOLD = 0.3;
const W_SHIELD = [100, 120, 140, 160, 180];
const W_SHIELD_AP = 1.5;
const W_CD = [22, 20, 18, 16, 14];
const W_CAST = 0.25; // wiki (game data lists none)
const W_STUN_AT = 3; // DelayBeforeDetonation
const W_STUN = 2.25;

// Phase Dive
const E_BASE = [50, 75, 100, 125, 150];
const E_AP = 0.4;
const E_CD = [9, 8.5, 8, 7.5, 7];
const E_DASH = 0.25; // game data castTime

// Chronobreak
const R_BASE = [200, 350, 500];
const R_AP = 1.75;
const R_CD = [110, 80, 50];
const R_CAST = 0.25; // game data castTime (the wiki says 0.5)
const R_DASH = 0.5;

/** Resonance proc: 30 +10/level to level 6 (80), then +5/level (140 at 18), + 80% AP. */
export function resonanceBase(level: number) {
  const l = Math.min(18, Math.max(1, level));
  return l <= 6 ? 30 + 10 * (l - 1) : 80 + 5 * (l - 6);
}
const resonance = (sheet: StatSheet) => resonanceBase(sheet.level) + PASSIVE_AP * sheet.total.ap;

const qOut = (rank: number, sheet: StatSheet) => rankValue(Q_OUT, rank) + Q_OUT_AP * sheet.total.ap;
const qBack = (rank: number, sheet: StatSheet) => rankValue(Q_BACK, rank) + Q_BACK_AP * sheet.total.ap;
const wRatio = (sheet: StatSheet) => W_ONHIT * (1 + sheet.total.ap / 100);
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AP * sheet.total.ap;

/** Resonance lockout; pending Phase Dive attack (identified by its cast time). */
const st = simState(() => ({ lockedUntil: -1, ePending: false, eCastAt: -1 }));

/**
 * Add a Resonance stack; the third deals the proc. From an attack it lands with the attack
 * (`h`), from an ability it follows the hit.
 */
function resonate(sim: SimApi, h?: { addOnHit(i: ReturnType<typeof hit>): void }) {
  const s = sim.state(st);
  if (sim.t < s.lockedUntil) return;
  if (sim.target.addStacks(RESONANCE, 1, 3, RESONANCE_DURATION) < 3) return;
  sim.target.clearStacks(RESONANCE);
  s.lockedUntil = sim.t + RESONANCE_LOCKOUT;
  if (h) h.addOnHit(hit(ID, 'P', 'Passive · Z-Drive Resonance', 'magic', resonance(sim.sheet), ['onHit', 'proc']));
  else
    sim.schedule(0, () => {
      if (sim.target.targetable) sim.deal(hit(ID, 'P', 'Passive · Z-Drive Resonance', 'magic', resonance(sim.sheet), ['proc']));
    });
}

/** Phase Dive's cooldown starts when the empowered attack lands (post-effect). */
function startECooldown(sim: SimApi, castAt: number) {
  sim.setCooldownRemaining('E', sim.cooldownRemaining('E') + (sim.t - castAt));
}

/** Z-Drive Resonance: 3 hits, then not again on the target for 4 s. */
function resonances(w: AnalyticWindow) {
  const hits = w.autos + w.abilityHits;
  if (!(hits > 0)) return 0;
  if (w.fresh) return hits >= 3 ? 1 + Math.floor(Math.max(0, w.duration - RESONANCE_LOCKOUT) / (RESONANCE_LOCKOUT + (3 * w.duration) / hits)) : 0;
  return w.duration / ((3 * w.duration) / hits + RESONANCE_LOCKOUT);
}
const wShieldOf = (ctx: AnalyticContext) => rankValue(W_SHIELD, Math.max(1, ctx.rank('W'))) + W_SHIELD_AP * ctx.sheet.total.ap;

const effect: Effect = {
  id: ID,
  name: 'Ekko',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const below = ctx.rank('W') > 0 ? ctx.targetBelow(W_THRESHOLD) : 0;
      // In a combo, each attack at the target's health then.
      const ts = w.attackTimes;
      const missing = ts
        ? ts.reduce((a, t, i) => {
            const hp = ctx.targetHpAt(t);
            return a + (hp < W_THRESHOLD ? (1 - hp) * (w.attackWeights?.[i] ?? 1) : 0);
          }, 0)
        : w.attacks * below * (1 - W_THRESHOLD / 2);
      return [
        { source: 'Passive · Z-Drive Resonance', magic: resonances(w) * resonance(ctx.sheet) },
        // Below 30% health, attacks deal a share of the missing health (85% missing on average there).
        { source: 'W · Parallel Convergence', magic: ctx.rank('W') > 0 ? missing * wRatio(ctx.sheet) * ctx.target.maxHealth : 0, onHit: true },
      ];
    },
  },
  options: [
    {
      id: 'qReturn',
      label: 'Timewinder hits on its way back',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'wStun',
      label: 'Parallel Convergence stuns the target',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'The sphere lands 3 s after the cast; it only matters for crowd-control effects (Aftershock...).',
    },
    {
      id: 'wShield',
      label: 'Parallel Convergence shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Timewinder hits at the end of its cast, and again 2.25 s later on the way back.',
    'Chronobreak’s explosion is assumed to hit the target.',
  ],
  hooks: {
    onAttack(sim, h) {
      if (h.basic) {
        const s = sim.state(st);
        if (s.ePending) {
          s.ePending = false;
          h.addOnHit(hit(ID, 'E', 'E · Phase Dive', 'magic', eDamage(sim.rank('E'), sim.sheet), ['onHit', 'proc']));
          startECooldown(sim, s.eCastAt);
        }
      }
      // Parallel Convergence passive: below 30% health.
      if (sim.rank('W') > 0 && sim.target.hp < W_THRESHOLD * sim.target.maxHp) {
        const missing = sim.target.maxHp - sim.target.hp;
        h.addOnHit(hit(ID, 'W', 'W · Parallel Convergence', 'magic', wRatio(sim.sheet) * missing, ['onHit']));
      }
      resonate(sim, h);
    },
    onDamage(sim, d) {
      // Damaging abilities apply Resonance (each Timewinder pass separately).
      if (d.effectId !== ID || !d.tags.includes('ability') || d.slot === 'P') return;
      resonate(sim);
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('wShield') || rank <= 0) return undefined;
    const shield = rankValue(W_SHIELD, rank) + W_SHIELD_AP * ctx.sheet.total.ap;
    return { shield, describe: () => [`Parallel Convergence shield: ${fmt(shield)}`] };
  },
};

export const ekko: ChampionKit = {
  key: 'Ekko',
  effect,
  passive: {
    name: 'Z-Drive Resonance',
    icon: kitIcon('Ekko', 'P'),
    describe(sheet, level) {
      return [
        `Every third attack or ability hit: ${fmt(resonance(sheet))} bonus magic damage (${fmt(resonanceBase(level))} + 80% AP)`,
        'Not again on the same target for 4 s.',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'AA', 'Q', 'AA', 'R', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'AA'],
  abilities: {
    // "Ekko throws a grenade dealing 80–140 (+30% AP) magic damage; it expands into a slowing
    // field for 1.75 s, then returns dealing 40–140 (+70% AP) magic damage." Cast time 0.25 s.
    Q: {
      slot: 'Q',
      name: 'Timewinder',
      icon: kitIcon('Ekko', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: qOut(rank, ctx.sheet) + (ctx.opt<boolean>('qReturn') ? qBack(rank, ctx.sheet) : 0) }),
        hits: (_rank, ctx) => (ctx.opt<boolean>('qReturn') ? 2 : 1),
        aoe: true,
        cc: 1,
      },
      cast(sim, rank) {
        const back = sim.opt<boolean>(ID, 'qReturn');
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Timewinder', 'magic', qOut(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 1.75);
        });
        if (back)
          sim.schedule(Q_CAST + Q_RETURN_AT, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'Q', 'Q · Timewinder (return)', 'magic', qBack(rank, sim.sheet), ['ability', 'aoe']));
          });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qOut(rank, sheet))} out + ${fmt(qBack(rank, sheet))} back`];
      },
    },
    // "Passive: attacks deal 3% (+3% per 100 AP) of missing health as bonus magic damage to enemies
    // below 30% health. Active: a sphere lands after ~3 s; if Ekko enters it he gains a 100–180
    // (+150% AP) shield and stuns enemies inside for 2.25 s."
    W: {
      slot: 'W',
      name: 'Parallel Convergence',
      icon: kitIcon('Ekko', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: () => ({}),
        hits: 0,
        cc: 1,
        immobilize: 1,
        restore: (_rank, ctx) => (ctx.opt<boolean>('wStun') ? [{ type: 'shield', amount: wShieldOf(ctx), inEhp: ctx.opt<boolean>('wShield') }] : []),
      },
      cast(sim) {
        if (!sim.opt<boolean>(ID, 'wStun')) return;
        sim.schedule(W_STUN_AT, () => {
          shield(sim, 'Ekko', 'W', 'W · Parallel Convergence', rankValue(W_SHIELD, sim.rank('W')) + W_SHIELD_AP * sim.sheet.total.ap, { inEhp: sim.opt<boolean>(ID, 'wShield') });
          if (sim.target.targetable) sim.applyCC('stun', W_STUN);
        });
      },
      describe(rank, sheet) {
        return [
          `Passive: +${fmt(wRatio(sheet) * 100, 1)}% missing health magic on-hit below 30% health`,
          `Shield: ${fmt(rankValue(W_SHIELD, rank) + W_SHIELD_AP * sheet.total.ap)}; stun 2.25 s`,
        ];
      },
    },
    // "Ekko dashes, then his next attack within 3 s gains range, blinks to the target and deals
    // 50–150 (+40% AP) bonus magic damage. Resets the attack timer." Cooldown post-effect.
    E: {
      slot: 'E',
      name: 'Phase Dive',
      icon: kitIcon('Ekko', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DASH,
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }),
        dash: 1,
        resets: 1,
        cycleExtra: (_rank, ctx) => E_DASH + 1 / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const castAt = sim.t;
        s.ePending = true;
        s.eCastAt = castAt;
        sim.dash();
        sim.resetAttack();
        // No attack within one attack period after the dash (combo without AA, analytical mode): count the bonus anyway.
        sim.schedule(E_DASH + 1 / attacksPerSecond(sim.sheet), () => {
          if (!s.ePending || s.eCastAt !== castAt) return;
          s.ePending = false;
          if (sim.target.targetable) sim.deal(hit(ID, 'E', 'E · Phase Dive', 'magic', eDamage(rank, sim.sheet), ['proc']));
          startECooldown(sim, castAt);
        });
      },
      describe(rank, sheet) {
        return [`Next attack: +${fmt(eDamage(rank, sheet))} magic, blinks to the target, resets the attack timer`];
      },
    },
    // "Ekko becomes untargetable and rewinds to where he was 4 s ago over 0.5 s, then deals
    // 200–500 (+175% AP) magic damage to nearby enemies."
    R: {
      slot: 'R',
      name: 'Chronobreak',
      icon: kitIcon('Ekko', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST + R_DASH,
      analytic: {
        damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }),
        aoe: true,
        dash: 1,
        restore: (rank, ctx) => [
          { type: 'heal', amount: ([100, 150, 200][rank - 1] + 0.6 * ctx.sheet.total.ap) * (1 + 0.03 * (100 - ctx.setting<number>('selfHealthPct'))) },
        ],
      },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => sim.dash());
        sim.schedule(R_CAST + R_DASH, () => {
          const missingPct = 100 - sim.setting<number>('selfHealthPct');
          heal(sim, 'Ekko', 'R', 'R · Chronobreak', ([100, 150, 200][rank - 1] + 0.6 * sim.sheet.total.ap) * (1 + 0.03 * missingPct));
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Chronobreak', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}`];
      },
    },
  },
};
