/**
 * Shyvana (2025 rework) — values from CommunityDragon game data (reference/kits/Shyvana.json,
 * 16.24), mechanics from the League Wiki.
 *
 * Dragon Fury: Dragon's Descent needs 100 Fury. In Human Form Shyvana generates 0.5/0.75/1 Fury
 * per second, and 1.25 per enemy hit by an attack or ability (once per cast). In Dragon Form
 * the passive generation stops, hits generate 3× as much, and Fury drains at 6.67 per second;
 * at 0 she returns to Human Form. Ultimate haste increases all Fury generation by 1% per point.
 *
 * Modeling: in Human Form, Fury lives in R's cooldown (time to 100 Fury from passive generation
 * alone, 200/133/100 s; R's haste scales it like ult haste scales generation), and hits refund
 * it. In Dragon Form, Fury is per-run state that drains lazily; R stays unavailable.
 *
 * Emberstrike casts empower the next attack; after each empowered attack it can be recast (once
 * in Human Form, twice in Dragon Form). The engine's single recast doesn't fit a third cast, so
 * the sequence is handled here with cooldown gates.
 */
import { critFactor, unfollowed } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type AttackHit, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { dot, heal, hit, kitIcon, shield } from './shared';

const ID = 'kit:Shyvana';
const DRAGON_BUFF = 'shyvana.dragon';

// Passive: Scalemail, 0.3 bonus armor and MR per stack.
const SCALE_PER_STACK = 0.3;

// Q: Emberstrike
const Q_BASE = [10, 15, 20, 25, 30];
const Q_AD = 1.1; // total AD
const Q_AP = 0.3;
const Q_TRUE_MULT = 1.5; // Dragon Form third cast: 150% as true damage
const Q_CD = [10, 9, 8, 7, 6];
const Q_ONHIT_PCT = 0.01; // + 1.1% per 100 bonus AD (game data 0.00011 × bonus AD)
const Q_ONHIT_PCT_BAD = 0.00011;
const Q_ONHIT_CDR = 0.5;
const Q_GATE = 1.5; // recast available 1.5 s after an empowered attack (or after the next attack)
const Q_WINDOW = 4;

// W: Inferno Aegis
const W_SHIELD = [60, 80, 100, 120, 140];
const W_SHIELD_BHP = 0.12;
const W_SHIELD_PER_CHAMP = 0.3;
const W_BASE = [80, 100, 120, 140, 160];
const W_AP = 0.65;
const W_CD = [13, 12.25, 11.5, 10.75, 10];
const W_RECAST_AFTER = 1;
const W_DURATION = 2.5;

// E: Molten Burst
const E_BASE = [50, 65, 80, 95, 110];
const E_AP = [0.6, 0.65, 0.7, 0.75, 0.8];
const E_PCT = 0.05;
const E_DRAGON = 1.25;
const E_CD = [12, 11, 10, 9, 8];
const E_CAST = 0.25; // game data, both forms (the wiki lists 0.3333 in Dragon Form)
const E_GROUND_LEVELS = [1, 11, 16];
const E_GROUND_DPS = [15, 20, 25];
const E_GROUND_AP = 0.05; // per second
const E_GROUND_DURATION = 2;
const E_GROUND_TICKS = 8; // 4 per second

// R: Dragon's Descent
const R_BASE = [150, 250, 350];
const R_AP = 1;
const R_HEALTH = [150, 250, 350];
const R_CAST = 0.25;
const R_FLIGHT = 0.5; // 0.15 s jump delay + flight (no dash speed in the data): approximation
const R_FEAR = 0.75;
const FURY_MAX = 100;
const FURY_RATE = [0.5, 0.75, 1]; // per second, Human Form only
const FURY_HIT = 1.25;
const FURY_DRAGON_MULT = 3;
const FURY_DRAIN = 6.66666;

const bAd = (s: StatSheet) => bonus(s, 'ad');
const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AD * s.total.ad + Q_AP * s.total.ap;
const qOnHitPct = (s: StatSheet) => Q_ONHIT_PCT + Q_ONHIT_PCT_BAD * bAd(s);
const wShield = (rank: number, bonusHp: number, champs: number) =>
  (rankValue(W_SHIELD, rank) + W_SHIELD_BHP * bonusHp) * (1 + W_SHIELD_PER_CHAMP * champs);
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + W_AP * s.total.ap;
const eDamage = (rank: number, s: StatSheet, maxHp: number) =>
  rankValue(E_BASE, rank) + rankValue(E_AP, rank) * s.total.ap + E_PCT * maxHp;
const groundDps = (level: number, s: StatSheet) =>
  E_GROUND_DPS[E_GROUND_LEVELS.filter((l) => level >= l).length - 1] + E_GROUND_AP * s.total.ap;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_AP * s.total.ap;
/** Fury generation multiplier from haste on R (1% per point). */
const furyMult = (s: StatSheet) => 1 + (s.total.abilityHaste + s.total.ultimateHaste) / 100;

const shyState = simState(() => ({
  dragon: false,
  /** Dragon Form Fury as of `furyAt` (Human Form Fury is R's cooldown). */
  fury: 0,
  furyAt: 0,
  revertId: 0,
  // Emberstrike sequence
  /** Casts used in the current sequence (0 = none). */
  stage: 0,
  /** The last cast's empowered attack hasn't landed yet. */
  pending: false,
  /** Waiting for the recast (after an empowered attack). */
  awaitingRecast: false,
  seq: 0,
  /** When Emberstrike's real cooldown ends (it runs during the sequence). */
  cdReadyAt: 0,
}));
type ShyState = ReturnType<typeof shyState.init>;

/** Apply Dragon Form's drain up to now; revert to Human Form if Fury ran out. */
function syncFury(sim: SimApi, st: ShyState) {
  if (!st.dragon) return;
  st.fury -= FURY_DRAIN * (sim.t - st.furyAt);
  st.furyAt = sim.t;
  if (st.fury > 1e-9) return;
  st.dragon = false;
  sim.clearBuff(DRAGON_BUFF);
  // Passive generation restarts from 0 Fury at the moment it ran out.
  const overshoot = -st.fury / FURY_DRAIN;
  st.fury = 0;
  const full = FURY_MAX / (rankValue(FURY_RATE, sim.rank('R')) * furyMult(sim.sheet));
  sim.setCooldownRemaining('R', full - overshoot);
}

/** Check for the end of Dragon Form when Fury would run out. */
function scheduleRevert(sim: SimApi, st: ShyState) {
  const id = ++st.revertId;
  sim.schedule(st.fury / FURY_DRAIN + 1e-6, () => {
    if (st.revertId === id) syncFury(sim, st);
  }, 'dot');
}

/** An attack or ability hit an enemy champion: generate Fury. */
function gainFury(sim: SimApi) {
  const rank = sim.rank('R');
  if (rank <= 0) return;
  const st = sim.state(shyState);
  syncFury(sim, st);
  if (st.dragon) {
    st.fury = Math.min(FURY_MAX, st.fury + FURY_HIT * FURY_DRAGON_MULT * furyMult(sim.sheet));
    scheduleRevert(sim, st);
  } else {
    // In seconds of passive generation (haste scales both alike).
    sim.setCooldownRemaining('R', sim.cooldownRemaining('R') - FURY_HIT / rankValue(FURY_RATE, rank));
  }
}

const isDragon = (sim: SimApi) => {
  const st = sim.state(shyState);
  syncFury(sim, st);
  return st.dragon;
};

/** Emberstrike sequence over (window expired or last cast used): its cooldown keeps running. */
function endSequence(sim: SimApi, st: ShyState) {
  st.stage = 0;
  st.awaitingRecast = false;
  st.pending = false;
  sim.setCooldownRemaining('Q', st.cdReadyAt - sim.t);
}

/** The empowered attack of cast `st.stage` lands (`attack` false: no attack came, dealt directly). */
function empoweredAttack(sim: SimApi, st: ShyState, attack?: NonNullable<AttackHit['basic']>) {
  const rank = sim.rank('Q');
  st.pending = false;
  const third = st.stage >= 3;
  const s = sim.sheet;
  const flat = rankValue(Q_BASE, rank) + Q_AP * s.total.ap;
  const source = third ? 'Q · Emberstrike (bite)' : 'Q · Emberstrike';
  if (attack) {
    // The empowered attack doesn't start the attack timer either (wiki: a double reset).
    sim.resetAttack();
    attack.multiplier = third ? Q_AD * Q_TRUE_MULT : Q_AD;
    attack.flat = third ? flat * Q_TRUE_MULT : flat;
    attack.type = third ? 'true' : 'physical';
    attack.canCrit = !third;
    attack.source = source;
  } else if (sim.target.targetable) {
    const raw = third ? qDamage(rank, s) * Q_TRUE_MULT : qDamage(rank, s) * sim.critMultiplier();
    sim.deal(hit(ID, 'Q', source, third ? 'true' : 'physical', raw, ['basic']));
    gainFury(sim);
  }
  // The cooldown restarts with each empowered attack.
  sim.setCooldown('Q', rankValue(Q_CD, rank));
  st.cdReadyAt = sim.t + sim.cooldownRemaining('Q');
  const casts = isDragon(sim) ? 3 : 2;
  if (st.stage >= casts) {
    endSequence(sim, st);
    return;
  }
  st.awaitingRecast = true;
  sim.setCooldownRemaining('Q', Q_GATE);
  const id = ++st.seq;
  sim.schedule(Q_GATE + Q_WINDOW, () => {
    if (st.seq === id && st.awaitingRecast) endSequence(sim, st);
  }, 'dot');
}

/** Inferno Aegis: the current shield (id), when it was cast, whether it has exploded. */
const wState = simState(() => ({ id: 0, castAt: -Infinity, exploded: true }));
type WState = ReturnType<typeof wState.init>;

function explode(sim: SimApi, rank: number, st: WState) {
  if (st.exploded) return;
  st.exploded = true;
  if (!sim.target.targetable) return;
  sim.deal(hit(ID, 'W', 'W · Inferno Aegis', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe']));
  gainFury(sim);
  // Heals 75–200 (+10% bonus AD) (+5% AP), up to doubled by missing health.
  const missing = 1 - sim.setting<number>('selfHealthPct') / 100;
  heal(sim, 'Shyvana', 'W', 'W · Inferno Aegis', (byLevel(75, 200, sim.level) + 0.1 * bonus(sim.sheet, 'ad') + 0.05 * sim.sheet.total.ap) * (1 + missing));
}

// ENGINE-GAP: RecastDef allows one recast, so Emberstrike's 2–3 casts are gated by hand; the
// analytical (expression) DPS therefore counts only one empowered attack per Emberstrike cooldown.
/**
 * Dragon Form: in a combo, from Dragon's Descent on; in a rotation, the share of time in it:
 * Fury drains at 6.67/s against 3.75 per hit (× Fury haste), and builds back in Human Form
 * (its rate, plus 1.25 s of cooldown per hit).
 */
function dragonShare(ctx: AnalyticContext, w: AnalyticWindow) {
  const r = ctx.rank('R');
  if (r <= 0) return 0;
  const rt = w.castTimes?.R?.[0];
  if (w.castTimes) return rt === undefined ? 0 : -1;
  const fm = furyMult(ctx.sheet);
  const hits = (w.autos + w.abilityHits) / Math.max(1e-9, w.duration);
  const drain = FURY_DRAIN - hits * FURY_HIT * FURY_DRAGON_MULT * fm;
  const td = drain > 0 ? FURY_MAX / drain : 1e9;
  const rate = rankValue(FURY_RATE, r);
  const th = FURY_MAX / (rate * fm) / (1 + (hits * FURY_HIT) / rate);
  return td / (td + th);
}
const dragonAt = (ctx: AnalyticContext, w: AnalyticWindow, t: number) => {
  const d = dragonShare(ctx, w);
  return d >= 0 ? d : t >= (w.castTimes?.R?.[0] ?? Infinity) + R_CAST ? 1 : 0;
};
/** Emberstrike presses: each empowers an attack; the third in Dragon Form bites (true damage). */
function strikes(ctx: AnalyticContext, w: AnalyticWindow) {
  const qs = w.castTimes?.Q;
  if (!qs) {
    const d = dragonShare(ctx, w);
    // A sequence: 2 strikes, or 3 with the bite.
    const per = 2 + d;
    return { bites: d / per, strikes: 2 / per };
  }
  let stage = 0;
  let last = -Infinity;
  let bites = 0;
  for (const t of qs) {
    const max = dragonAt(ctx, w, t) ? 3 : 2;
    if (stage >= max || t > last + Q_GATE + Q_WINDOW + 1 / attacksPerSecond(ctx.sheet)) stage = 0;
    stage++;
    last = t;
    if (stage === 3) bites++;
  }
  return { bites: bites / qs.length, strikes: (qs.length - bites) / qs.length };
}
/** Bites per window: attacks they replace. */
const bitesOf = (ctx: AnalyticContext, w: AnalyticWindow) => (ctx.rank('Q') > 0 ? strikes(ctx, w).bites * (w.castsBySlot.Q ?? 0) * (1 - unfollowed(w, 'Q')) : 0);

const effect: Effect = {
  id: ID,
  name: 'Shyvana',
  kind: 'kit',
  analytic: {
    // Bites replace attacks.
    autoAttack: (ctx, w) => ctx.sheet.total.ad * critFactor(ctx.sheet) * (w.autos > 0 ? Math.max(0, 1 - bitesOf(ctx, w) / w.autos) : 1),
    damage: (ctx, w) => (ctx.rank('Q') > 0 ? [{ source: 'Q · Emberstrike on-hit', magic: w.autos * qOnHitPct(ctx.sheet) * ctx.target.maxHealth, onHit: true }] : []),
    stats: (ctx, w) => {
      const r = ctx.rank('R');
      if (r <= 0) return [];
      const d = dragonShare(ctx, w);
      const rt = w.castTimes?.R?.[0];
      const up = d >= 0 ? d : rt === undefined ? 0 : Math.max(0, w.duration - rt - R_CAST) / Math.max(1e-9, w.duration);
      return up > 0 ? [{ stat: 'health', op: 'add', value: up * rankValue(R_HEALTH, r), kind: 'buff', source: 'Dragon Form' }] : [];
    },
  },
  options: [
    {
      id: 'startFury',
      label: 'Dragon Fury at fight start',
      type: 'number',
      default: FURY_MAX,
      min: 0,
      max: FURY_MAX,
      step: 5,
      affects: ['damage'],
      help: "Dragon's Descent needs 100 Fury.",
    },
    {
      id: 'scalemail',
      label: 'Scalemail stacks',
      type: 'number',
      default: 50,
      min: 0,
      max: 300,
      step: 1,
      affects: ['ehp'],
      help: '0.3 armor and MR each. 1 per large monster or large minion takedown, 3 per champion or epic monster.',
    },
    {
      id: 'dragonEhp',
      label: 'eHP in Dragon Form (bonus health)',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
    {
      id: 'wShieldChamps',
      label: 'Enemy champions near Inferno Aegis (shield +30% each; eHP)',
      type: 'number',
      default: 1,
      min: 0,
      max: 5,
      step: 1,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Emberstrike with no attack after it still deals its empowered attack (without on-hit effects).',
    "Dragon's Descent hits on landing, 0.75 s after the cast; Molten Burst hits at the end of its cast.",
    'Fury from hits counts only the target (in game, every enemy hit adds Fury).',
  ],
  modifiers(ctx) {
    const stacks = Math.max(0, ctx.opt<number>('scalemail'));
    if (!stacks) return [];
    return [
      { stat: 'armor', op: 'add', value: SCALE_PER_STACK * stacks, kind: 'kit', source: 'Scalemail' },
      { stat: 'mr', op: 'add', value: SCALE_PER_STACK * stacks, kind: 'kit', source: 'Scalemail' },
    ];
  },
  hooks: {
    init(sim) {
      // Mid-combat analytical runs (combatTime > 0) assume Fury is full.
      if (sim.combatTime > 0 || sim.rank('R') <= 0) return;
      const fury = Math.min(FURY_MAX, Math.max(0, sim.opt<number>(ID, 'startFury')));
      if (fury < FURY_MAX)
        sim.setCooldownRemaining('R', (FURY_MAX - fury) / (rankValue(FURY_RATE, sim.rank('R')) * furyMult(sim.sheet)));
    },
    onAttack(sim, h) {
      const rank = sim.rank('Q');
      if (rank > 0) {
        h.addOnHit(hit(ID, 'Q', 'Q · Emberstrike on-hit', 'magic', qOnHitPct(sim.sheet) * sim.target.maxHp, ['onHit']));
      }
      if (h.basic) {
        const st = sim.state(shyState);
        if (st.pending) empoweredAttack(sim, st, h.basic);
        else if (rank > 0) {
          if (st.awaitingRecast) {
            // A basic attack after the empowered one makes the recast available at once.
            sim.setCooldownRemaining('Q', 0);
            st.cdReadyAt -= Q_ONHIT_CDR;
          } else if (st.stage === 0) {
            sim.setCooldownRemaining('Q', sim.cooldownRemaining('Q') - Q_ONHIT_CDR);
          }
        }
      }
      gainFury(sim);
    },
  },
  defense(ctx) {
    const rr = ctx.rank('R');
    const wr = ctx.rank('W');
    const dragonHp = ctx.opt<boolean>('dragonEhp') && rr > 0 ? rankValue(R_HEALTH, rr) : 0;
    const champs = Math.max(0, ctx.opt<number>('wShieldChamps'));
    const shield = wr > 0 ? wShield(wr, bonus(ctx.sheet, 'health') + dragonHp, champs) : 0;
    if (!dragonHp && !shield) return undefined;
    return {
      shield,
      health: dragonHp,
      describe: () => [
        ...(dragonHp ? [`Dragon Form: +${fmt(dragonHp)} health`] : []),
        ...(shield ? [`Inferno Aegis: ${fmt(shield)} shield`] : []),
      ],
    };
  },
};

export const shyvana: ChampionKit = {
  key: 'Shyvana',
  effect,
  passive: {
    name: 'Scalemail',
    icon: kitIcon('Shyvana', 'P'),
    describe() {
      return ['Takedowns on champions, epic and large monsters grant Scalemail stacks: +0.3 armor and MR each.'];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // Dragon all-in: leap, shield, three Emberstrikes woven into attacks, fireball, detonate.
  defaultCombo: ['R', 'W', 'Q', 'AA', 'AA', 'W', 'Q', 'AA', 'E', 'AA', 'Q', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'AA', 'E'],
  abilities: {
    // Emberstrike: "Passive: basic attacks deal 1% (+1.1% per 100 bonus AD) of the target's max
    // health bonus magic damage on-hit and reduce Emberstrike's cooldown by 0.5 s. Active: resets
    // the attack timer; the next attack within 6 s deals 10–30 (+110% AD) (+30% AP) physical
    // damage (can crit). Recastable 1.5 s after (or right after the next attack) within 4 s; once
    // in Human Form, twice in Dragon Form: the third deals 150% as true damage." Cooldown restarts
    // with each empowered attack.
    Q: {
      slot: 'Q',
      name: 'Emberstrike',
      icon: kitIcon('Shyvana', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0,
      analytic: {
        // An empowered attack per press: 110% AD and bonus damage, the bite as true damage; with no attack after it, the whole strike.
        damage: (rank, ctx, w) => {
          const s = ctx.sheet;
          const k = strikes(ctx, w);
          const flat = rankValue(Q_BASE, rank) + Q_AP * s.total.ap;
          const alone = unfollowed(w, 'Q');
          const crit = critFactor(s);
          return [
            { source: 'Q · Emberstrike', physical: k.strikes * ((1 - alone) * ((Q_AD - 1) * s.total.ad + flat) * crit + alone * qDamage(rank, s) * crit), basic: true },
            { source: 'Q · Emberstrike (bite)', true: k.bites * Q_TRUE_MULT * qDamage(rank, s), basic: true },
          ];
        },
        // The cast resets the attack timer, and so does the empowered attack.
        resets: 2,
        // Up to three presses in a sequence.
        charges: 3,
        // A sequence of two or three strikes (a recast follows the next attack), then the cooldown
        // from the last strike (each attack takes 0.5 s off it).
        period: (_rank, ctx, cd, w) => {
          const d = w ? Math.max(0, dragonShare(ctx, w)) : 0;
          const per = 2 + d;
          const aps = w && w.autos > 0 ? w.autos / w.duration : attacksPerSecond(ctx.sheet);
          return (cd / (1 + Q_ONHIT_CDR * aps) + (per - 1) * Math.min(Q_GATE, 1 / aps)) / per;
        },
      },
      cast(sim) {
        const st = sim.state(shyState);
        if (!st.awaitingRecast) st.stage = 0;
        st.stage++;
        st.awaitingRecast = false;
        st.pending = true;
        const id = ++st.seq;
        sim.resetAttack();
        sim.setCooldownRemaining('Q', Infinity); // until the empowered attack lands
        // If no attack consumes it within one attack period (combo without AA, analytical
        // mode), count the empowered attack anyway.
        sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
          if (st.pending && st.seq === id) empoweredAttack(sim, st);
        });
      },
      describe(rank, sheet, target) {
        return [
          `Empowered attack: ${fmt(qDamage(rank, sheet))} physical; Dragon Form third cast ${fmt(qDamage(rank, sheet) * Q_TRUE_MULT)} true`,
          `On-hit: ${fmt(qOnHitPct(sheet) * 100, 2)}% max HP = ${fmt(qOnHitPct(sheet) * target.maxHealth)} magic, −0.5 s cooldown`,
        ];
      },
    },
    // Inferno Aegis: "shields for 60–140 (+12% bonus health) for 2.5 s, +30% per nearby enemy
    // champion. After 1 s it can be recast (automatically when the shield expires or breaks):
    // explodes for 80–160 (+65% AP) magic damage." Cooldown starts on cast.
    W: {
      slot: 'W',
      name: 'Inferno Aegis',
      icon: kitIcon('Shyvana', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }),
        aoe: true,
        cycleExtra: () => W_RECAST_AFTER,
        restore: (rank, ctx) => {
          const missing = 1 - ctx.setting<number>('selfHealthPct') / 100;
          return [
            { type: 'shield', amount: wShield(rank, bonus(ctx.sheet, 'health'), ctx.opt<number>('wShieldChamps')), inEhp: true },
            { type: 'heal', amount: (byLevel(75, 200, ctx.level) + 0.1 * bonus(ctx.sheet, 'ad') + 0.05 * ctx.sheet.total.ap) * (1 + missing) },
          ];
        },
      },
      cast(sim, rank) {
        shield(sim, 'Shyvana', 'W', 'W · Inferno Aegis', wShield(rank, bonus(sim.sheet, 'health'), sim.opt<number>(ID, 'wShieldChamps')), { inEhp: true });
        const st = sim.state(wState);
        const id = ++st.id;
        st.castAt = sim.t;
        st.exploded = false;
        sim.schedule(W_DURATION, () => {
          if (st.id === id) explode(sim, rank, st);
        });
      },
      recast: {
        window: W_DURATION,
        // Pressed before 1 s, it detonates as soon as allowed.
        cast(sim, rank) {
          const st = sim.state(wState);
          const id = st.id;
          sim.schedule(Math.max(0, st.castAt + W_RECAST_AFTER - sim.t), () => {
            if (st.id === id) explode(sim, rank, st);
          });
        },
      },
      describe(rank, sheet) {
        return [
          `Shield: ${fmt(wShield(rank, bonus(sheet, 'health'), 0))} (+30% per nearby enemy champion) for 2.5 s`,
          `Explosion: ${fmt(wDamage(rank, sheet))} magic (recast after 1 s, automatic at 2.5 s)`,
        ];
      },
    },
    // Molten Burst: "fireball dealing 50–110 (+60–80% AP) (+5% max health) magic damage. Dragon
    // Form: 25% more damage, and the explosion leaves scorched ground for 2 s dealing 15/20/25
    // (by level 1/11/16) (+5% AP) magic damage per second."
    E: {
      slot: 'E',
      name: 'Molten Burst',
      icon: kitIcon('Shyvana', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx, w) => {
          const ts = w.castTimes?.E;
          const d = ts?.length ? ts.reduce((a, t) => a + dragonAt(ctx, w, t), 0) / ts.length : Math.max(0, dragonShare(ctx, w));
          return [
            { source: 'E · Molten Burst', magic: (1 + (E_DRAGON - 1) * d) * eDamage(rank, ctx.sheet, ctx.target.maxHealth), aoe: true },
            { source: 'E · Scorched ground', magic: d * groundDps(ctx.level, ctx.sheet) * E_GROUND_DURATION, aoe: true },
          ];
        },
        hits: 1,
        cc: 1,
      },
      cast(sim, rank) {
        const dragon = isDragon(sim);
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          const mult = dragon ? E_DRAGON : 1;
          sim.deal(hit(ID, 'E', 'E · Molten Burst', 'magic', eDamage(rank, sim.sheet, sim.target.maxHp) * mult, ['ability', 'aoe']));
          sim.applyCC('slow', 2);
          gainFury(sim);
          if (dragon) {
            const perTick = (groundDps(sim.level, sim.sheet) * E_GROUND_DURATION) / E_GROUND_TICKS;
            const interval = E_GROUND_DURATION / E_GROUND_TICKS;
            dot(sim, { source: 'E · Scorched ground', effectId: ID, type: 'magic', raw: perTick, slot: 'E', tags: ['ability', 'aoe', 'dot'] }, E_GROUND_TICKS, interval);
          }
        });
      },
      describe(rank, sheet, target) {
        const d = eDamage(rank, sheet, target.maxHealth);
        return [
          `Magic damage: ${fmt(d)} (Dragon Form ${fmt(d * E_DRAGON)})`,
          `Dragon Form scorched ground: ${fmt(groundDps(sheet.level, sheet) * E_GROUND_DURATION)} magic over 2 s`,
        ];
      },
    },
    // Dragon's Descent: "Requires 100 Dragon Fury. Transforms into Dragon Form and flies to the
    // target location, breathing fire that deals 150–350 (+100% AP) magic damage and fears for
    // 0.75 s. Dragon Form: +150–350 health; Emberstrike gains a third cast; Molten Burst
    // empowered." The cooldown shown is the time to 100 Fury from passive generation alone.
    R: {
      slot: 'R',
      name: "Dragon's Descent",
      icon: kitIcon('Shyvana', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => FURY_MAX / rankValue(FURY_RATE, rank),
      lockout: () => R_CAST + R_FLIGHT,
      analytic: {
        damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
        dash: 1,
        // Dragon Form until Fury runs out, then Fury builds back.
        period: (_rank, ctx, cd, w) => {
          const d = w ? dragonShare(ctx, w) : -1;
          if (!(d > 0 && d < 1)) return cd;
          const fm = furyMult(ctx.sheet);
          const hits = w ? (w.autos + w.abilityHits) / Math.max(1e-9, w.duration) : 1;
          const rate = rankValue(FURY_RATE, ctx.rank('R'));
          return FURY_MAX / (rate * fm) / (1 + (hits * FURY_HIT) / rate) / (1 - d);
        },
      },
      cast(sim, rank) {
        const st = sim.state(shyState);
        st.dragon = true;
        st.fury = FURY_MAX;
        st.furyAt = sim.t;
        scheduleRevert(sim, st);
        sim.setCooldownRemaining('R', Infinity); // no Fury generation until Human Form
        sim.setBuff(DRAGON_BUFF, [{ stat: 'health', op: 'add', value: rankValue(R_HEALTH, rank), kind: 'buff', source: 'Dragon Form' }], Infinity);
        sim.schedule(R_CAST, () => sim.dash());
        sim.schedule(R_CAST + R_FLIGHT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', "R · Dragon's Descent", 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('fear', R_FEAR);
          gainFury(sim);
        });
      },
      describe(rank, sheet) {
        const s = FURY_MAX / (rankValue(FURY_RATE, rank) * furyMult(sheet));
        return [
          `Magic damage: ${fmt(rDamage(rank, sheet))}; Dragon Form: +${fmt(rankValue(R_HEALTH, rank))} health`,
          `Needs 100 Fury: ${fmt(s)} s from passive generation alone (hits add 1.25 each)`,
        ];
      },
    },
  },
};
