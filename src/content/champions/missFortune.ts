/**
 * Miss Fortune — numbers from CommunityDragon game data (reference/kits/MissFortune.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { attacksPerSecond, simState, totalCritDamage, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { dot, hit, kitIcon } from './shared';

const ID = 'kit:MissFortune';

// Love Tap: 50% AD, +10% at levels 4, 7, 9, 11, 13 (game data levelBreakpoints)
const P_BREAKPOINTS = [4, 7, 9, 11, 13];
const P_W_REFUND = 2; // seconds off Strut, scaled by haste (game data: × cooldownMultiplier)

// Double Up
const Q_CD = [7, 6, 5, 4, 3];
const Q_CAST = 0.25;
const Q_TRAVEL = 0.35; // ~500 units at 1400
const Q_BOUNCE_TRAVEL = 0.15;
const Q_BASE = [20, 45, 70, 95, 120];
const Q_AD = 1;
const Q_AP = 0.35;
const Q_BOUNCE_CRIT = 0.5; // BounceCriticalMod: the bounce crits for 1 + 50% × (crit damage − 1)

// Strut
const W_CD = 12;
const W_AS = [40, 55, 70, 85, 100];
const W_DURATION = 4;
const W_BUFF = 'missFortune.strut';

// Make It Rain
const E_CD = [18, 17, 16, 15, 14];
const E_CAST = 0.25;
const E_DELAY = 0.25; // CastDelay before the first wave
const E_PER_SECOND = [45, 60, 75, 90, 105];
const E_AP = 0.6;
const E_TICKS = 8; // 4 per second for 2 s
const E_INTERVAL = 0.25;

// Bullet Time
const R_CD = [120, 110, 100];
const R_CHANNEL = 3;
const R_WAVES = [14, 16, 18];
const R_BASE = [20, 30, 40];
const R_AD = 0.6; // tADRatio: total AD
const R_AP = 0.25;
const R_CRIT = 0.45; // CritDamageMultiplier: waves crit for 1 + 45% × (crit damage − 1)
const R_FIRST = 0.066; // wiki: first wave at 0.066 s, last at 2.904 s
const R_LAST = 2.904;

export const loveTapRatio = (level: number) => 0.5 + 0.1 * P_BREAKPOINTS.filter((l) => level >= l).length;
const loveTap = (sheet: StatSheet) => loveTapRatio(sheet.level) * sheet.total.ad;
const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AD * sheet.total.ad + Q_AP * sheet.total.ap;
const eTick = (rank: number, sheet: StatSheet) => ((rankValue(E_PER_SECOND, rank) + E_AP * sheet.total.ap) * E_INTERVAL);
const rWave = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AD * sheet.total.ad + R_AP * sheet.total.ap;
const bounceCrit = (sheet: StatSheet) => 1 + Q_BOUNCE_CRIT * (totalCritDamage(sheet) - 1);
const rCrit = (sheet: StatSheet) => 1 + R_CRIT * (totalCritDamage(sheet) - 1);

/** Is the target unmarked (Love Tap ready)? */
const st = simState(() => ({ marked: false }));

const rSeconds = (sim?: SimApi) => (sim ? Math.max(0, Math.min(R_CHANNEL, sim.opt<number>(ID, 'rSeconds'))) : R_CHANNEL);

/** Times of the Bullet Time waves, spread evenly from the first to the last. */
const waveTimes = (rank: number) => {
  const n = rankValue(R_WAVES, rank);
  return Array.from({ length: n }, (_, i) => R_FIRST + ((R_LAST - R_FIRST) * i) / (n - 1));
};

const qMode = (ctx: AnalyticContext) => ctx.opt<string>('qMode');
/** Love Taps: every attack ('always'), else the first and the first after each bouncing Double Up. */
const loveTaps = (ctx: AnalyticContext, w: AnalyticWindow) => {
  if (ctx.opt<string>('loveTap') === 'always') return w.autos;
  const resets = qMode(ctx) === 'direct' ? 0 : (w.castsBySlot.Q ?? 0);
  return Math.min(w.autos, resets + (w.fresh ? 1 : 0));
};
const rWavesOf = (rank: number, ctx: AnalyticContext) => {
  const until = Math.max(0, Math.min(R_CHANNEL, ctx.opt<number>('rSeconds')));
  return waveTimes(rank).filter((t) => t <= until + 1e-9).length;
};
const haste = (ctx: AnalyticContext, base: number) => (base * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);

const effect: Effect = {
  id: ID,
  name: 'Miss Fortune',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'P · Love Tap', physical: loveTaps(ctx, w) * loveTap(ctx.sheet) }],
    stats: (ctx, w) => {
      const r = ctx.rank('W');
      const up = r > 0 ? uptime(w.castsBySlot.W ?? 0, w, W_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * rankValue(W_AS, r), kind: 'buff', source: 'Strut' }] : [];
    },
  },
  options: [
    {
      id: 'loveTap',
      label: 'Love Tap procs',
      type: 'select',
      default: 'first',
      choices: [
        { value: 'first', label: 'First hit on the target (one target)' },
        { value: 'always', label: 'Every hit (switching targets, optimistic)' },
      ],
      affects: ['damage'],
      help: 'Love Tap needs a target Miss Fortune did not hit last.',
    },
    {
      id: 'qMode',
      label: 'Double Up',
      type: 'select',
      default: 'direct',
      choices: [
        { value: 'direct', label: 'Shot at the champion' },
        { value: 'bounce', label: 'Bounce off a minion onto the champion' },
        { value: 'bounceKill', label: 'Bounce after killing the minion (always crits)' },
      ],
      affects: ['damage'],
      help: 'The bounce can crit (50% crit effectiveness) and always crits if the first shot kills.',
    },
    {
      id: 'eTicks',
      label: 'Make It Rain waves that hit',
      type: 'number',
      default: E_TICKS,
      min: 0,
      max: E_TICKS,
      step: 1,
      affects: ['damage'],
    },
    {
      id: 'rSeconds',
      label: 'Bullet Time channel on the target (seconds)',
      type: 'number',
      default: 2,
      min: 0,
      max: R_CHANNEL,
      step: 0.25,
      affects: ['damage'],
      help: 'Waves that hit before the target leaves the cone (full channel: 3 s).',
    },
  ],
  notes: ['Bullet Time ends when the target leaves the cone (Miss Fortune can act again then).'],
  hooks: {
    onAttack(sim, h) {
      // Basic attacks and both Double Up shots can Love Tap.
      const s = sim.state(st);
      if (s.marked && sim.opt<string>(ID, 'loveTap') !== 'always') return;
      s.marked = true;
      h.addOnHit(hit(ID, 'P', 'P · Love Tap', 'physical', loveTap(sim.sheet), ['proc']));
      if (sim.rank('W') > 0) {
        const t = sim.sheet.total;
        const refund = (P_W_REFUND * 100) / (100 + t.abilityHaste + t.basicAbilityHaste);
        sim.setCooldownRemaining('W', Math.max(0, sim.cooldownRemaining('W') - refund));
      }
    },
  },
};

export const missFortune: ChampionKit = {
  key: 'MissFortune',
  effect,
  passive: {
    name: 'Love Tap',
    icon: kitIcon('MissFortune', 'P'),
    describe(sheet) {
      return [
        `First hit on a new target: +${fmt(loveTap(sheet))} physical (${fmt(loveTapRatio(sheet.level) * 100)}% AD); takes 2 s off Strut.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['W', 'AA', 'Q', 'AA', 'E', 'R'],
  defaultPriority: ['R', 'W', 'Q', 'E', 'AA'],
  abilities: {
    // "Fires a shot dealing 20–120 (+100% AD) (+35% AP) physical damage, then bounces to an enemy
    // behind for the same damage. Both apply on-hit and Love Tap. The bounce can crit (reduced
    // crit damage) and always crits if the first shot kills."
    Q: {
      slot: 'Q',
      name: 'Double Up',
      icon: kitIcon('MissFortune', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => {
          const mode = qMode(ctx);
          const s = ctx.sheet;
          if (mode === 'direct') return { physical: qDamage(rank, s) };
          const c = Math.min(1, s.total.critChance / 100);
          const crit = mode === 'bounceKill' ? bounceCrit(s) : 1 + c * (bounceCrit(s) - 1);
          return [{ source: 'Q · Double Up (bounce)', physical: qDamage(rank, s) * crit }];
        },
        attacks: 1,
      },
      cast(sim, rank) {
        const mode = sim.opt<string>(ID, 'qMode');
        if (mode === 'direct') {
          sim.schedule(Q_CAST + Q_TRAVEL, () => {
            if (!sim.target.targetable) return;
            sim.strike(hit(ID, 'Q', 'Q · Double Up', 'physical', qDamage(rank, sim.sheet)), { isAttack: false });
          });
          return;
        }
        // The first shot hits a minion: the champion is no longer Miss Fortune's last target.
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          sim.state(st).marked = false;
        });
        sim.schedule(Q_CAST + Q_TRAVEL + Q_BOUNCE_TRAVEL, () => {
          if (!sim.target.targetable) return;
          const crit = mode === 'bounceKill' ? bounceCrit(sim.sheet) : sim.critMultiplier(bounceCrit(sim.sheet));
          sim.strike(hit(ID, 'Q', 'Q · Double Up (bounce)', 'physical', qDamage(rank, sim.sheet) * crit), { isAttack: false });
        });
      },
      describe(rank, sheet) {
        return [
          `Physical: ${fmt(qDamage(rank, sheet))} per shot; the bounce crits for ${fmt(qDamage(rank, sheet) * bounceCrit(sheet))}`,
        ];
      },
    },
    // "Passive: bonus movement speed. Active: +40–100% attack speed for 4 s. Love Tap reduces the
    // remaining cooldown by 2 s."
    W: {
      slot: 'W',
      name: 'Strut',
      icon: kitIcon('MissFortune', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        // Each Love Tap takes 2 s off it.
        period: (_rank, ctx, cd) => {
          const taps = ctx.opt<string>('loveTap') === 'always' ? attacksPerSecond(ctx.sheet) : ctx.rank('Q') > 0 && qMode(ctx) !== 'direct' ? 1 / haste(ctx, rankValue(Q_CD, ctx.rank('Q'))) : 0;
          return cd / (1 + P_W_REFUND * taps);
        },
      },
      cast(sim, rank) {
        sim.setBuff(W_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(W_AS, rank), kind: 'buff', source: 'Strut' }], W_DURATION);
      },
      describe(rank) {
        return [`+${rankValue(W_AS, rank)}% attack speed for 4 s`];
      },
    },
    // "Rains bullets over an area for 2 s: 8 waves dealing 90–210 (+120% AP) magic damage in total."
    E: {
      slot: 'E',
      name: 'Make It Rain',
      icon: kitIcon('MissFortune', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: Math.max(0, Math.min(E_TICKS, Math.round(ctx.opt<number>('eTicks')))) * eTick(rank, ctx.sheet) }),
        aoe: true,
        hits: (_rank, ctx) => Math.max(0, Math.min(E_TICKS, Math.round(ctx.opt<number>('eTicks')))),
        cc: 1,
      },
      cast(sim, rank) {
        const ticks = Math.max(0, Math.min(E_TICKS, Math.round(sim.opt<number>(ID, 'eTicks'))));
        sim.schedule(E_CAST + E_DELAY, () => {
          if (sim.target.targetable) sim.applyCC('slow', 2);
        });
        dot(
          sim,
          { source: 'E · Make It Rain', effectId: ID, type: 'magic', raw: eTick(rank, sim.sheet), slot: 'E', tags: ['ability', 'aoe', 'dot'] },
          ticks,
          E_INTERVAL,
          E_CAST + E_DELAY,
        );
      },
      describe(rank, sheet) {
        return [`Magic: ${fmt(E_TICKS * eTick(rank, sheet))} over 2 s (8 waves of ${fmt(eTick(rank, sheet), 1)})`];
      },
    },
    // "Channels for 3 s, firing 14/16/18 waves of 20/30/40 (+60% AD) (+25% AP) physical damage.
    // Waves can crit for 45% crit effectiveness."
    R: {
      slot: 'R',
      name: 'Bullet Time',
      icon: kitIcon('MissFortune', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: (_rank, _sheet, sim) => Math.max(R_FIRST, rSeconds(sim)),
      analytic: {
        damage: (rank, ctx) => {
          const c = Math.min(1, ctx.sheet.total.critChance / 100);
          return { physical: rWavesOf(rank, ctx) * rWave(rank, ctx.sheet) * (1 + c * (rCrit(ctx.sheet) - 1)) };
        },
        aoe: true,
        hits: (rank, ctx) => rWavesOf(rank, ctx),
        lockout: (_rank, ctx) => Math.max(R_FIRST, Math.max(0, Math.min(R_CHANNEL, ctx.opt<number>('rSeconds')))),
      },
      cast(sim, rank) {
        const until = rSeconds(sim);
        for (const t of waveTimes(rank)) {
          if (t > until + 1e-9) break;
          sim.schedule(t, () => {
            if (!sim.target.targetable) return;
            const raw = rWave(rank, sim.sheet) * sim.critMultiplier(rCrit(sim.sheet));
            sim.deal(hit(ID, 'R', 'R · Bullet Time', 'physical', raw, ['ability', 'aoe']));
          });
        }
      },
      describe(rank, sheet) {
        const n = rankValue(R_WAVES, rank);
        return [`${n} waves × ${fmt(rWave(rank, sheet))} physical = ${fmt(n * rWave(rank, sheet))} over 3 s (before crits)`];
      },
    },
  },
};
