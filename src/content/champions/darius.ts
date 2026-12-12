/**
 * Darius — numbers from CommunityDragon game data (reference/kits/Darius.json, 16.24),
 * mechanics from the League Wiki.
 */
import { critFactor } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type Modifier, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon, missingHealth } from './shared';

const ID = 'kit:Darius';
const HEMO = 'darius.hemo';
const MIGHT = 'darius.might';

const P_MAX = 5;
const P_DURATION = 5 + 1e-6; // (epsilon: the 4th tick lands exactly at expiry)
const P_TICK = 1.25; // wiki: 4 ticks over 5 s (game data says 1.26 s per tick)
const P_TICKS = 4;
const P_BAD = 0.25;
const MIGHT_DURATION = 5;

// Game data cooldown; DDragon and the wiki list 9/7.75/6.5/5.25/4.
const Q_CD = [9, 7.75, 6.5, 5.25, 4]; // Data Dragon + wiki (the game data base cooldown field reads 9–5)
const Q_BASE = [50, 80, 110, 140, 170];
const Q_AD = [1, 1.1, 1.2, 1.3, 1.4];
const Q_HANDLE = 0.35;
const Q_WINDUP = 0.75;

const W_CD = 5;
const W_RATIO = [1.4, 1.45, 1.5, 1.55, 1.6]; // the whole empowered attack, × AD
const W_WINDOW = 4;

const E_CD = [26, 23.5, 21, 18.5, 16];
const E_ARPEN = [20, 25, 30, 35, 40];
const E_CAST = 0.25;

const R_BASE = [125, 250, 375];
const R_BAD = 0.75;
const R_PER_STACK = 0.2;
const R_CD = [120, 100, 80];
const R_CAST = 0.3667;

/** Noxian Might bonus AD: 30 at level 1, +5 per level to 10, +10 to 13, +25 to 18 (230). */
export const mightAD = (level: number) => {
  const l = Math.min(18, Math.max(1, level));
  return 30 + 5 * Math.min(l - 1, 9) + 10 * Math.max(0, Math.min(l, 13) - 10) + 25 * Math.max(0, l - 13);
};
const mightMods = (level: number): Modifier[] => [{ stat: 'ad', op: 'add', value: mightAD(level), kind: 'buff', source: 'Noxian Might' }];

/** Hemorrhage damage per stack over its 5 s: 13–30 (by level) + 25% bonus AD. */
export const bleedPerStack = (s: StatSheet) => byLevel(13, 30, s.level) + P_BAD * bonus(s, 'ad');

const qBlade = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + rankValue(Q_AD, rank) * s.total.ad;
const rBase = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_BAD * bonus(s, 'ad');

/**
 * `steady`: the simulation starts mid-combat (analytical long-run DPS): the target is assumed
 * at 5 Hemorrhage stacks with Noxian Might up, and the bleed is a periodic 5-stack tick.
 * Otherwise stacks build from hits and the bleed ticks every 1.25 s while stacks remain.
 */
const dState = simState((sim) => ({ steady: sim.t > 0, ticking: false, wPending: false, wCastAt: -1 }));

function bleedTick(sim: SimApi) {
  const st = sim.state(dState);
  const n = sim.target.getStacks(HEMO);
  if (n <= 0) {
    st.ticking = false;
    return;
  }
  sim.deal(hit(ID, 'P', 'P · Hemorrhage', 'physical', (n * bleedPerStack(sim.sheet)) / P_TICKS, ['dot']));
  sim.schedule(P_TICK, () => bleedTick(sim), 'dot');
}

/** One Hemorrhage application (attacks and damaging abilities); 5 stacks grant Noxian Might. */
function applyHemo(sim: SimApi) {
  const st = sim.state(dState);
  if (st.steady || sim.hasBuff(MIGHT)) sim.target.setStacks(HEMO, P_MAX, P_DURATION);
  else sim.target.addStacks(HEMO, 1, P_MAX, P_DURATION);
  if (sim.target.getStacks(HEMO) >= P_MAX && !sim.hasBuff(MIGHT)) sim.setBuff(MIGHT, mightMods(sim.level), MIGHT_DURATION);
  if (!st.steady && !st.ticking) {
    st.ticking = true;
    sim.schedule(P_TICK, () => bleedTick(sim), 'dot');
  }
}

/** Hits applying Hemorrhage: attacks, Decimate's blade, Noxian Guillotine. */
const hemoHits = (ctx: AnalyticContext, w: AnalyticWindow) =>
  w.autos + (ctx.opt<boolean>('qBlade') ? (w.castsBySlot.Q ?? 0) : 0) + (w.castsBySlot.R ?? 0);
/**
 * Stacks and Noxian Might: a rotation keeps 5 stacks; Might (5 s) starts after the hit that
 * triggers it and again on the first hit after it ends, so of the hits in a Might cycle all but
 * that one are empowered: 5r / (5r + 1) at r hits per second. A combo builds them hit by hit.
 */
function hemo(ctx: AnalyticContext, w: AnalyticWindow) {
  const n = hemoHits(ctx, w);
  if (!w.fresh) {
    const r = n / w.duration;
    const might = r > 0 ? (MIGHT_DURATION * r) / (MIGHT_DURATION * r + 1) : 0;
    return { stacks: P_MAX, might, bleedSeconds: w.duration, rStacks: P_MAX, rMight: might, mightTicks: 0, stackTicks: 0 };
  }
  if (!(n > 0) || !w.castTimes) return { stacks: 0, might: 0, bleedSeconds: 0, rStacks: 0, rMight: 0, mightTicks: 0, stackTicks: 0 };
  // Along the combo: each hit adds a stack (5 during Might); the fifth starts Might (5 s). The
  // bleed ticks every 1.25 s from the first hit until 5 s after the last, at the stacks then.
  const ev: { t: number; r: boolean }[] = (w.autoTimes ?? []).map((t) => ({ t, r: false }));
  if (ctx.opt<boolean>('qBlade')) for (const t of w.castTimes.Q ?? []) ev.push({ t: t + Q_WINDUP, r: false });
  for (const t of w.castTimes.R ?? []) ev.push({ t: t + R_CAST, r: true });
  ev.sort((a, b) => a.t - b.t);
  let stacks = 0;
  let mightUntil = -Infinity;
  let rStacks = 0;
  let rMight = 0;
  let rs = 0;
  let hits = 0;
  let mightHits = 0;
  const after: [number, number][] = [];
  for (const e of ev) {
    if (e.r) {
      rStacks += stacks;
      rMight += e.t <= mightUntil ? 1 : 0;
      rs++;
    } else {
      hits++;
      if (e.t <= mightUntil) mightHits++;
    }
    if (e.t <= mightUntil) stacks = P_MAX;
    else {
      stacks = Math.min(P_MAX, stacks + 1);
      if (stacks >= P_MAX) {
        mightUntil = e.t + MIGHT_DURATION;
      }
    }
    after.push([e.t, stacks]);
  }
  const last = ev[ev.length - 1].t;
  let stackTicks = 0;
  let mightTicks = 0;
  for (let t = ev[0].t + P_TICK; t <= last + P_DURATION; t += P_TICK) {
    let n = 0;
    for (const [at, k] of after) if (at <= t) n = k;
    stackTicks += n;
    if (t <= mightUntil && t >= mightUntil - MIGHT_DURATION) mightTicks += n;
  }
  return {
    stacks: P_MAX,
    // The share of attacks and Decimates under Might (what the averaged AD mostly scales).
    might: hits ? mightHits / hits : 0,
    bleedSeconds: (stackTicks * P_TICK) / P_MAX,
    mightTicks,
    stackTicks,
    rStacks: rs ? rStacks / rs : 0,
    rMight: rs ? rMight / rs : 0,
  };
}

const effect: Effect = {
  id: ID,
  name: 'Darius',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const h = hemo(ctx, w);
      // In a combo, ticks under Noxian Might scale with its AD (the sheet has its average).
      const might = w.fresh ? (P_BAD * mightAD(ctx.level) * (h.mightTicks - h.might * h.stackTicks)) / P_TICKS : 0;
      return [{ source: 'P · Hemorrhage', physical: (h.bleedSeconds / P_TICK) * ((h.stacks * bleedPerStack(ctx.sheet)) / P_TICKS) + might }];
    },
    stats: (ctx, w) => {
      const m = hemo(ctx, w).might;
      return m > 0 ? [{ stat: 'ad', op: 'add', value: mightAD(ctx.level) * m, kind: 'buff', source: 'Noxian Might' }] : [];
    },
  },
  options: [
    {
      id: 'qBlade',
      label: 'Decimate (Q) hits with the blade (outer ring)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'The handle (inner ring) deals 35% damage and applies no Hemorrhage stack.',
    },
  ],
  notes: [
    'Noxian Might is not refreshed while active; it triggers again on the next hit after it ends.',
    'Long-run analytical DPS assumes 5 Hemorrhage stacks and Noxian Might at all times.',
    'Hemorrhage ticks every 1.25 s from its first application, not per stack.',
  ],
  modifiers(ctx) {
    const rank = ctx.rank('E');
    if (rank <= 0) return [];
    const pen = rankValue(E_ARPEN, rank);
    // Percentage penetration stacks multiplicatively (see Terminus in items/marksman.ts).
    return [
      {
        stat: 'armorPenPct',
        op: 'add',
        stage: 3,
        kind: 'kit',
        source: 'Apprehend',
        value: pen,
      },
    ];
  },
  hooks: {
    init(sim) {
      if (!sim.state(dState).steady) return;
      sim.target.setStacks(HEMO, P_MAX, Infinity);
      sim.setBuff(MIGHT, mightMods(sim.level), Infinity);
    },
    onAttack(sim, h) {
      const st = sim.state(dState);
      if (st.wPending && h.basic) {
        st.wPending = false;
        sim.restartCooldown('W'); // cooldown starts after the empowered attack (wiki)
        h.basic.multiplier = rankValue(W_RATIO, sim.rank('W'));
        h.basic.source = 'W · Crippling Strike';
        h.basic.spell = true; // also spell damage: triggers spell effects (wiki)
        sim.applyCC('slow', 1);
      }
      // After this hit's damage: Noxian Might from this stack helps the next hits.
      sim.schedule(0, () => applyHemo(sim));
    },
    periodic: {
      interval: P_TICK,
      fn(sim) {
        if (!sim.state(dState).steady) return;
        sim.deal(hit(ID, 'P', 'P · Hemorrhage', 'physical', (P_MAX * bleedPerStack(sim.sheet)) / P_TICKS, ['dot']));
      },
    },
  },
};

export const darius: ChampionKit = {
  key: 'Darius',
  effect,
  passive: {
    name: 'Hemorrhage',
    icon: kitIcon('Darius', 'P'),
    describe(sheet, level) {
      return [
        `Bleed: ${fmt(bleedPerStack(sheet))} physical per stack over 5 s (up to 5 stacks)`,
        `Noxian Might at 5 stacks: +${fmt(mightAD(level))} AD for 5 s, hits apply 5 stacks`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'AA', 'W', 'AA', 'Q', 'AA', 'AA', 'R'],
  defaultPriority: ['R', 'W', 'Q', 'AA'],
  abilities: {
    // "After a 0.75 s wind-up, Darius swings his axe, dealing 50–170 (+100–140% AD) physical
    // damage with the blade (35% with the handle). Blade hits apply Hemorrhage."
    Q: {
      slot: 'Q',
      name: 'Decimate',
      icon: kitIcon('Darius', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_WINDUP,
      analytic: {
        damage: (rank, ctx) => ({ physical: qBlade(rank, ctx.sheet) * (ctx.opt<boolean>('qBlade') ? 1 : Q_HANDLE) }),
        aoe: true,
        cycleExtra: () => Q_WINDUP,
        restore: (_rank, ctx) =>
          ctx.opt<boolean>('qBlade') ? [{ type: 'heal', amount: 0.17 * Math.max(0, 1 - ctx.setting<number>('selfHealthPct') / 100) * ctx.sheet.total.health }] : [],
      },
      cast(sim, rank) {
        sim.schedule(Q_WINDUP, () => {
          sim.restartCooldown('Q'); // cooldown starts post-effect (wiki)
          if (!sim.target.targetable) return;
          const blade = sim.opt<boolean>(ID, 'qBlade');
          const raw = qBlade(rank, sim.sheet) * (blade ? 1 : Q_HANDLE);
          sim.deal(hit(ID, 'Q', 'Q · Decimate', 'physical', raw, ['ability', 'aoe']));
          if (blade) applyHemo(sim);
          if (blade) heal(sim, 'Darius', 'Q', 'Q · Decimate', 0.17 * missingHealth(sim));
        });
      },
      describe(rank, sheet) {
        const b = qBlade(rank, sheet);
        return [`Physical damage: ${fmt(b)} (blade), ${fmt(b * Q_HANDLE)} (handle)`];
      },
    },
    // "Darius's next attack within 4 s deals 140–160% AD physical damage and slows by 90% for
    // 1 s. Resets the attack timer."
    W: {
      slot: 'W',
      name: 'Crippling Strike',
      icon: kitIcon('Darius', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: {
        // The empowered attack's extra damage; the cooldown starts after it.
        damage: (rank, ctx) => ({ physical: (rankValue(W_RATIO, rank) - 1) * ctx.sheet.total.ad * critFactor(ctx.sheet) }),
        resets: 1,
        cc: 1,
        cycleExtra: (_rank, ctx) => 0.25 / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        const st = sim.state(dState);
        const castAt = sim.t;
        st.wPending = true;
        st.wCastAt = castAt;
        sim.resetAttack();
        // If no attack follows within one attack period (combo without AA, analytical mode),
        // count the bonus damage anyway, as Garen's Decisive Strike does.
        sim.schedule(Math.min(W_WINDOW, 1 / attacksPerSecond(sim.sheet)), () => {
          if (!st.wPending || st.wCastAt !== castAt) return;
          st.wPending = false;
          sim.restartCooldown('W');
          if (!sim.target.targetable) return;
          const bonusRaw = (rankValue(W_RATIO, rank) - 1) * sim.sheet.total.ad;
          sim.deal(hit(ID, 'W', 'W · Crippling Strike', 'physical', bonusRaw, ['basic', 'ability']));
          sim.applyCC('slow', 1);
        });
      },
      describe(rank, sheet) {
        return [`Next attack: ${fmt(rankValue(W_RATIO, rank) * sheet.total.ad)} physical (${fmt(rankValue(W_RATIO, rank) * 100)}% AD), resets the attack timer`];
      },
    },
    // "Passive: physical damage ignores 20–40% armor. Active: pulls enemies in a cone and
    // slows them by 40% for 1 s."
    E: {
      slot: 'E',
      name: 'Apprehend',
      icon: kitIcon('Darius', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: () => ({}), hits: 0, cc: 2, immobilize: 1 },
      cast(sim) {
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          // A pull is a displacement (airborne): closest CC kind is a short knock-up.
          sim.applyCC('knockup', 0.25);
          sim.applyCC('slow', 1);
        });
      },
      describe(rank) {
        return [`Passive: ${fmt(rankValue(E_ARPEN, rank))}% armor penetration`];
      },
    },
    // "Leaps to an enemy champion, dealing 125–375 (+75% bonus AD) true damage, increased by
    // 20% per Hemorrhage stack (up to double at 5 stacks)."
    R: {
      slot: 'R',
      name: 'Noxian Guillotine',
      icon: kitIcon('Darius', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        // At the stacks then; Noxian Might's AD if up then (the sheet has its average).
        damage: (rank, ctx, w) => {
          const h = hemo(ctx, w);
          const base = rBase(rank, ctx.sheet) + R_BAD * (h.rMight - h.might) * mightAD(ctx.level);
          return { true: base * (1 + R_PER_STACK * h.rStacks) };
        },
        dash: 1,
      },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          const stacks = sim.target.getStacks(HEMO);
          sim.deal(hit(ID, 'R', 'R · Noxian Guillotine', 'true', rBase(rank, sim.sheet) * (1 + R_PER_STACK * stacks)));
          applyHemo(sim);
        });
      },
      describe(rank, sheet) {
        const b = rBase(rank, sheet);
        return [`True damage: ${fmt(b)}, up to ${fmt(2 * b)} at 5 Hemorrhage stacks`];
      },
    },
  },
};
