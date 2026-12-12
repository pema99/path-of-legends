/**
 * Aatrox — numbers from CommunityDragon game data (reference/kits/Aatrox.json, 16.24),
 * mechanics from the League Wiki (Aatrox page, V26.24).
 */
import { simState, type AnalyticContext, type AnalyticWindow, type ChampionKit, type Effect, type SimApi, type StatSheet } from '../../engine/types';
import { procs, uptime } from '../../engine/analytic';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Aatrox';

// Deathbringer Stance
const P_HIT_REDUCTION = 2; // seconds off the cooldown per attack / ability hit on a champion
const P_SWEET_REDUCTION = 4; // ...per Darkin Blade sweet spot hit

// The Darkin Blade
const Q_BASE = [10, 25, 40, 55, 70];
const Q_AD = [0.6, 0.675, 0.75, 0.825, 0.9]; // QTotalADRatio: total AD
const Q_CAST_MULT = [1, 1.25, 1.5]; // QRampBonus 25% per cast
const Q_SWEET = 1.75; // QSweetSpotBonus 75%
const Q_CD = [14, 12, 10, 8, 6];
const Q_CAST = 0.6; // AatroxQWrapperCast
const Q_GAP = 1; // static cooldown between casts
const Q_WINDOW = 4; // QExtensionTime

// Infernal Chains
const W_BASE = [30, 40, 50, 60, 70];
const W_AD = 0.4; // WTotalADRatio
const W_CD = [18, 16.5, 15, 13.5, 12];
const W_CAST = 0.25;
const W_TRAVEL = 0.3;
const W_TETHER = 1.5;

// Umbral Dash
const E_CD = [9, 8, 7, 6, 5];

// World Ender
const R_AD_AMP = [0.2, 0.3, 0.4]; // RTotalADAmp
const R_CD = [120, 100, 80];
const R_CAST = 0.25;
const R_DURATION = 10;
const R_BUFF = 'aatrox.r';
const R_HEAL_AMP = [0.5, 0.75, 1]; // RHealingAmp: increased healing during World Ender
const P_HEAL_RATIO = 1; // PHealingRatio: the passive heals for its post-mitigation damage
const E_VAMP = 0.16; // ESpellVamp: 16% (+1.3% per 100 bonus health) of damage dealt to champions
const E_VAMP_PER_HP = 0.00013;

/** Deathbringer Stance: 4–10% (by level) of the target's max health as magic damage. */
export const passiveRatio = (level: number) => byLevel(0.04, 0.1, level);
/** Deathbringer Stance cooldown: 22–10 s by level (static). */
export const passiveCooldown = (level: number) => byLevel(22, 10, level);

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + rankValue(Q_AD, rank) * sheet.total.ad;
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + W_AD * sheet.total.ad;

/** Q1 cast time and its cooldown after haste (for the recast's cooldown); passive readiness. */
const st = simState((sim) => ({
  qAt: -Infinity,
  qFull: 0,
  passiveReadyAt: sim.opt<boolean>(ID, 'passiveReady') ? -Infinity : sim.t + passiveCooldown(sim.level),
}));

const reducePassive = (sim: SimApi, seconds: number) => {
  const s = sim.state(st);
  if (s.passiveReadyAt > sim.t) s.passiveReadyAt = Math.max(sim.t, s.passiveReadyAt - seconds);
};

const sweetSpot = (sim: SimApi, cast: number) => {
  const o = sim.opt<string>(ID, 'qSweetSpot');
  return o === 'all' || (o === 'q3' && cast === 3);
};

function qHit(sim: SimApi, rank: number, cast: number) {
  if (!sim.target.targetable) return;
  const sweet = sweetSpot(sim, cast);
  const raw = qDamage(rank, sim.sheet) * Q_CAST_MULT[cast - 1] * (sweet ? Q_SWEET : 1);
  sim.deal(hit(ID, 'Q', `Q · The Darkin Blade (${cast})`, 'physical', raw, ['ability', 'aoe']));
  if (sweet) sim.applyCC('knockup', 0.25);
  reducePassive(sim, sweet ? P_SWEET_REDUCTION : P_HIT_REDUCTION);
}

/** Wait before Q2 can start: 1 s after Q1. */
const qGapLeft = (sim: SimApi) => Math.max(0, sim.state(st).qAt + Q_GAP - sim.t);

/** World Ender's uptime and its healing multiplier. */
const rUp = (w: AnalyticWindow) => uptime(w.castsBySlot.R ?? 0, w, R_DURATION);
const healAmp = (ctx: AnalyticContext, w: AnalyticWindow) => 1 + rankValue(R_HEAL_AMP, ctx.rank('R')) * rUp(w);
/** Deathbringer Stance procs: its cooldown falls 2 s per attack or ability hit besides time. */
function passiveProcs(ctx: AnalyticContext, w: AnalyticWindow) {
  if (!(w.autos > 0)) return 0;
  const hitsPerSecond = (w.autos + w.abilityHits) / w.duration;
  const period = passiveCooldown(ctx.level) / (1 + P_HIT_REDUCTION * hitsPerSecond) + w.duration / w.autos;
  return procs(w.autos, w, period, ctx.opt<boolean>('passiveReady'));
}

const effect: Effect = {
  id: ID,
  name: 'Aatrox',
  kind: 'kit',
  options: [
    {
      id: 'qSweetSpot',
      label: 'The Darkin Blade sweet spot hits',
      type: 'select',
      default: 'none',
      choices: [
        { value: 'none', label: 'None' },
        { value: 'q3', label: 'Third cast only' },
        { value: 'all', label: 'All three casts' },
      ],
      affects: ['damage'],
      help: 'Sweet spot hits deal 75% more damage and knock up.',
    },
    {
      id: 'wPull',
      label: 'Infernal Chains pulls the target (second hit)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'The target takes the damage again if it does not leave the area within 1.5 s.',
    },
    {
      id: 'passiveReady',
      label: 'Deathbringer Stance ready at fight start',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
  ],
  notes: [
    'The second Q press casts Q2 and then Q3 one second later; only Q2 triggers on-cast effects (Sheen...).',
  ],
  analytic: {
    onHit: true,
    late: true,
    damage: (ctx, w) => [{ source: 'P · Deathbringer Stance', magic: passiveProcs(ctx, w) * passiveRatio(ctx.level) * ctx.target.maxHealth }],
    // World Ender's AD.
    stats: (ctx, w) => {
      const up = rUp(w);
      return up > 0 ? [{ stat: 'ad', op: 'mul', value: 1 + rankValue(R_AD_AMP, ctx.rank('R')) * up, kind: 'buff', source: 'World Ender' }] : [];
    },
    // The passive heals its damage; Umbral Dash heals a share of all damage.
    restore: (ctx, w) => {
      const amp = healAmp(ctx, w);
      const passive = passiveProcs(ctx, w) * passiveRatio(ctx.level) * ctx.target.maxHealth * ctx.mult('magic');
      const out = [{ type: 'heal' as const, source: 'P · Deathbringer Stance', amount: P_HEAL_RATIO * passive * amp }];
      if (ctx.rank('E') > 0) {
        const vamp = E_VAMP + E_VAMP_PER_HP * (ctx.sheet.total.health - ctx.sheet.base.health);
        out.push({ type: 'heal', source: 'E · Umbral Dash', amount: vamp * (ctx.dealt + passive) * amp, power: false } as never);
      }
      return out;
    },
  },
  hooks: {
    onDamage(sim, d) {
      const amp = sim.hasBuff(R_BUFF) ? 1 + rankValue(R_HEAL_AMP, sim.rank('R')) : 1;
      if (d.source === 'P · Deathbringer Stance') heal(sim, 'Aatrox', 'P', 'P · Deathbringer Stance', P_HEAL_RATIO * d.final * amp);
      if (sim.rank('E') > 0) {
        const vamp = E_VAMP + E_VAMP_PER_HP * (sim.sheet.total.health - sim.sheet.base.health);
        // Physical vamp: not scaled by heal and shield power (like life steal).
        heal(sim, 'Aatrox', 'E', 'E · Umbral Dash', vamp * d.final * amp, { power: false });
      }
    },
    onAttack(sim, h) {
      if (!h.basic) return;
      const s = sim.state(st);
      if (s.passiveReadyAt <= sim.t + 1e-9) {
        h.addOnHit(
          hit(ID, 'P', 'P · Deathbringer Stance', 'magic', passiveRatio(sim.level) * sim.target.maxHp, ['onHit']),
        );
        s.passiveReadyAt = sim.t + passiveCooldown(sim.level);
      } else reducePassive(sim, P_HIT_REDUCTION);
    },
  },
};

export const aatrox: ChampionKit = {
  key: 'Aatrox',
  effect,
  passive: {
    name: 'Deathbringer Stance',
    icon: kitIcon('Aatrox', 'P'),
    describe(_sheet, level) {
      return [
        `Next attack: +${fmt(passiveRatio(level) * 100, 1)}% of the target's max health as magic damage`,
        `Cooldown ${fmt(passiveCooldown(level), 1)} s, −2 s per attack or ability hit (−4 s on a Q sweet spot)`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['R', 'Q', 'AA', 'Q', 'W', 'E', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    /**
     * "Aatrox slams his greatsword, dealing 10–70 (+60–90% AD) physical damage. Can be recast
     * twice, each cast dealing 25% more damage. Sweet spot: 75% more damage and knock-up."
     * 1 s static cooldown between casts, recast within 4 s; the cooldown restarts on each cast.
     */
    Q: {
      slot: 'Q',
      name: 'The Darkin Blade',
      icon: kitIcon('Aatrox', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        // Q1, Q2 and Q3 (1 s apart); the cooldown restarts on Q3.
        damage: (rank, ctx) => {
          const sweet = ctx.opt<string>('qSweetSpot');
          const m = (cast: number) => Q_CAST_MULT[cast - 1] * (sweet === 'all' || (sweet === 'q3' && cast === 3) ? Q_SWEET : 1);
          return { physical: qDamage(rank, ctx.sheet) * (m(1) + m(2) + m(3)) };
        },
        hits: 3,
        aoe: true,
        lockout: () => Q_CAST + 2 * Q_GAP,
        cycleExtra: () => 2 * Q_GAP,
        // A combo's second press casts Q2 (1 s after Q1) and Q3, attacks waiting for Q3.
        comboPresses: () => [{ lockout: Q_CAST }, { gap: Q_GAP, lockout: Q_CAST, block: Q_GAP + Q_CAST }],
      },
      cast(sim, rank) {
        const s = sim.state(st);
        s.qAt = sim.t;
        s.qFull = sim.cooldownRemaining('Q');
        sim.schedule(Q_CAST, () => qHit(sim, rank, 1));
      },
      // ENGINE-GAP: one recast per ability; the second press casts Q2 and schedules Q3 1 s
      // later (attacks blocked until Q3 lands), so Q3 doesn't count as an ability cast.
      recast: {
        window: Q_WINDOW,
        lockout: (_rank, _sheet, sim) => (sim ? qGapLeft(sim) : Q_GAP - Q_CAST) + Q_CAST,
        cast(sim, rank) {
          const s = sim.state(st);
          const wait = qGapLeft(sim);
          sim.schedule(wait + Q_CAST, () => qHit(sim, rank, 2));
          sim.schedule(wait + Q_GAP + Q_CAST, () => qHit(sim, rank, 3));
          sim.blockAttacks(wait + Q_GAP + Q_CAST);
          // The cooldown restarts on Q3.
          sim.setCooldownRemaining('Q', wait + Q_GAP + s.qFull);
        },
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet);
        return [
          `Physical damage: ${fmt(d)} / ${fmt(d * 1.25)} / ${fmt(d * 1.5)} (casts 1/2/3)`,
          `Sweet spot: ×1.75 (${fmt(d * Q_SWEET)} / ${fmt(d * 1.25 * Q_SWEET)} / ${fmt(d * 1.5 * Q_SWEET)})`,
        ];
      },
    },
    /**
     * "Aatrox smashes the ground, dealing 30–70 (+40% AD) physical damage to the first enemy hit
     * and slowing it. Champions must leave the area within 1.5 s or be pulled to its center
     * and take the damage again."
     */
    W: {
      slot: 'W',
      name: 'Infernal Chains',
      icon: kitIcon('Aatrox', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => ({ physical: wDamage(rank, ctx.sheet) * (ctx.opt<boolean>('wPull') ? 2 : 1) }),
        hits: 2,
        cc: 1,
      },
      cast(sim, rank) {
        sim.schedule(W_CAST + W_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Infernal Chains', 'physical', wDamage(rank, sim.sheet)));
          sim.applyCC('slow', W_TETHER);
          reducePassive(sim, P_HIT_REDUCTION);
          if (!sim.opt<boolean>(ID, 'wPull')) return;
          sim.schedule(W_TETHER, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'W', 'W · Infernal Chains (pull)', 'physical', wDamage(rank, sim.sheet)));
            reducePassive(sim, P_HIT_REDUCTION);
          });
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(wDamage(rank, sheet))}, again on the pull (${fmt(2 * wDamage(rank, sheet))} total)`];
      },
    },
    /**
     * "Passive: heals for 16% (+1.3% per 100 bonus health) of damage dealt to champions.
     * Active: dashes in the target direction and resets the basic attack timer."
     */
    E: {
      slot: 'E',
      name: 'Umbral Dash',
      icon: kitIcon('Aatrox', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0, dash: 1, resets: 1 },
      cast(sim) {
        sim.dash();
        sim.resetAttack();
      },
      describe() {
        return ['Dash; resets the basic attack timer.'];
      },
    },
    /**
     * "Aatrox unleashes his demonic form for 10 s, gaining 20/30/40% AD, increased healing and
     * decaying move speed. Takedowns extend the duration."
     */
    R: {
      slot: 'R',
      name: 'World Ender',
      icon: kitIcon('Aatrox', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim, rank) {
        sim.setBuff(
          R_BUFF,
          [{ stat: 'ad', op: 'mul', value: 1 + rankValue(R_AD_AMP, rank), kind: 'buff', source: 'World Ender' }],
          R_DURATION,
        );
      },
      describe(rank, sheet) {
        const amp = rankValue(R_AD_AMP, rank);
        return [`+${fmt(amp * 100)}% AD (+${fmt(amp * sheet.total.ad)}) for ${R_DURATION} s`];
      },
    },
  },
};
