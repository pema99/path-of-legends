/**
 * Mel — numbers from CommunityDragon game data (reference/kits/Mel.json, 16.24),
 * mechanics from the League Wiki.
 */
import { effectiveResistOf, resistMultiplier } from '../../engine/damage';
import { simState, type ChampionKit, type DealtDamage, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { dot, hit, kitIcon, shield } from './shared';

const ID = 'kit:Mel';

// Searing Brilliance: projectiles on the next attack
const P_PER_CAST = 3;
const P_MAX = 9;
const P_DURATION = 5;
const P_AP = 0.04;
const P_SOURCE = 'P · Searing Brilliance';
// Overwhelm (indexed by Golden Eclipse rank 0..3; game data lists ranks 1–3, the wiki rank 0)
const OVERWHELM = 'mel.overwhelm';
const OW_DURATION = 5;
const OW_FLAT = [50, 60, 70, 80];
const OW_FLAT_AP = 0.1;
const OW_STACK = [2, 3, 4, 5];
const OW_STACK_AP = 0.0075;
const OW_SOURCE = 'P · Overwhelm';

// Radiant Barrage
const Q_CD = [10, 9, 8, 7, 6];
const Q_CAST = 0.35;
const Q_COUNT = [6, 7, 8, 9, 10];
const Q_FIRST = 60;
const Q_FIRST_AP = 0.25;
const Q_NEXT = [6, 11, 16, 21, 26];
const Q_NEXT_AP = 0.09;
const Q_SPREAD = 0.5; // bolts launched over 0.5 s
const Q_TRAVEL = 0.15;

// Rebuttal
const W_CD = [30, 28.5, 27, 25.5, 24];
const W_SHIELD = [50, 90, 130, 170, 210];
const W_SHIELD_AP = 0.5;
const W_FIRST = [35, 45, 55, 65, 75];
const W_FIRST_AP = 0.1;
const W_NEXT = [5, 10, 15, 20, 25];
const W_NEXT_AP = 0.05;
const W_MAX_BOLTS = 7;
const W_BOLTS_AT = 1; // the nova lasts 0.75 s, then the bolts home in

// Solar Snare
const E_CD = [11, 10.5, 10, 9.5, 9];
const E_CAST = 0.25;
const E_TRAVEL = 0.5; // ~550 units at 1100 speed
const E_BASE = [60, 105, 150, 195, 240];
const E_AP = 0.7;
const E_AREA = [16, 28, 40, 52, 64]; // per second, 8 ticks per second
const E_AREA_AP = 0.08;
const E_TICK = 0.125;
const E_ROOT_MIN = [0.8, 0.85, 0.9, 0.95, 1];
const E_ROOT_MAX = [1.6, 1.75, 1.9, 2.05, 2.2];

// Golden Eclipse
const R_CD = [120, 90, 60];
const R_CAST = 0.75;
const R_FLAT = [125, 200, 275];
const R_FLAT_AP = 0.3;
const R_STACK = [4, 7, 10];
const R_STACK_AP = 0.04;

export const projectileDamage = (sheet: StatSheet) => byLevel(4, 30, sheet.level) + P_AP * sheet.total.ap;

/** Damage stored by `stacks` Overwhelm stacks (the first stack also gets the per-stack part). */
export function overwhelmDamage(stacks: number, rRank: number, sheet: StatSheet) {
  const r = Math.max(0, Math.min(3, rRank));
  const ap = sheet.total.ap;
  return OW_FLAT[r] + OW_FLAT_AP * ap + stacks * (OW_STACK[r] + OW_STACK_AP * ap);
}

const qFirst = (sheet: StatSheet) => Q_FIRST + Q_FIRST_AP * sheet.total.ap;
const qNext = (rank: number, sheet: StatSheet) => rankValue(Q_NEXT, rank) + Q_NEXT_AP * sheet.total.ap;
const eOrb = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap;
const eTick = (rank: number, sheet: StatSheet) => (rankValue(E_AREA, rank) + E_AREA_AP * sheet.total.ap) * E_TICK;
const rFlat = (rank: number, sheet: StatSheet) => rankValue(R_FLAT, rank) + R_FLAT_AP * sheet.total.ap;
const rStack = (rank: number, sheet: StatSheet) => rankValue(R_STACK, rank) + R_STACK_AP * sheet.total.ap;
const wShield = (rank: number, sheet: StatSheet) => rankValue(W_SHIELD, rank) + W_SHIELD_AP * sheet.total.ap;

const st = simState(() => ({
  /** Searing Brilliance projectiles waiting for the next attack. */
  projectiles: 0,
  projectilesUntil: -1,
  /** Last seen magic damage multiplier against the target (for the execute threshold). */
  magicMit: -1,
}));

function magicMultiplier(sim: SimApi) {
  const s = sim.state(st);
  if (s.magicMit >= 0) return s.magicMit;
  const t = sim.sheet.total;
  return resistMultiplier(effectiveResistOf(sim.target.profile.mr, 0, 0, t.magicPenPct / 100, t.magicPenFlat));
}

/**
 * Every damage instance from Mel's attacks and abilities applies a stack of Overwhelm. When the
 * stored damage (after magic resist) reaches the target's current health, the next stack
 * consumes them all and deals the stored damage.
 */
function applyOverwhelm(sim: SimApi, d: DealtDamage) {
  if (d.source === OW_SOURCE || d.tags.includes('onHit')) return;
  if (d.effectId !== ID && d.effectId !== 'basic') return;
  const s = sim.state(st);
  if (d.type === 'magic' && d.effectId === ID) s.magicMit = d.mitigation;
  const n = sim.target.getStacks(OVERWHELM);
  if (n > 0 && sim.target.hp > 0 && sim.opt<boolean>(ID, 'execute')) {
    const stored = overwhelmDamage(n, sim.rank('R'), sim.sheet);
    if (stored * magicMultiplier(sim) >= sim.target.hp) {
      sim.target.clearStacks(OVERWHELM);
      sim.deal(hit(ID, 'P', OW_SOURCE, 'magic', stored, ['proc']));
      return;
    }
  }
  sim.target.addStacks(OVERWHELM, 1, Infinity, OW_DURATION);
}

const qHitsOf = (rank: number, ctx: AnalyticContext) => Math.max(1, Math.min(rankValue(Q_COUNT, rank), Math.round(ctx.opt<number>('qHits'))));
const wBoltsOf = (ctx: AnalyticContext) => Math.max(0, Math.min(W_MAX_BOLTS, Math.round(ctx.opt<number>('wBolts'))));
const rRankOf = (ctx: AnalyticContext) => (ctx.level >= 16 ? 3 : ctx.level >= 11 ? 2 : ctx.level >= 6 ? 1 : 0);
/** Overwhelm stacks: one per damage instance (attacks, bolts...), lasting 5 s from the latest. */
const hitsOf = (w: AnalyticWindow) => w.autos + w.abilityHits;

const effect: Effect = {
  id: ID,
  name: 'Mel',
  kind: 'kit',
  analytic: {
    late: true,
    damage: (ctx, w) => {
      // Searing Brilliance: 3 projectiles per cast (up to 9), fired with the next attack.
      const projectiles = w.autos > 0 ? Math.min(P_MAX * w.autos, P_PER_CAST * w.casts) : 0;
      const parts = [{ source: P_SOURCE, magic: projectiles * projectileDamage(ctx.sheet) }];
      // Overwhelm executes when its stored damage exceeds the target's health.
      if (ctx.opt<boolean>('execute')) {
        const hits = hitsOf(w);
        const stacks = w.fresh ? hits : (hits / w.duration) * Math.min(P_DURATION * 3, ctx.target.maxHealth / Math.max(1e-9, ctx.dealt / w.duration));
        const stored = overwhelmDamage(stacks, rRankOf(ctx), ctx.sheet) * ctx.mult('magic');
        const thr = Math.min(0.95, stored / ctx.target.maxHealth);
        const extra = w.fresh ? (stored >= ctx.targetHpEnd * ctx.target.maxHealth ? ctx.targetHpEnd * ctx.target.maxHealth : 0) : (thr * ctx.dealt) / (1 - thr);
        parts.push({ source: OW_SOURCE, magic: extra / ctx.mult('magic') });
      }
      return parts;
    },
  },
  options: [
    {
      id: 'execute',
      label: 'Overwhelm executes',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Deals the stored Overwhelm damage once it exceeds the target’s current health.',
    },
    {
      id: 'qHits',
      label: 'Radiant Barrage explosions that hit',
      type: 'number',
      default: 10,
      min: 1,
      max: 10,
      step: 1,
      affects: ['damage'],
      help: '6–10 bolts by rank; a target that stays near the aimed point is hit by all of them.',
    },
    {
      id: 'eFieldTime',
      label: 'Seconds the target spends in the Solar Snare field',
      type: 'number',
      default: 1,
      min: 0,
      max: 3,
      step: 0.125,
      affects: ['damage'],
      help: 'The field ticks 8 times per second; each tick applies Overwhelm.',
    },
    {
      id: 'wBolts',
      label: 'Projectiles reflected by Rebuttal',
      type: 'number',
      default: 0,
      min: 0,
      max: W_MAX_BOLTS,
      step: 1,
      affects: ['damage'],
    },
    {
      id: 'wShield',
      label: 'Rebuttal shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'The Overwhelm threshold uses the last magic damage multiplier seen (amplifiers are not counted).',
    'Solar Snare’s orb lands 0.5 s after the cast; the root uses the middle of its range.',
  ],
  hooks: {
    onCast(sim) {
      const s = sim.state(st);
      s.projectiles = Math.min(P_MAX, (s.projectilesUntil >= sim.t ? s.projectiles : 0) + P_PER_CAST);
      s.projectilesUntil = sim.t + P_DURATION;
    },
    onAttack(sim, h) {
      if (!h.basic) return;
      const s = sim.state(st);
      if (s.projectilesUntil < sim.t || s.projectiles <= 0) return;
      const n = s.projectiles;
      s.projectiles = 0;
      sim.schedule(0.1, () => {
        for (let i = 0; i < n && sim.target.targetable; i++)
          sim.deal(hit(ID, 'P', P_SOURCE, 'magic', projectileDamage(sim.sheet), ['proc']));
      });
    },
    onDamage: applyOverwhelm,
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('wShield') || rank <= 0) return undefined;
    const shield = wShield(rank, ctx.sheet);
    return { shield, describe: () => [`Rebuttal shield: ${fmt(shield)}`] };
  },
};

export const mel: ChampionKit = {
  key: 'Mel',
  effect,
  passive: {
    name: 'Searing Brilliance',
    icon: kitIcon('Mel', 'P'),
    describe(sheet, level) {
      const rRank = level >= 16 ? 3 : level >= 11 ? 2 : level >= 6 ? 1 : 0;
      return [
        `Each ability cast: +3 projectiles (max 9) on the next attack, ${fmt(projectileDamage(sheet), 1)} magic each.`,
        `Overwhelm: ${fmt(overwhelmDamage(1, rRank, sheet), 1)} stored at 1 stack, +${fmt(overwhelmDamage(1, rRank, sheet) - overwhelmDamage(0, rRank, sheet), 2)} per stack; executes when it exceeds current health.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'Q', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'AA'],
  abilities: {
    // "Mel launches 6–10 bolts at the target area over 0.5 s; the first explosion deals 60
    // (+25% AP), each other 6–26 (+9% AP) magic damage. Hitting a champion reduces the cooldown
    // by 0.5–1 s (by level) after all bolts land."
    Q: {
      slot: 'Q',
      name: 'Radiant Barrage',
      icon: kitIcon('Mel', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: qFirst(ctx.sheet) + (qHitsOf(rank, ctx) - 1) * qNext(rank, ctx.sheet) }),
        aoe: true,
        hits: (rank, ctx) => qHitsOf(rank, ctx),
        // Hitting takes 0.5–1 s off it.
        period: (_rank, ctx, cd) => Math.max(Q_CAST, cd - byLevel(0.5, 1, ctx.level)),
      },
      cast(sim, rank) {
        const count = rankValue(Q_COUNT, rank);
        const hits = Math.max(1, Math.min(count, Math.round(sim.opt<number>(ID, 'qHits'))));
        const step = Q_SPREAD / (count - 1);
        let landed = 0;
        for (let i = 0; i < hits; i++)
          sim.schedule(Q_CAST + Q_TRAVEL + i * step, () => {
            if (!sim.target.targetable) return;
            const raw = i === 0 ? qFirst(sim.sheet) : qNext(rank, sim.sheet);
            sim.deal(hit(ID, 'Q', 'Q · Radiant Barrage', 'magic', raw, ['ability', 'aoe']));
            landed++;
          });
        sim.schedule(Q_CAST + Q_TRAVEL + Q_SPREAD, () => {
          if (landed > 0) sim.setCooldownRemaining('Q', Math.max(0, sim.cooldownRemaining('Q') - byLevel(0.5, 1, sim.level)));
        });
      },
      describe(rank, sheet) {
        const n = rankValue(Q_COUNT, rank);
        return [
          `${n} explosions: ${fmt(qFirst(sheet))} + ${n - 1} × ${fmt(qNext(rank, sheet), 1)} = ${fmt(qFirst(sheet) + (n - 1) * qNext(rank, sheet))} magic`,
        ];
      },
    },
    // "A nova destroys enemy projectiles and returns each as a bolt (35–75 (+10% AP) the first,
    // 5–25 (+5% AP) the others, up to 7); shields Mel for 50–210 (+50% AP) for 2 s."
    W: {
      slot: 'W',
      name: 'Rebuttal',
      icon: kitIcon('Mel', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => {
          const n = wBoltsOf(ctx);
          const ap = ctx.sheet.total.ap;
          return { magic: n > 0 ? rankValue(W_FIRST, rank) + W_FIRST_AP * ap + (n - 1) * (rankValue(W_NEXT, rank) + W_NEXT_AP * ap) : 0 };
        },
        hits: (_rank, ctx) => wBoltsOf(ctx),
        restore: (rank, ctx) => [{ type: 'shield', amount: wShield(rank, ctx.sheet), inEhp: ctx.opt<boolean>('wShield') }],
      },
      cast(sim, rank) {
        shield(sim, 'Mel', 'W', 'W · Rebuttal', wShield(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'wShield') });
        const bolts = Math.max(0, Math.min(W_MAX_BOLTS, Math.round(sim.opt<number>(ID, 'wBolts'))));
        if (bolts <= 0) return;
        sim.schedule(W_BOLTS_AT, () => {
          for (let i = 0; i < bolts && sim.target.targetable; i++) {
            const raw =
              i === 0 ? rankValue(W_FIRST, rank) + W_FIRST_AP * sim.sheet.total.ap : rankValue(W_NEXT, rank) + W_NEXT_AP * sim.sheet.total.ap;
            sim.deal(hit(ID, 'W', 'W · Rebuttal', 'magic', raw));
          }
        });
      },
      describe(rank, sheet) {
        const ap = sheet.total.ap;
        return [
          `Shield: ${fmt(wShield(rank, sheet))} for 2 s`,
          `Reflected bolts: ${fmt(rankValue(W_FIRST, rank) + W_FIRST_AP * ap)} first, ${fmt(rankValue(W_NEXT, rank) + W_NEXT_AP * ap, 1)} each other (max 7)`,
        ];
      },
    },
    // "An orb deals 60–240 (+70% AP) magic damage and roots for 0.8–2.2 s (longer with distance);
    // its field deals 16–64 (+8% AP) magic damage per second, ticking every 0.125 s."
    E: {
      slot: 'E',
      name: 'Solar Snare',
      icon: kitIcon('Mel', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx) => {
          const ticks = Math.max(0, Math.floor(ctx.opt<number>('eFieldTime') / E_TICK + 1e-9));
          return [
            { source: 'E · Solar Snare', magic: eOrb(rank, ctx.sheet), aoe: true },
            { source: 'E · Solar Snare field', magic: ticks * eTick(rank, ctx.sheet), aoe: true },
          ];
        },
        hits: (_rank, ctx) => 1 + Math.max(0, Math.floor(ctx.opt<number>('eFieldTime') / E_TICK + 1e-9)),
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        const impact = E_CAST + E_TRAVEL;
        sim.schedule(impact, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Solar Snare', 'magic', eOrb(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('root', (rankValue(E_ROOT_MIN, rank) + rankValue(E_ROOT_MAX, rank)) / 2);
        });
        const ticks = Math.max(0, Math.floor(sim.opt<number>(ID, 'eFieldTime') / E_TICK + 1e-9));
        if (ticks > 0)
          dot(
            sim,
            { source: 'E · Solar Snare field', effectId: ID, type: 'magic', raw: eTick(rank, sim.sheet), slot: 'E', tags: ['ability', 'aoe', 'dot'] },
            ticks,
            E_TICK,
            impact + E_TICK,
          );
      },
      describe(rank, sheet) {
        return [
          `Orb: ${fmt(eOrb(rank, sheet))} magic, root ${rankValue(E_ROOT_MIN, rank)}–${rankValue(E_ROOT_MAX, rank)} s`,
          `Field: ${fmt(eTick(rank, sheet) / E_TICK)} magic per second (8 ticks)`,
        ];
      },
    },
    // "Mel strikes every enemy with Overwhelm for 125/200/275 (+30% AP) plus 4/7/10 (+4% AP) per
    // stack. Passive: Overwhelm stores 10/20/30 more, +1/2/3 per stack." Needs a target with Overwhelm.
    R: {
      slot: 'R',
      name: 'Golden Eclipse',
      icon: kitIcon('Mel', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        // Grows with the Overwhelm stacks on the target: hits so far in a combo, about 5 s of hits in a rotation.
        damage: (rank, ctx, w) => {
          const t = w.castTimes?.R?.[0];
          let stacks = (hitsOf(w) / w.duration) * P_DURATION;
          if (t !== undefined) {
            // Every instance before it: attacks, their Searing Brilliance projectiles (3 per cast), bolts and field ticks.
            const before = (k: 'Q' | 'W' | 'E') => (w.castTimes?.[k] ?? []).filter((x) => x < t).length;
            const ticks = Math.max(0, Math.floor(ctx.opt<number>('eFieldTime') / E_TICK + 1e-9));
            const autos = (w.autoTimes ?? []).filter((a) => a < t).length;
            const casts = before('Q') + before('W') + before('E');
            stacks = autos + Math.min(P_MAX * autos, P_PER_CAST * casts) + before('Q') * qHitsOf(ctx.rank('Q') || 1, ctx) + before('W') * wBoltsOf(ctx) + before('E') * (1 + ticks);
          }
          return { magic: rFlat(rank, ctx.sheet) + stacks * rStack(rank, ctx.sheet) };
        },
      },
      canCast: (sim) => sim.target.getStacks(OVERWHELM) > 0,
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          const stacks = sim.target.getStacks(OVERWHELM);
          sim.deal(hit(ID, 'R', 'R · Golden Eclipse', 'magic', rFlat(rank, sim.sheet) + stacks * rStack(rank, sim.sheet)));
        });
      },
      describe(rank, sheet) {
        return [`Magic: ${fmt(rFlat(rank, sheet))} + ${fmt(rStack(rank, sheet), 1)} per Overwhelm stack`];
      },
    },
  },
};
