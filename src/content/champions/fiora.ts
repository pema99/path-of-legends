/**
 * Fiora — numbers from CommunityDragon game data (reference/kits/Fiora.json, 16.24),
 * mechanics from the League Wiki.
 */
import { autoHits, procs, uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type DamageInstance, type Effect, type SimApi, type StatSheet, totalCritDamage, BASE_CRIT_DAMAGE, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Fiora';

const P_PCT = 0.03; // of max health
const P_PCT_BAD = 0.0004; // +4% per 100 bonus AD
const VITAL_MIN_GAP = 2.25; // ~0.5 s to identify + 1.75 s to become targetable

const Q_BASE = [70, 80, 90, 100, 110];
const Q_BAD = [0.9, 0.95, 1, 1.05, 1.1];
const Q_CD = [13, 11.25, 9.5, 7.75, 6];
const Q_REFUND = 0.5;
const Q_DASH = 0.25; // no cast time; approximate dash duration

const W_BASE = [110, 150, 190, 230, 270];
const W_AP = 1;
const W_CD = [24, 22, 20, 18, 16];
const W_POISE = 0.5; // the stab fires after the 0.5 s poise phase
const W_LOCK = 0.75;

const E_AS = [50, 60, 70, 80, 90];
const E_CRIT = [1.6, 1.7, 1.8, 1.9, 2];
const E_CD = [11, 10, 9, 8, 7];
const E_DURATION = 3; // game data BuffDuration (wiki: attacks within 4 s)
const E_BUFF = 'fiora.bladework';

const R_CD = [110, 90, 70];
const R_VITALS = 4;
const R_REVEAL = 0.5;
const R_DURATION = 8;

/** Vital: 3% (+4% per 100 bonus AD) of the target's max health as true damage. */
export const vitalPct = (s: StatSheet) => P_PCT + P_PCT_BAD * bonus(s, 'ad');
const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + rankValue(Q_BAD, rank) * bonus(s, 'ad');
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + W_AP * s.total.ap;
/** Bladework's second attack: 160–200% AD, assumed to scale with crit damage like a normal crit (200% base). */
const eCrit = (rank: number, s: StatSheet) => rankValue(E_CRIT, rank) * (totalCritDamage(s) / BASE_CRIT_DAMAGE);

const st = simState(() => ({
  /** Next passive Vital available (a Vital is up when the fight starts). */
  nextVital: 0,
  /** Grand Challenge Vitals left, revealed from rFrom, expiring at rUntil. */
  rLeft: 0,
  rFrom: -1,
  rUntil: -1,
  /** Bladework attacks left. */
  eLeft: 0,
  eUntil: -1,
}));

const vitalHeal = (sim: SimApi) => heal(sim, 'Fiora', 'P', "P · Duelist's Dance", byLevel(35, 100, sim.level));
/** Victory Zone: heals Fiora and allies inside every 0.25 s for 5 s: 80–130 (+ 70% bonus AD) per second. */
function victoryZone(sim: SimApi) {
  const rank = sim.rank('R');
  const perTick = () => ([80, 105, 130][rank - 1] + 0.7 * bonus(sim.sheet, 'ad')) / 4;
  for (let i = 1; i <= 20; i++)
    sim.schedule(i * 0.25, () => {
      heal(sim, 'Fiora', 'R', 'R · Grand Challenge', perTick());
      heal(sim, 'Fiora', 'R', 'R · Grand Challenge', perTick(), { ally: true });
    }, 'dot');
}

/** A Fiora hit on the target: strikes a Vital if one is up. */
function vital(sim: SimApi): DamageInstance | undefined {
  const s = sim.state(st);
  const gap = Math.max(VITAL_MIN_GAP, sim.opt<number>(ID, 'vitalGap'));
  const raw = vitalPct(sim.sheet) * sim.target.maxHp;
  if (s.rLeft > 0 && sim.t <= s.rUntil) {
    // During Grand Challenge no passive Vitals are identified.
    if (sim.t < s.rFrom) return undefined;
    s.rLeft--;
    vitalHeal(sim);
    if (s.rLeft === 0) {
      s.nextVital = sim.t + gap;
      victoryZone(sim);
    }
    return hit(ID, 'R', 'R · Grand Challenge Vital', 'true', raw, ['proc']);
  }
  if (!sim.opt<boolean>(ID, 'vitals') || sim.t < s.nextVital) return undefined;
  s.nextVital = sim.t + gap;
  vitalHeal(sim);
  return hit(ID, 'P', 'Passive · Vital', 'true', raw, ['proc']);
}

const vitalHits = (w: AnalyticWindow) => w.autos + (w.castsBySlot.Q ?? 0);
const rVitalsOf = (ctx: AnalyticContext) => Math.max(0, Math.min(R_VITALS, Math.round(ctx.opt<number>('rVitals'))));
/** Vitals struck: the passive's (one per gap) and Grand Challenge's (up to 4 per cast). */
function vitals(ctx: AnalyticContext, w: AnalyticWindow) {
  if (w.castTimes && w.fresh) return comboVitals(ctx, w);
  const hits = vitalHits(w);
  let r = ctx.rank('R') > 0 ? Math.min(hits, (w.castsBySlot.R ?? 0) * rVitalsOf(ctx)) : 0;
  // A combo: hits from 0.5 s after the challenge, for 8 s.
  const rAt = w.castTimes?.R?.[0];
  if (w.fresh && rAt !== undefined) {
    const inWindow = (t: number) => t >= rAt + R_REVEAL && t <= rAt + R_DURATION;
    const n = (w.autoTimes ?? []).filter(inWindow).length + (w.castTimes?.Q ?? []).filter((t) => inWindow(t + Q_DASH)).length;
    r = Math.min(n, rVitalsOf(ctx));
  }
  const gap = Math.max(VITAL_MIN_GAP, ctx.opt<number>('vitalGap'));
  const passive = ctx.opt<boolean>('vitals') ? procs(Math.max(0, hits - r), w, gap) : 0;
  return { passive, r, zones: r >= rVitalsOf(ctx) * (w.castsBySlot.R ?? 0) && rVitalsOf(ctx) > 0 ? (w.castsBySlot.R ?? 0) : 0 };
}

/**
 * A combo's Vitals along its hits (attacks, Lunges): Grand Challenge's from 0.5 s after the cast,
 * no passive one until they are all struck (or it ends), then one per gap.
 */
function comboVitals(ctx: AnalyticContext, w: AnalyticWindow) {
  const gap = Math.max(VITAL_MIN_GAP, ctx.opt<number>('vitalGap'));
  const total = ctx.rank('R') > 0 ? rVitalsOf(ctx) : 0;
  const ev: [number, boolean][] = [
    ...autoHits(w).map((t): [number, boolean] => [t, false]),
    ...(w.castTimes?.Q ?? []).map((t): [number, boolean] => [t + Q_DASH, false]),
    ...(w.castTimes?.R ?? []).map((t): [number, boolean] => [t, true]),
  ].sort((a, b) => a[0] - b[0] || Number(b[1]) - Number(a[1]));
  let next = 0;
  let left = 0;
  let from = 0;
  let until = -1;
  let passive = 0;
  let r = 0;
  let zones = 0;
  for (const [t, isR] of ev) {
    if (isR) {
      left = total;
      from = t + R_REVEAL;
      until = t + R_DURATION;
      if (left > 0) next = until;
    } else if (left > 0 && t <= until) {
      if (t < from) continue;
      r++;
      if (--left === 0) {
        next = t + gap;
        zones++;
      }
    } else if (ctx.opt<boolean>('vitals') && t >= next) {
      passive++;
      next = t + gap;
    }
  }
  return { passive, r, zones };
}

const effect: Effect = {
  id: ID,
  name: 'Fiora',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const v = vitals(ctx, w);
      const raw = vitalPct(ctx.sheet) * ctx.target.maxHealth;
      return [
        { source: 'Passive · Vital', true: v.passive * raw },
        { source: 'R · Grand Challenge Vital', true: v.r * raw },
      ];
    },
    restore: (ctx, w) => {
      const v = vitals(ctx, w);
      const zone = v.zones * ([80, 105, 130][Math.max(0, ctx.rank('R') - 1)] + 0.7 * bonus(ctx.sheet, 'ad')) * 5;
      return [
        { type: 'heal', source: "P · Duelist's Dance", amount: (v.passive + v.r) * byLevel(35, 100, ctx.level) },
        { type: 'heal', source: 'R · Grand Challenge', amount: zone },
        { type: 'heal', source: 'R · Grand Challenge', amount: zone, ally: true },
      ];
    },
    stats: (ctx, w) => {
      const up = ctx.rank('E') > 0 ? uptime(w.castsBySlot.E ?? 0, w, E_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: rankValue(E_AS, ctx.rank('E')) * up, kind: 'buff', source: 'Bladework' }] : [];
    },
    // Bladework's attacks are two of the attacks.
    adjust: (_ctx, w) => {
      w.autos = Math.max(0, w.autos - 2 * (w.castsBySlot.E ?? 0));
    },
  },
  options: [
    {
      id: 'vitals',
      label: 'Strike passive Vitals',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'vitalGap',
      label: 'Seconds between passive Vital strikes',
      type: 'number',
      default: 4,
      min: VITAL_MIN_GAP,
      max: 15,
      step: 0.25,
      affects: ['damage'],
      help: 'A new Vital needs about 2.25 s to appear after one is struck; repositioning to its side usually takes longer.',
    },
    {
      id: 'rVitals',
      label: 'Grand Challenge Vitals struck (of 4)',
      type: 'number',
      default: R_VITALS,
      min: 0,
      max: R_VITALS,
      step: 1,
      affects: ['damage'],
    },
  ],
  notes: [
    'Every attack or Lunge strikes a Vital when one is up; Riposte never does.',
    'Lunge does not crit; Bladework’s crit is assumed to scale with crit damage.',
  ],
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(st);
      if (h.basic && s.eLeft > 0 && sim.t <= s.eUntil) {
        if (s.eLeft === 2) {
          // First Bladework attack: slows, cannot crit.
          h.basic.canCrit = false;
          h.basic.source = 'E · Bladework (1st)';
          sim.applyCC('slow', 1);
        } else {
          h.basic.multiplier *= eCrit(sim.rank('E'), sim.sheet);
          h.basic.canCrit = false;
          h.basic.source = 'E · Bladework (2nd, crit)';
        }
        if (--s.eLeft === 0) {
          sim.clearBuff(E_BUFF);
          sim.restartCooldown('E'); // cooldown starts after the second attack (post-effect)
        }
      }
      const v = vital(sim);
      if (v) h.addOnHit(v);
    },
  },
};

export const fiora: ChampionKit = {
  key: 'Fiora',
  effect,
  passive: {
    name: "Duelist's Dance",
    icon: kitIcon('Fiora', 'P'),
    describe(sheet, level) {
      return [
        `Vital: ${fmt(vitalPct(sheet) * 100, 2)}% of the target's max health as true damage`,
        `Heals ${fmt(byLevel(35, 100, level))} per Vital`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['R', 'Q', 'AA', 'E', 'AA', 'AA', 'Q', 'AA', 'W'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Fiora lunges and stabs, dealing 70–110 (+90–110% bonus AD) physical damage and applying on-hit
    // effects (prioritizing Vitals). Hitting a target refunds 50% of the cooldown."
    Q: {
      slot: 'Q',
      name: 'Lunge',
      icon: kitIcon('Fiora', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_DASH,
      analytic: {
        damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }),
        attacks: 1,
        dash: 1,
        // Hitting refunds half the cooldown.
        period: (_rank, _ctx, cd) => cd * (1 - Q_REFUND) + Q_DASH,
      },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(Q_DASH, () => {
          if (!sim.target.targetable) return;
          // Applies on-hit (not on-attack) effects.
          sim.strike(hit(ID, 'Q', 'Q · Lunge', 'physical', qDamage(rank, sim.sheet)), { isAttack: false });
          sim.refundCooldown('Q', Q_REFUND);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet))}, applies on-hit; 50% cooldown refund on hit`];
      },
    },
    // "Fiora parries all damage for 0.75 s, then stabs for 110–270 (+100% AP) magic damage, slowing
    // (stunning if she parried an immobilizing effect)."
    W: {
      slot: 'W',
      name: 'Riposte',
      icon: kitIcon('Fiora', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_LOCK,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }), cc: 1, cycleExtra: () => W_POISE },
      cast(sim, rank) {
        sim.schedule(W_POISE, () => {
          sim.restartCooldown('W'); // cooldown starts after the stab (post-effect)
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Riposte', 'magic', wDamage(rank, sim.sheet)));
          sim.applyCC('slow', 2);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}`];
      },
    },
    // "Fiora's next two attacks gain 50–90% attack speed. The first slows and can't crit; the second
    // always crits for 160–200% damage. Resets the attack timer."
    E: {
      slot: 'E',
      name: 'Bladework',
      icon: kitIcon('Fiora', 'E'),
      maxRank: 5,
      targetsEnemy: false, // empowers the next two attacks; their damage is the basic attack's
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        // Two empowered attacks: the first can't crit, the second always does.
        damage: (rank, ctx) => [
          { source: 'E · Bladework (1st)', physical: ctx.sheet.total.ad, basic: true, onHit: true },
          { source: 'E · Bladework (2nd, crit)', physical: ctx.sheet.total.ad * eCrit(rank, ctx.sheet), basic: true, onHit: true },
        ],
        hits: 0,
        resets: 1,
        cc: 1,
        cycleExtra: (_rank, ctx) => 2 / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        const s = sim.state(st);
        s.eLeft = 2;
        const until = (s.eUntil = sim.t + E_DURATION);
        // Post-effect cooldown: held during the window, started by the second attack or expiry.
        sim.setCooldownRemaining('E', E_DURATION);
        sim.schedule(E_DURATION, () => {
          if (s.eUntil !== until || s.eLeft === 0) return;
          s.eLeft = 0;
          sim.restartCooldown('E');
        });
        sim.setBuff(E_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(E_AS, rank), kind: 'buff', source: 'Bladework' }], E_DURATION);
        sim.resetAttack();
      },
      describe(rank, sheet) {
        return [
          `Next 2 attacks: +${fmt(rankValue(E_AS, rank))}% attack speed; the second crits for ${fmt(eCrit(rank, sheet) * 100)}% AD`,
        ];
      },
    },
    // "Fiora reveals all four Vitals of an enemy champion for 8 s (after 0.5 s). Striking all four,
    // or at least one before it dies, creates a healing zone."
    R: {
      slot: 'R',
      name: 'Grand Challenge',
      icon: kitIcon('Fiora', 'R'),
      maxRank: 3,
      targetsEnemy: false, // its damage is the Vitals struck by later attacks and Lunges
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim) {
        const s = sim.state(st);
        s.rLeft = Math.max(0, Math.min(R_VITALS, Math.round(sim.opt<number>(ID, 'rVitals'))));
        s.rFrom = sim.t + R_REVEAL;
        s.rUntil = sim.t + R_DURATION;
        // The current passive Vital is replaced; a new one comes after the challenge.
        if (s.rLeft > 0) s.nextVital = s.rUntil;
      },
      describe(_rank, sheet, target) {
        return [`4 Vitals: ${fmt(4 * vitalPct(sheet) * target.maxHealth)} true damage in total`];
      },
    },
  },
};
