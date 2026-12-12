/**
 * Vex — numbers from CommunityDragon game data (reference/kits/Vex.json, 16.24), mechanics from
 * the League Wiki (V26.13).
 */
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Vex';

// Doom 'n Gloom
const GLOOM = 'vex.gloom';
const GLOOM_DURATION = 6;
const GLOOM_AP = 0.25;
const GLOOM_DOOM_REFUND = 0.25; // GloomCDChamp: fraction of Doom's cooldown
/** Doom's static cooldown: 25 / 22 / 19 / 16 s at levels 1 / 6 / 11 / 16 (DoomCD). */
export const doomCooldown = (level: number) => 25 - 3 * [6, 11, 16].filter((l) => level >= l).length;
/** Doom's fear: 0.75 / 1 / 1.25 / 1.5 s at levels 1 / 6 / 9 / 13 (FearDuration). */
export const doomFear = (level: number) => 0.75 + 0.25 * [6, 9, 13].filter((l) => level >= l).length;
/**
 * Gloom detonation: 40–150 by level (+25% AP). Game data GloomProcCalc is a linear
 * interpolation 40 → 150; the wiki lists 40–162.94.
 */
export const gloomDamage = (sheet: StatSheet) => byLevel(40, 150, sheet.level) + GLOOM_AP * sheet.total.ap;

// Mistral Bolt
const Q_BASE = [70, 115, 160, 205, 250];
const Q_CD = [8, 7, 6, 5, 4];
const Q_CAST = 0.15; // wiki
const Q_TRAVEL = 0.75; // 500 units at 600, then 3200 units/s: ~0.75 s to a target ~750 units away

// Personal Space
const W_BASE = [80, 120, 160, 200, 240];
const W_SHIELD = [50, 75, 100, 125, 150];
const W_CD = [16, 15, 14, 13, 12];
const W_CAST = 0.25;

// Looming Darkness
const E_BASE = [50, 70, 90, 110, 130];
const E_AP = [0.4, 0.45, 0.5, 0.55, 0.6];
const E_CD = 12; // Data Dragon and wiki (V26.13); game data base cooldown still says 13
const E_CAST = 0.25;
const E_TRAVEL = 0.45; // ~600 units at 1300 units/s

// Shadow Surge
const R_BASE = [75, 125, 175];
const R_RECAST = [150, 250, 350];
const R_CD = [140, 120, 100];
const R_CAST = 0.25;
const R_TRAVEL = 0.6; // ~1000 units at 1600 units/s
const R_MARK = 4;
const R_DASH = 0.35; // dash at 2200 units/s; attacks and abilities disabled for its first 0.25 s

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.7 * s.total.ap;
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + 0.3 * s.total.ap;
const wShield = (rank: number, s: StatSheet) => rankValue(W_SHIELD, rank) + 0.75 * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + rankValue(E_AP, rank) * s.total.ap;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + 0.2 * s.total.ap;
const r2Damage = (rank: number, s: StatSheet) => rankValue(R_RECAST, rank) + 0.5 * s.total.ap;

/** Doom readiness (static cooldown, ready at fight start) and whether Shadow Surge marked the target. */
const st = simState(() => ({ doomReadyAt: 0, rHit: false, rHitAt: -1 }));

/** A basic ability was cast: consume Doom if it is ready. Returns whether this cast is empowered. */
function consumeDoom(sim: SimApi) {
  const s = sim.state(st);
  if (sim.t + 1e-9 < s.doomReadyAt) return false;
  s.doomReadyAt = sim.t + doomCooldown(sim.level); // starts when the ability is cast
  return true;
}

/** A Q or W hit (or basic attack) on a Gloom-marked target detonates the mark. */
function detonateGloom(sim: SimApi) {
  if (!sim.target.hasDebuff(GLOOM)) return undefined;
  sim.target.setDebuff(GLOOM, -1);
  const s = sim.state(st);
  s.doomReadyAt = Math.max(sim.t, s.doomReadyAt - GLOOM_DOOM_REFUND * doomCooldown(sim.level));
  return hit(ID, 'P', "P · Doom 'n Gloom", 'magic', gloomDamage(sim.sheet));
}

/** Damage from a basic ability, then Doom's fear and Gloom's detonation. */
function abilityHit(sim: SimApi, dmg: () => void, doom: boolean, detonates: boolean) {
  if (!sim.target.targetable) return;
  dmg();
  if (doom) sim.applyCC('fear', doomFear(sim.level));
  if (detonates) {
    const g = detonateGloom(sim);
    if (g) sim.deal(g);
  }
}

/**
 * Doom 'n Gloom: Looming Darkness applies Gloom (6 s); the next attack or Mistral Bolt / Personal
 * Space hit detonates it. Doom fears with the next ability (ready at the start), its cooldown cut
 * by a quarter per detonation. Followed along a combo.
 */
function gloom(ctx: AnalyticContext, w: AnalyticWindow) {
  const cd = doomCooldown(ctx.level);
  if (!w.castTimes) {
    const e = w.castsBySlot.E ?? 0;
    const casts = (w.castsBySlot.Q ?? 0) + (w.castsBySlot.W ?? 0) + e;
    return { detonations: e, dooms: Math.min(casts, (w.duration / cd) * (1 + GLOOM_DOOM_REFUND * cd * e / Math.max(1e-9, w.duration))) };
  }
  const ev: { t: number; s: string; hit: number }[] = (w.autoTimes ?? []).map((t) => ({ t, s: 'AA', hit: t }));
  for (const t of w.castTimes.Q ?? []) ev.push({ t, s: 'Q', hit: t + Q_CAST + Q_TRAVEL });
  for (const t of w.castTimes.W ?? []) ev.push({ t, s: 'W', hit: t + W_CAST });
  for (const t of w.castTimes.E ?? []) ev.push({ t, s: 'E', hit: t + E_CAST + E_TRAVEL });
  let doomReady = 0;
  let dooms = 0;
  for (const e of [...ev].sort((a, b) => a.t - b.t))
    if (e.s !== 'AA' && e.t >= doomReady) {
      dooms++;
      doomReady = e.t + cd;
    }
  let until = ctx.opt<boolean>('gloomStart') ? GLOOM_DURATION : -1;
  let detonations = 0;
  for (const e of ev.sort((a, b) => a.hit - b.hit)) {
    if (e.s === 'E') until = e.hit + GLOOM_DURATION;
    else if (e.hit <= until) {
      detonations++;
      until = -1;
    }
  }
  return { detonations, dooms };
}

const effect: Effect = {
  id: ID,
  name: 'Vex',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: "P · Doom 'n Gloom", magic: gloom(ctx, w).detonations * gloomDamage(ctx.sheet) }],
    adjust: (ctx, w) => {
      const n = gloom(ctx, w).dooms;
      w.cc += n;
      w.immobilizes += n;
    },
  },
  options: [
    {
      id: 'gloomStart',
      label: 'Target dashed in: Gloom-marked at fight start',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'Enemies that dash or blink near Vex are marked with Gloom. Looming Darkness (E) also marks.',
    },
    {
      id: 'wShield',
      label: 'Personal Space shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Only Looming Darkness (and the fight-start option) apply Gloom; dashes during the fight are not counted.',
    'Shadow Surge’s takedown reset is not modelled.',
  ],
  hooks: {
    init(sim) {
      if (sim.opt<boolean>(ID, 'gloomStart')) sim.target.setDebuff(GLOOM, GLOOM_DURATION);
    },
    onAttack(sim, h) {
      const g = detonateGloom(sim);
      if (g) h.addOnHit(g);
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('wShield') || rank <= 0) return undefined;
    const shield = wShield(rank, ctx.sheet);
    return { shield, describe: () => [`Personal Space: ${fmt(shield)} shield`] };
  },
};

export const vex: ChampionKit = {
  key: 'Vex',
  effect,
  passive: {
    name: "Doom 'n Gloom",
    icon: kitIcon('Vex', 'P'),
    describe(sheet, level) {
      return [
        `Doom (every ${doomCooldown(level)} s): next basic ability fears for ${fmt(doomFear(level), 2)} s`,
        `Gloom detonation: ${fmt(gloomDamage(sheet))} magic, refunds 25% of Doom's cooldown`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // R, dash in with the recast, E marks with Gloom, Q detonates it, W.
  defaultCombo: ['R', 'R', 'E', 'Q', 'W', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'W', 'AA'],
  abilities: {
    // "Launch a mist wave that deals 70–250 (+70% AP) magic damage. After 500 units it
    // accelerates and narrows."
    Q: {
      slot: 'Q',
      name: 'Mistral Bolt',
      icon: kitIcon('Vex', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }) },
      cast(sim, rank) {
        const doom = consumeDoom(sim);
        sim.schedule(Q_CAST + Q_TRAVEL, () =>
          abilityHit(sim, () => sim.deal(hit(ID, 'Q', 'Q · Mistral Bolt', 'magic', qDamage(rank, sim.sheet))), doom, true),
        );
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // "Shield 50–150 (+75% AP) for 2.5 s; nearby enemies take 80–240 (+30% AP) magic damage."
    W: {
      slot: 'W',
      name: 'Personal Space',
      icon: kitIcon('Vex', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }),
        aoe: true,
        restore: (rank, ctx) => [{ type: 'shield', amount: wShield(rank, ctx.sheet), inEhp: ctx.opt<boolean>('wShield') }],
      },
      cast(sim, rank) {
        const doom = consumeDoom(sim);
        sim.schedule(W_CAST, () => shield(sim, 'Vex', 'W', 'W · Personal Space', wShield(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'wShield') }));
        sim.schedule(W_CAST, () =>
          abilityHit(
            sim,
            () => sim.deal(hit(ID, 'W', 'W · Personal Space', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe'])),
            doom,
            true,
          ),
        );
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}; shield ${fmt(wShield(rank, sheet))} for 2.5 s`];
      },
    },
    // "A shadow explodes at the target area: 50–130 (+40–60% AP) magic damage, slows, and marks
    // enemies with Gloom. It applies Gloom but cannot detonate it."
    E: {
      slot: 'E',
      name: 'Looming Darkness',
      icon: kitIcon('Vex', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        const doom = consumeDoom(sim);
        sim.schedule(E_CAST + E_TRAVEL, () =>
          abilityHit(
            sim,
            () => {
              sim.deal(hit(ID, 'E', 'E · Looming Darkness', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
              sim.applyCC('slow', 2);
              sim.target.setDebuff(GLOOM, GLOOM_DURATION);
            },
            doom,
            false,
          ),
        );
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}; applies Gloom`];
      },
    },
    // "A shadow deals 75–175 (+20% AP) magic damage to the first champion hit and marks it for
    // 4 s. Recast: dash to it, dealing 150–350 (+50% AP) magic damage."
    R: {
      slot: 'R',
      name: 'Shadow Surge',
      icon: kitIcon('Vex', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'R · Shadow Surge', magic: rDamage(rank, ctx.sheet) },
          { source: 'R · Shadow Surge (recast)', magic: r2Damage(rank, ctx.sheet) },
        ],
        hits: 2,
        dash: 1,
      },
      cast(sim, rank) {
        const s = sim.state(st);
        s.rHit = true; // until the missile misses
        s.rHitAt = sim.t + R_CAST + R_TRAVEL;
        sim.schedule(R_CAST + R_TRAVEL, () => {
          if (!sim.target.targetable) {
            s.rHit = false;
            return;
          }
          sim.deal(hit(ID, 'R', 'R · Shadow Surge', 'magic', rDamage(rank, sim.sheet)));
        });
      },
      recast: {
        window: R_CAST + R_TRAVEL + R_MARK,
        canRecast: (sim) => sim.state(st).rHit,
        // Pressed before the mark lands, the dash waits for it.
        lockout: (_rank, _sheet, sim) => (sim ? Math.max(0, sim.state(st).rHitAt - sim.t) : 0) + R_DASH,
        cast(sim, rank) {
          const s = sim.state(st);
          sim.schedule(Math.max(0, s.rHitAt - sim.t), () => {
            if (!s.rHit) return;
            s.rHit = false;
            sim.dash();
            sim.schedule(R_DASH, () => {
              if (!sim.target.targetable) return;
              sim.deal(hit(ID, 'R', 'R · Shadow Surge (recast)', 'magic', r2Damage(rank, sim.sheet)));
            });
          });
        },
      },
      describe(rank, sheet) {
        return [
          `Missile: ${fmt(rDamage(rank, sheet))} magic; recast dash: ${fmt(r2Damage(rank, sheet))} magic`,
        ];
      },
    },
  },
};
