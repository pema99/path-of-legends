/**
 * Aurelion Sol — values from CommunityDragon game data (reference/kits/AurelionSol.json, 16.24),
 * mechanics from the League Wiki (V26.x).
 */
import { uptime } from '../../engine/analytic';
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:AurelionSol';

// Cosmic Creator
const Q_HP_PER_STACK = 0.00031; // QMaxHealthTrueDamagePerStack: 0.031% max health per Stardust
const EXECUTE_BASE = 0.05;
const EXECUTE_PER_STACK = 0.00026; // 2.6% per 100 Stardust

// Breath of Light
const Q_DPS = [45, 60, 75, 90, 105];
const Q_DPS_AP = 0.55;
const Q_BURST = [60, 70, 80, 90, 100];
const Q_BURST_AP = 0.3;
const Q_CD = 3; // post-effect: starts when the channel ends
const Q_CHANNEL = 3.25; // MaxChannelDuration; unlimited at rank 5 (9999) and while flying
const Q_TICK = 0.25; // the beam ticks every 0.125 s; summed in pairs here

// Astral Flight. Game data cooldown 22–16 (wiki: 22–14).
const W_CD = [22, 20, 18, 16, 14]; // Data Dragon + wiki
const W_CAST = 0.375; // FakeCastTime
const W_RANGE = 1500;
const W_DISTANCE_PER_STACK = 7.5;
const W_SPEED = 340; // + 100% movement speed
const W_Q_AMP = [0.08, 0.09, 0.1, 0.11, 0.12];

// Singularity
const E_DPS = [10, 16, 22, 28, 34];
const E_DPS_AP = [0.12, 0.13, 0.14, 0.15, 0.16];
const E_CD = 12;
const E_CAST = 0.2;
const E_DELAY = 0.5;
const E_DURATION = 5;
const E_TICK = 0.25;

// Falling Star / The Skies Descend
const R_BASE = [150, 250, 350];
const R_AP = 0.75;
const R_CD = [120, 110, 100];
const R_DELAY = 1.25;
const R2_DELAY = 2;
const R2_RATIO = 1.25;

const stardust = (sim: SimApi) => Math.max(0, Number(sim.opt<number>(ID, 'stardust')));

const qDps = (rank: number, sheet: StatSheet) => rankValue(Q_DPS, rank) + Q_DPS_AP * sheet.total.ap;
const qBurst = (rank: number, sheet: StatSheet) => rankValue(Q_BURST, rank) + Q_BURST_AP * sheet.total.ap;
const eDps = (rank: number, sheet: StatSheet) => rankValue(E_DPS, rank) + rankValue(E_DPS_AP, rank) * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AP * sheet.total.ap;
export const executeThreshold = (stacks: number) => EXECUTE_BASE + EXECUTE_PER_STACK * stacks;

const hasteFactor = (sim: SimApi) => 100 / (100 + sim.sheet.total.abilityHaste + sim.sheet.total.basicAbilityHaste);

/** Astral Flight in progress (Breath of Light cast during it is empowered and unlimited). */
const st = simState(() => ({ flyingUntil: -1 }));
const flying = (sim: SimApi) => sim.t <= sim.state(st).flyingUntil + 1e-9;

/** Breath of Light channel length for this cast. */
function qChannel(rank: number, sim?: SimApi) {
  const wanted = sim ? Math.max(0.25, Number(sim.opt<number>(ID, 'qChannel'))) : Q_CHANNEL;
  return rank >= 5 || (sim && flying(sim)) ? wanted : Math.min(Q_CHANNEL, wanted);
}

const dust = (ctx: AnalyticContext) => Math.max(0, Number(ctx.opt<number>('stardust')));
const qChannelOf = (rank: number, ctx: AnalyticContext) => {
  const wanted = Math.max(0.25, Number(ctx.opt<number>('qChannel')));
  return rank >= 5 ? wanted : Math.min(Q_CHANNEL, wanted);
};
/** Astral Flight's duration: its distance at 340 + movement speed. */
const flightTime = (ctx: AnalyticContext) => {
  const s = ctx.sheet.total;
  return W_CAST + (W_RANGE + W_DISTANCE_PER_STACK * dust(ctx)) / (W_SPEED + s.moveSpeed * (1 + s.moveSpeedPct / 100));
};
const eInside = (ctx: AnalyticContext) => Math.min(E_DURATION, Math.max(0, Number(ctx.opt<number>('eSeconds'))));

const effect: Effect = {
  id: ID,
  name: 'Aurelion Sol',
  kind: 'kit',
  analytic: {
    late: true,
    // Singularity's execute: the last few % of the target's health while it is inside.
    damage: (ctx, w) => {
      const rank = ctx.rank('E');
      if (rank <= 0 || !ctx.opt<boolean>('eExecute') || !(w.castsBySlot.E ?? 0)) return {};
      const thr = executeThreshold(dust(ctx));
      if (w.fresh) return ctx.targetHpEnd <= thr ? [{ source: 'E · Execute', true: ctx.targetHpEnd * ctx.target.maxHealth }] : {};
      const up = uptime(w.castsBySlot.E ?? 0, w, eInside(ctx));
      return [{ source: 'E · Execute', true: (thr * ctx.dealt * up) / Math.max(1e-9, 1 - thr) }];
    },
  },
  options: [
    {
      id: 'stardust',
      label: 'Stardust stacks',
      type: 'number',
      default: 50,
      min: 0,
      max: 1000,
      step: 5,
      affects: ['damage'],
      help: 'Breath of Light bursts: +0.031% max health each. Singularity execute: +2.6% per 100.',
    },
    {
      id: 'qChannel',
      label: 'Breath of Light channel time (s)',
      type: 'number',
      default: 3.25,
      min: 0.25,
      max: 10,
      step: 0.25,
      affects: ['damage'],
      help: 'Capped at 3.25 s except at rank 5 or during Astral Flight. A burst lands every full second.',
    },
    {
      id: 'eSeconds',
      label: 'Seconds the target stays in Singularity',
      type: 'number',
      default: 3,
      min: 0,
      max: 5,
      step: 0.25,
      affects: ['damage'],
    },
    {
      id: 'eExecute',
      label: 'Singularity executes (target dragged to the center)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'skies',
      label: 'Ultimate is The Skies Descend (75 Stardust gathered)',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: '25% more damage, knock-up instead of stun, 2 s delay. Its shockwave misses the target the star hit.',
    },
  ],
  notes: [
    'Breath of Light locks out attacks and other abilities for its whole channel.',
    'Singularity’s execute can trigger at any tick while the target is inside.',
  ],
};

export const aurelionSol: ChampionKit = {
  key: 'AurelionSol',
  effect,
  passive: {
    name: 'Cosmic Creator',
    icon: kitIcon('AurelionSol', 'P'),
    describe() {
      return ['Stardust from damaging champions empowers every ability (set the stack count in options).'];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'R', 'Q', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'AA'],
  abilities: {
    /**
     * Breath of Light: channel up to 3.25 s (unlimited at rank 5), 45–105 (+55% AP) magic damage
     * per second to the first enemy hit. Each full second on the same target: burst of 60–100
     * (+30% AP) + 0.031% per Stardust of max health magic damage. Cooldown 3 s after the channel.
     */
    Q: {
      slot: 'Q',
      name: 'Breath of Light',
      icon: kitIcon('AurelionSol', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD + Q_CHANNEL,
      lockout: (rank, _sheet, sim) => qChannel(rank, sim),
      analytic: {
        // The beam (amplified during Astral Flight) and a burst every full second.
        damage: (rank, ctx, w) => {
          const c = qChannelOf(rank, ctx);
          const amp = 1 + rankValue(W_Q_AMP, rank) * uptime(w.castsBySlot.W ?? 0, w, flightTime(ctx));
          return [
            { source: 'Q · Breath of Light', magic: c * qDps(rank, ctx.sheet) * amp },
            { source: 'Q · Burst', magic: Math.floor(c + 1e-9) * (qBurst(rank, ctx.sheet) + Q_HP_PER_STACK * dust(ctx) * ctx.target.maxHealth) },
          ];
        },
        hits: (rank, ctx) => qChannelOf(rank, ctx) / Q_TICK + Math.floor(qChannelOf(rank, ctx)),
        lockout: (rank, ctx) => qChannelOf(rank, ctx),
        period: (rank, ctx) => qChannelOf(rank, ctx) + (Q_CD * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste),
      },
      cast(sim, rank) {
        const channel = qChannel(rank, sim);
        const amp = flying(sim) ? 1 + rankValue(W_Q_AMP, rank) : 1;
        // Cooldown starts when the channel ends.
        sim.setCooldownRemaining('Q', channel + Q_CD * hasteFactor(sim));
        const ticks = Math.round(channel / Q_TICK);
        for (let i = 1; i <= ticks; i++)
          sim.schedule(i * Q_TICK, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'Q', 'Q · Breath of Light', 'magic', qDps(rank, sim.sheet) * Q_TICK * amp));
          }, 'hit');
        for (let s = 1; s <= Math.floor(channel + 1e-9); s++)
          sim.schedule(s, () => {
            if (!sim.target.targetable) return;
            const raw = qBurst(rank, sim.sheet) + Q_HP_PER_STACK * stardust(sim) * sim.target.maxHp;
            sim.deal(hit(ID, 'Q', 'Q · Burst', 'magic', raw)); // Astral Flight amplifies the beam, not the bursts
          });
      },
      describe(rank, sheet) {
        return [
          `Magic damage per second: ${fmt(qDps(rank, sheet))}; channel ${rank >= 5 ? 'unlimited' : '3.25 s'}`,
          `Burst each second on the same target: ${fmt(qBurst(rank, sheet))} + 0.031% max health per Stardust`,
        ];
      },
    },
    /**
     * Astral Flight: fly 1500 (+7.5 per Stardust) units. Breath of Light cast while flying has
     * no cooldown or channel limit and deals 8–12% more damage.
     */
    W: {
      slot: 'W',
      name: 'Astral Flight',
      icon: kitIcon('AurelionSol', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: () => ({}), hits: 0, dash: 1 },
      cast(sim) {
        const ms = sim.sheet.total.moveSpeed * (1 + sim.sheet.total.moveSpeedPct / 100);
        const distance = W_RANGE + W_DISTANCE_PER_STACK * stardust(sim);
        sim.state(st).flyingUntil = sim.t + W_CAST + distance / (W_SPEED + ms);
        sim.dash();
      },
      describe(rank) {
        return [`Flight: Breath of Light deals ${fmt(rankValue(W_Q_AMP, rank) * 100)}% more damage, no channel limit.`];
      },
    },
    /**
     * Singularity: a black hole for 5 s (after 0.5 s) dealing 10–34 (+12–16% AP) magic damage
     * per second; enemies in its center below 5% (+2.6% per 100 Stardust) max health are executed.
     */
    E: {
      slot: 'E',
      name: 'Singularity',
      icon: kitIcon('AurelionSol', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: Math.round(eInside(ctx) / E_TICK) * eDps(rank, ctx.sheet) * E_TICK }),
        hits: (_rank, ctx) => Math.round(eInside(ctx) / E_TICK),
        aoe: true,
      },
      cast(sim, rank) {
        const inside = Math.min(E_DURATION, Math.max(0, Number(sim.opt<number>(ID, 'eSeconds'))));
        const ticks = Math.round(inside / E_TICK);
        const execute = sim.opt<boolean>(ID, 'eExecute');
        for (let i = 1; i <= ticks; i++)
          sim.schedule(E_CAST + E_DELAY + i * E_TICK, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'E', 'E · Singularity', 'magic', eDps(rank, sim.sheet) * E_TICK, ['ability', 'aoe', 'dot']));
            const t = sim.target;
            if (execute && t.hp > 0 && t.hp <= executeThreshold(stardust(sim)) * t.maxHp)
              sim.deal(hit(ID, 'E', 'E · Execute', 'true', t.hp));
          }, 'dot');
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(eDps(rank, sheet))} per second for up to 5 s (${fmt(eDps(rank, sheet) * E_DURATION)} total)`,
          'Executes below 5% (+2.6% per 100 Stardust) max health in the center.',
        ];
      },
    },
    /**
     * Falling Star: after 1.25 s, 150/250/350 (+75% AP) magic damage and a 1 s stun. The Skies
     * Descend (every 75 Stardust): after 2 s, 125% damage and a 1 s knock-up; its shockwave
     * doesn't hit enemies the star hit.
     */
    R: {
      slot: 'R',
      name: 'Falling Star',
      icon: kitIcon('AurelionSol', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) * (ctx.opt<boolean>('skies') ? R2_RATIO : 1) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        const skies = sim.opt<boolean>(ID, 'skies');
        sim.schedule(skies ? R2_DELAY : R_DELAY, () => {
          if (!sim.target.targetable) return;
          const raw = rDamage(rank, sim.sheet) * (skies ? R2_RATIO : 1);
          sim.deal(hit(ID, 'R', skies ? 'R · The Skies Descend' : 'R · Falling Star', 'magic', raw, ['ability', 'aoe']));
          sim.applyCC(skies ? 'knockup' : 'stun', 1);
        });
      },
      describe(rank, sheet) {
        return [
          `Falling Star: ${fmt(rDamage(rank, sheet))} magic, 1 s stun`,
          `The Skies Descend: ${fmt(rDamage(rank, sheet) * R2_RATIO)} magic, 1 s knock-up`,
        ];
      },
    },
  },
};
