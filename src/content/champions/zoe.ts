/**
 * Zoe — values from CommunityDragon zoe.bin.json (reference/kits/Zoe.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Zoe/*).
 */
import { simState, type ChampionKit, type Effect, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { autoHits } from '../../engine/analytic';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Zoe';

const P_AP = 0.2;
const P_WINDOW = 5; // wiki: next attack within 5 s of casting an ability
const Q_BASE = [50, 80, 110, 140, 170];
const Q_AP = 0.6;
const Q_CD = [8.5, 8, 7.5, 7, 6.5];
/** Recast window: 0.25 s cast + 800 units at 1200 speed + 1 s lingering at max range. */
const Q_WINDOW = 0.25 + 800 / 1200 + 1;
const Q_RECAST_SPEED = 2500;
/** Recast distance bonus (wiki table): % bonus → units the redirected star travels. */
const Q_DISTANCE: Record<string, number> = { '0': 800, '50': 1350, '100': 1950, '146.6': 2550 };
const W_BOLT = [15, 25, 35, 45, 55];
const W_AP = 0.1;
const W_CD = 0.25;
const E_BASE = [70, 110, 150, 190, 230];
const E_AP = 0.45;
const E_CD = [18, 17, 16, 15, 14];
const E_REFUND = [0.16, 0.195, 0.23, 0.265, 0.3];
const E_HIT = 0.25 + 0.35; // cast + flight (1850 speed)
const E_DROWSY = 1.4;
const E_SLEEP = 2.25;
const E_WAKE_WINDOW = 3.25;
const E_MR_SHRED = 0.3;
const R_CD = [11, 8, 5];
const R_LOCKOUT = 0.65; // ~0.55–0.75 s unable to act from the start of the cast
const R_RETURN = 1.5; // cooldown starts after blinking back
const CAST = 0.25;

/** More Sparkles!: 16 at level 1, +4/level to 6, +6 to 11, +8 to 14, +10 to 18. */
export function sparklesBase(level: number) {
  const l = Math.min(18, Math.max(1, level));
  const seg = (from: number, to: number) => Math.max(0, Math.min(l, to) - from);
  return 16 + 4 * seg(1, 6) + 6 * seg(6, 11) + 8 * seg(11, 14) + 10 * seg(14, 18);
}
/** Paddle Star! level bonus: 2 at level 1, +2/level to 9, +3 to 13, +4 to 18. */
export function paddleLevelBonus(level: number) {
  const l = Math.min(18, Math.max(1, level));
  const seg = (from: number, to: number) => Math.max(0, Math.min(l, to) - from);
  return 2 + 2 * seg(1, 9) + 3 * seg(9, 13) + 4 * seg(13, 18);
}

const sparkles = (s: StatSheet) => sparklesBase(s.level) + P_AP * s.total.ap;
export const qMin = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + paddleLevelBonus(s.level) + Q_AP * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_AP * s.total.ap;

const st = simState(() => ({ sparkUntil: -1, sleepUntil: -1, wakeUntil: -1, wakeCap: 0 }));

const qBonusOf = (ctx: AnalyticContext) => Number(ctx.opt<string>('qBonus'));
/** More Sparkles!: the next attack within 5 s of a cast. Followed along a combo. */
function sparkleProcs(w: AnalyticWindow) {
  if (!w.presses) return Math.min(w.autos, w.casts);
  let until = -1;
  let n = 0;
  for (const p of w.presses)
    if (p.a !== 'AA') until = p.t + P_WINDOW;
    else if (p.t <= until) {
      n++;
      until = -1;
    }
  return n;
}
/**
 * Sleepy Trouble Bubble wake-ups: the first hit while asleep deals its damage again as true damage,
 * up to the bubble's. Along a combo, that hit; an attack in a rotation.
 */
function wakeDamage(rank: number, ctx: AnalyticContext, w: AnalyticWindow) {
  const cap = eDamage(rank, ctx.sheet);
  const attack = Math.min(cap, ctx.sheet.total.ad * ctx.mult('physical'));
  const star = Math.min(cap, qMin(Math.max(1, ctx.rank('Q')), ctx.sheet) * (1 + qBonusOf(ctx) / 100) * ctx.mult('magic'));
  const es = w.castTimes?.E;
  if (!es) return attack;
  if (!es.length) return 0;
  const hits = [...autoHits(w).map((t) => ({ t, d: attack })), ...(w.castTimes?.Q ?? []).filter((_, i) => i % 2 === 1).map((t) => ({ t: t + (Q_DISTANCE[ctx.opt<string>('qBonus')] ?? 800) / Q_RECAST_SPEED, d: star }))].sort((x, y) => x.t - y.t);
  // (A hit landing just before the sleep counts: the timeline is approximate.)
  return es.reduce((sum, t) => sum + (hits.find((h) => h.t >= t + E_HIT + E_DROWSY - 0.25 && h.t <= t + E_HIT + E_DROWSY + E_WAKE_WINDOW)?.d ?? 0), 0) / es.length;
}

const effect: Effect = {
  id: ID,
  name: 'Zoe',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'P · More Sparkles!', magic: sparkleProcs(w) * sparkles(ctx.sheet), onHit: true }],
  },
  options: [
    {
      id: 'qBonus',
      label: 'Paddle Star! distance bonus',
      type: 'select',
      default: '100',
      choices: [
        { value: '0', label: 'None (point blank)' },
        { value: '50', label: '+50% (~1350 units)' },
        { value: '100', label: '+100% (~1950 units)' },
        { value: '146.6', label: 'Max +146.6% (~2550 units)' },
      ],
      affects: ['damage'],
      help: 'Damage grows with the distance the redirected star travels; farther also means a later hit.',
    },
  ],
  notes: [
    'Paddle Star! is always redirected; the first missile never hits.',
    'Sleepy Trouble Bubble always hits a champion (cooldown refund) and the target sleeps.',
  ],
  hooks: {
    onCast(sim) {
      sim.state(st).sparkUntil = sim.t + P_WINDOW;
    },
    onAttack(sim, h) {
      const s = sim.state(st);
      if (!h.basic || sim.t > s.sparkUntil) return;
      s.sparkUntil = -1;
      h.addOnHit(hit(ID, 'P', 'P · More Sparkles!', 'magic', sparkles(sim.sheet), ['onHit']));
    },
    // Asleep: 30% magic resistance reduction.
    resistReduction(sim, type) {
      return type === 'magic' && sim.t < sim.state(st).sleepUntil ? { pct: E_MR_SHRED } : undefined;
    },
    // The first damage within 3.25 s of the sleep wakes the target and is dealt again as true
    // damage, capped at Sleepy Trouble Bubble's damage.
    onDamage(sim, d) {
      const s = sim.state(st);
      if (sim.t > s.wakeUntil || d.final <= 0 || d.tags.includes('dot') || d.source === 'E · Wake-up') return;
      s.wakeUntil = -1;
      s.sleepUntil = -1;
      sim.deal(hit(ID, 'E', 'E · Wake-up', 'true', Math.min(d.final, s.wakeCap), ['proc']));
    },
  },
};

export const zoe: ChampionKit = {
  key: 'Zoe',
  effect,
  passive: {
    name: 'More Sparkles!',
    icon: kitIcon('Zoe', 'P'),
    describe(sheet) {
      return [`Next attack within ${P_WINDOW} s of an ability: +${fmt(sparkles(sheet))} magic damage`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // Bubble, star thrown away, Portal Jump, sparkle auto, then the redirected star lands on the sleeper.
  defaultCombo: ['E', 'Q', 'R', 'AA', 'Q', 'AA'],
  defaultPriority: ['E', 'Q', 'AA'],
  abilities: {
    // Paddle Star!: "deals 50–170 (+2–50 by level) (+60% AP) magic damage. Recast redirects the star;
    // its total damage is increased by 0–150% with the distance the redirected star travels
    // (max 146.6% due to a bug)."
    Q: {
      slot: 'Q',
      name: 'Paddle Star!',
      icon: kitIcon('Zoe', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => CAST,
      analytic: {
        // A use: the cast and the redirected star.
        damage: (rank, ctx) => ({ magic: qMin(rank, ctx.sheet) * (1 + qBonusOf(ctx) / 100) }),
        aoe: true,
      },
      cast() {},
      recast: {
        window: Q_WINDOW,
        lockout: () => 0,
        cast(sim, rank) {
          const bonus = sim.opt<string>(ID, 'qBonus');
          const travel = (Q_DISTANCE[bonus] ?? 800) / Q_RECAST_SPEED;
          sim.schedule(travel, () => {
            if (!sim.target.targetable) return;
            const raw = qMin(rank, sim.sheet) * (1 + Number(bonus) / 100);
            sim.deal(hit(ID, 'Q', 'Q · Paddle Star!', 'magic', raw, ['ability', 'aoe']));
          });
        },
      },
      describe(rank, sheet) {
        const min = qMin(rank, sheet);
        return [`Magic damage: ${fmt(min)} to ${fmt(min * 2.466)} (redirect distance)`];
      },
    },
    // Spell Thief: "casting a summoner spell summons three bolts dealing 15–55 (+10% AP) each."
    W: {
      slot: 'W',
      name: 'Spell Thief',
      icon: kitIcon('Zoe', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank, sheet) {
        return [`Bolts after a summoner spell: 3 × ${fmt(rankValue(W_BOLT, rank) + W_AP * sheet.total.ap)} magic (not simulated)`];
      },
    },
    // Sleepy Trouble Bubble: "deals 70–230 (+45% AP) magic damage; the target is drowsy for 1.4 s then
    // sleeps for 2.25 s with 30% MR reduction. The next damage within 3.25 s of the sleep deals bonus
    // true damage equal to it, capped at the bubble's damage. Refunds 16–30% cooldown on a champion."
    E: {
      slot: 'E',
      name: 'Sleepy Trouble Bubble',
      icon: kitIcon('Zoe', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => CAST,
      analytic: {
        damage: (rank, ctx, w) => [
          { source: 'E · Sleepy Trouble Bubble', magic: eDamage(rank, ctx.sheet) },
          { source: 'E · Wake-up', true: wakeDamage(rank, ctx, w) },
        ],
        cc: 1,
        immobilize: 1,
        // A hit refunds part of its cooldown.
        period: (rank, _ctx, cd) => cd * (1 - rankValue(E_REFUND, rank)),
      },
      cast(sim, rank) {
        sim.schedule(E_HIT, () => {
          if (!sim.target.targetable) return;
          const raw = eDamage(rank, sim.sheet);
          sim.deal(hit(ID, 'E', 'E · Sleepy Trouble Bubble', 'magic', raw));
          sim.refundCooldown('E', rankValue(E_REFUND, rank));
          sim.schedule(E_DROWSY, () => {
            const s = sim.state(st);
            sim.applyCC('sleep', E_SLEEP);
            s.sleepUntil = sim.t + E_SLEEP;
            s.wakeUntil = sim.t + E_WAKE_WINDOW;
            s.wakeCap = raw;
          });
        });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(eDamage(rank, sheet))}; sleep after ${E_DROWSY} s (−30% MR)`,
          `Wake-up: bonus true damage up to ${fmt(eDamage(rank, sheet))}`,
        ];
      },
    },
    // Portal Jump: "blinks for ~1 s, then blinks back. Resets the attack timer."
    R: {
      slot: 'R',
      name: 'Portal Jump',
      icon: kitIcon('Zoe', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_LOCKOUT,
      analytic: { damage: () => ({}), hits: 0, dash: 2, resets: 1, cycleExtra: () => R_RETURN },
      cast(sim, rank) {
        sim.schedule(0.4, () => {
          sim.dash();
          sim.resetAttack();
        });
        sim.schedule(R_RETURN, () => sim.setCooldown('R', rankValue(R_CD, rank)));
      },
      describe() {
        return ['Blink and return; resets the attack timer'];
      },
    },
  },
};
