/**
 * Yunara — numbers from CommunityDragon game data (reference/kits/Yunara.json, 16.24),
 * mechanics from the League Wiki (V26.20).
 */
import { attacksPerSecond, bonus, simState, totalCritDamage, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Yunara';

// Vow of the First Lands: crits deal 10% (+10% per 100 AP) of their damage as bonus magic damage.
const P_BASE = 0.1;
const P_AP = 0.001;

// Cultivation of Spirit
const Q_ONHIT = [3, 8, 13, 18, 23]; // passive on-hit; the active adds the same again
const Q_AS = [20, 30, 40, 50, 60];
const Q_DURATION = 5;
const Q_STACKS = 8; // Unleash stacks needed
const Q_STACKS_CHAMPION = 2;
const Q_STACK_DURATION = 6;
const Q_STACK_DECAY = 0.5;
const Q_BUFF = 'yunara.q';

// Arc of Judgment / Arc of Ruin
const W_BASE = [55, 95, 135, 175, 215];
const W_CD = 10;
const W_LINGER = 0.15; // per 0.25 s tick: 60% of the initial damage per second (DPS_Modifier)
const W_LINGER_TICK = 0.25;
const W_TRAVEL = 0.3; // ≈ 650 units at 2150 speed
const RW_BASE = [160, 320, 480];

// Kanmei's Steps / Untouchable Shadow
const E_CD = 9;
const RE_DASH_SPEED = [1350, 1500, 1650];
const RE_DASH_RANGE = 450;

// Transcend One's Self
const R_CD = [100, 90, 80];
const R_DURATION = 15;
const R_W_CDR = 0.8;

/** Cast time between base and min, linear in bonus attack speed up to 100%. */
const castTime = (base: number, min: number, s?: StatSheet) =>
  base - (base - min) * Math.min(1, Math.max(0, s?.total.attackSpeed ?? 0) / 100);

export const passiveRatio = (s: StatSheet) => P_BASE + P_AP * s.total.ap;
const qOnHit = (rank: number, s: StatSheet) => rankValue(Q_ONHIT, rank) + 0.2 * s.total.ap;
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + 0.85 * bonus(s, 'ad') + 0.5 * s.total.ap;
const rwDamage = (rRank: number, s: StatSheet) => rankValue(RW_BASE, rRank) + 1.2 * bonus(s, 'ad') + 0.75 * s.total.ap;

const st = simState((sim) => ({
  stacks: Math.max(0, Math.min(Q_STACKS, Math.round(sim.opt<number>(ID, 'qStartStacks')))),
  stacksAt: 0,
  qUntil: -1,
  rUntil: -1,
}));

/** Unleash stacks now: they last 6 s after the last gain, then expire one every 0.5 s. */
function unleash(sim: SimApi) {
  const s = sim.state(st);
  const idle = sim.t - s.stacksAt - Q_STACK_DURATION;
  return idle <= 0 ? s.stacks : Math.max(0, s.stacks - Math.floor(idle / Q_STACK_DECAY) - 1);
}

const qActive = (sim: SimApi) => sim.t <= sim.state(st).qUntil + 1e-9;
const transcendent = (sim?: SimApi) => !!sim && sim.t <= sim.state(st).rUntil + 1e-9;

function startQ(sim: SimApi, until: number) {
  const s = sim.state(st);
  s.qUntil = Math.max(s.qUntil, until);
  s.stacks = 0;
  s.stacksAt = sim.t;
  const as = rankValue(Q_AS, Math.max(1, sim.rank('Q')));
  sim.setBuff(Q_BUFF, [{ stat: 'attackSpeed', op: 'add', value: as, kind: 'buff', source: 'Cultivation of Spirit' }], s.qUntil - sim.t);
}

/** Transcendence starts or ends: Arc's remaining cooldown −80%, Kanmei's Steps reset. */
function transcendSwap(sim: SimApi) {
  sim.setCooldownRemaining('W', sim.cooldownRemaining('W') * (1 - R_W_CDR));
  sim.setCooldownRemaining('E', 0);
}

/**
 * Cultivation of Spirit active (doubled on-hit, attack speed): 5 s once 8 stacks (2 per attack)
 * build, and through Transcendence. Along a combo, the share of attacks during it.
 */
function qActiveShare(ctx: AnalyticContext, w: AnalyticWindow) {
  if (ctx.rank('Q') <= 0) return 0;
  const rDur = ctx.rank('R') > 0 ? Math.min(1, ((w.castsBySlot.R ?? 0) * R_DURATION) / Math.max(1e-9, w.duration)) : 0;
  if (!w.castTimes) {
    const aps = Math.max(0.1, w.autos / Math.max(1e-9, w.duration));
    const cycle = Q_DURATION + Q_STACKS / Q_STACKS_CHAMPION / aps;
    return rDur + (1 - rDur) * (Q_DURATION / cycle);
  }
  const windows = [...(w.castTimes.Q ?? []).map((t) => [t, t + Q_DURATION]), ...(w.castTimes.R ?? []).map((t) => [t, t + R_DURATION])];
  const ts = w.autoTimes ?? [];
  return ts.length ? ts.filter((a) => windows.some(([s, e]) => a >= s && a <= e)).length / ts.length : 0;
}
const transcendShare = (w: AnalyticWindow) => {
  const ws = w.castTimes?.W;
  const rs = w.castTimes?.R ?? [];
  if (!ws) return Math.min(1, ((w.castsBySlot.R ?? 0) * R_DURATION) / Math.max(1e-9, w.duration));
  return ws.length ? ws.filter((t) => rs.some((r) => t >= r && t <= r + R_DURATION)).length / ws.length : 0;
};

const effect: Effect = {
  id: ID,
  name: 'Yunara',
  kind: 'kit',
  analytic: {
    // Vow of the First Lands: crits deal extra magic damage.
    damage: (ctx, w) => {
      const s = ctx.sheet;
      const c = Math.min(1, s.total.critChance / 100);
      const parts = [{ source: 'Passive · Vow of the First Lands', magic: w.autos * c * totalCritDamage(s) * s.total.ad * passiveRatio(s) }];
      const q = ctx.rank('Q');
      if (q > 0) parts.push({ source: 'Q · Cultivation of Spirit', magic: w.autos * qOnHit(q, s) * (1 + qActiveShare(ctx, w)), onHit: true } as never);
      return parts;
    },
    stats: (ctx, w) => {
      const q = ctx.rank('Q');
      const up = q > 0 ? qActiveShare(ctx, w) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * rankValue(Q_AS, q), kind: 'buff', source: 'Cultivation of Spirit' }] : [];
    },
  },
  options: [
    {
      id: 'qStartStacks',
      label: 'Cultivation of Spirit stacks at fight start (8 = ready)',
      type: 'number',
      default: Q_STACKS,
      min: 0,
      max: Q_STACKS,
      step: 1,
      affects: ['damage'],
      help: 'Attacks build Unleash stacks (2 per champion hit, 1 otherwise) while Cultivation is inactive.',
    },
    {
      id: 'wLingerTicks',
      label: 'Arc of Judgment linger ticks hitting the target (0–4)',
      type: 'number',
      default: 0,
      min: 0,
      max: 4,
      step: 1,
      affects: ['damage'],
      help: 'The bead lingers 1 s at max range, dealing 15% of its damage every 0.25 s to enemies inside.',
    },
  ],
  notes: [
    'Cultivation of Spirit’s spread attacks hit other enemies only (single target).',
    'Kanmei’s Steps outside Transcendence only grants movement speed (not cast).',
  ],
  hooks: {
    onAttack(sim, h) {
      const rank = sim.rank('Q');
      if (rank > 0) {
        const active = qActive(sim);
        const raw = qOnHit(rank, sim.sheet) * (active ? 2 : 1);
        h.addOnHit(hit(ID, 'Q', 'Q · Cultivation of Spirit', 'magic', raw, ['onHit']));
        if (!active) {
          const s = sim.state(st);
          s.stacks = Math.min(Q_STACKS, unleash(sim) + Q_STACKS_CHAMPION);
          s.stacksAt = sim.t;
        }
      }
      if (h.basic?.canCrit && h.basic.type === 'physical') {
        // Expected bonus magic damage: chance × crit damage × the attack's AD part × ratio.
        const c = Math.min(1, sim.sheet.total.critChance / 100);
        const raw = c * totalCritDamage(sim.sheet) * sim.sheet.total.ad * h.basic.multiplier * passiveRatio(sim.sheet);
        if (raw > 0) h.addOnHit(hit(ID, 'P', 'Passive · Vow of the First Lands', 'magic', raw, ['proc']));
      }
    },
  },
};

export const yunara: ChampionKit = {
  key: 'Yunara',
  effect,
  passive: {
    name: 'Vow of the First Lands',
    icon: kitIcon('Yunara', 'P'),
    describe(sheet) {
      return [`Critical strikes deal ${fmt(passiveRatio(sheet) * 100, 1)}% of their damage as bonus magic damage`];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['Q', 'AA', 'AA', 'W', 'AA', 'R', 'W', 'AA', 'E', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'AA'],
  abilities: {
    // "Passive: attacks deal 3–23 (+20% AP) bonus magic damage on-hit and build Unleash stacks.
    // Active (8 stacks): for 5 s, +20–60% attack speed, the on-hit again, and attacks spread to
    // nearby enemies. Resets the attack timer."
    Q: {
      slot: 'Q',
      name: 'Cultivation of Spirit',
      icon: kitIcon('Yunara', 'Q'),
      maxRank: 5,
      targetsEnemy: false, // a self-buff: its damage is on-hit
      cooldown: () => 0,
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        resets: 1,
        // Unleashed once 8 stacks build (2 per attack), for 5 s.
        period: (_rank, ctx, _cd, w) => {
          const aps = w && w.autos > 0 ? w.autos / w.duration : attacksPerSecond(ctx.sheet);
          return Q_DURATION + Q_STACKS / Q_STACKS_CHAMPION / aps;
        },
      },
      canCast: (sim) => !qActive(sim) && unleash(sim) >= Q_STACKS,
      cast(sim) {
        startQ(sim, sim.t + Q_DURATION);
        sim.resetAttack();
      },
      describe(rank, sheet) {
        return [
          `On-hit: ${fmt(qOnHit(rank, sheet))} magic (×2 while active)`,
          `Active: +${rankValue(Q_AS, rank)}% attack speed for 5 s; needs 8 stacks (2 per champion attack)`,
        ];
      },
    },
    // "Arc of Judgment: 55–215 (+85% bonus AD) (+50% AP) magic damage; the bead lingers 1 s dealing
    // 60% of it per second. Arc of Ruin (Transcendent): 160/320/480 (+120% bonus AD) (+75% AP)
    // magic damage, counts as ultimate damage." Cast time 0.45–0.225 (0.6–0.45) by bonus AS.
    W: {
      slot: 'W',
      name: 'Arc of Judgment',
      icon: kitIcon('Yunara', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: (_rank, sheet, sim) => (transcendent(sim) ? castTime(0.6, 0.45, sheet) : castTime(0.45, 0.225, sheet)),
      analytic: {
        // In Transcendence, Arc of Ruin.
        damage: (rank, ctx, w) => {
          const t = transcendShare(w);
          const d = wDamage(rank, ctx.sheet);
          const ticks = Math.max(0, Math.min(4, Math.round(ctx.opt<number>('wLingerTicks'))));
          return [
            { source: 'W · Arc of Judgment', magic: (1 - t) * d },
            { source: 'W · Arc of Judgment (linger)', magic: (1 - t) * ticks * W_LINGER * d },
            { source: 'R · Arc of Ruin', magic: t * rwDamage(Math.max(1, ctx.rank('R')), ctx.sheet) },
          ];
        },
        cc: 1,
      },
      cast(sim, rank) {
        if (transcendent(sim)) {
          sim.schedule(castTime(0.6, 0.45, sim.sheet), () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'R', 'R · Arc of Ruin', 'magic', rwDamage(sim.rank('R'), sim.sheet)));
            sim.applyCC('slow', 1);
          });
          return;
        }
        const ticks = Math.max(0, Math.min(4, Math.round(sim.opt<number>(ID, 'wLingerTicks'))));
        sim.schedule(castTime(0.45, 0.225, sim.sheet) + W_TRAVEL, () => {
          if (!sim.target.targetable) return;
          const d = wDamage(rank, sim.sheet);
          sim.deal(hit(ID, 'W', 'W · Arc of Judgment', 'magic', d));
          sim.applyCC('slow', 1.5);
          for (let i = 1; i <= ticks; i++)
            sim.schedule(i * W_LINGER_TICK, () => {
              if (sim.target.targetable) sim.deal(hit(ID, 'W', 'W · Arc of Judgment (linger)', 'magic', W_LINGER * d, ['ability', 'dot']));
            }, 'dot');
        });
      },
      describe(rank, sheet) {
        const d = wDamage(rank, sheet);
        return [
          `Magic damage: ${fmt(d)}; linger ${fmt(W_LINGER * d)} per 0.25 s tick (up to 4)`,
          `Arc of Ruin (R): ${fmt(rwDamage(3, sheet))} magic at R rank 3`,
        ];
      },
    },
    // "Kanmei's Steps: ghosted and 30–50% movement speed for 1.5 s. Untouchable Shadow
    // (Transcendent): dash; resets the attack timer."
    E: {
      slot: 'E',
      name: "Kanmei's Steps",
      icon: kitIcon('Yunara', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => E_CD,
      lockout: (_rank, _sheet, sim) => (transcendent(sim) ? RE_DASH_RANGE / rankValue(RE_DASH_SPEED, sim!.rank('R')) : 0),
      analytic: { damage: () => ({}), hits: 0, dash: 1 },
      canCast: (sim) => transcendent(sim),
      cast(sim) {
        if (!transcendent(sim)) return;
        sim.dash();
        sim.resetAttack();
      },
      describe(rank) {
        return [`Movement speed: ${30 + 5 * (rank - 1)}% for 1.5 s; Transcendent: a dash that resets the attack timer`];
      },
    },
    // "For 15 s: Cultivation of Spirit is active, Arc of Judgment becomes Arc of Ruin and Kanmei's
    // Steps becomes Untouchable Shadow. Arc's remaining cooldown is reduced by 80% and Kanmei's
    // Steps' reset on entering and exiting."
    R: {
      slot: 'R',
      name: "Transcend One's Self",
      icon: kitIcon('Yunara', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: (sim) => !transcendent(sim),
      cast(sim) {
        const s = sim.state(st);
        s.rUntil = sim.t + R_DURATION;
        if (sim.rank('Q') > 0) startQ(sim, s.rUntil);
        transcendSwap(sim);
        const until = s.rUntil;
        sim.schedule(R_DURATION, () => {
          if (s.rUntil !== until) return;
          transcendSwap(sim);
        });
      },
      describe(rank, sheet) {
        return [`15 s: Cultivation of Spirit active; Arc of Ruin deals ${fmt(rwDamage(rank, sheet))} magic`];
      },
    },
  },
};
