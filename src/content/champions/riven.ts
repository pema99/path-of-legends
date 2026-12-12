/**
 * Riven — numbers from CommunityDragon game data (reference/kits/Riven.json, 16.24), mechanics
 * from the League Wiki (Template:Data_Riven/*).
 */
import { critFactor, uptime } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Riven';

// Runic Blade: (30–45% by level) × AD (total AD, game data), linear by level.
const P_FROM = 0.3;
const P_TO = 0.45;
const P_MAX = 3;
const P_DURATION = 6;

// Broken Wings
const Q_BASE = [45, 75, 105, 135, 165];
const Q_BONUS_AD = [0.6, 0.65, 0.7, 0.75, 0.8];
const Q_CD = 13; // starts on the first cast
const Q_GAP = 0.3125; // static cooldown between casts
const Q_WINDOW = 4; // the next cast must follow within 4 s of the previous one
const Q_LOCK = 0.25; // dash + slash

// Ki Burst
const W_BASE = [65, 95, 125, 155, 185];
const W_CD = [11, 10, 9, 8, 7];
const W_CAST = 0.25; // effects apply at the start of the cast (wiki)
const W_STUN = 0.75;

// Valor
const E_SHIELD = [70, 95, 120, 145, 170];
const E_SHIELD_BONUS_AD = 1.1;
const E_CD = [10, 9, 8, 7, 6];

// Blade of the Exile / Wind Slash
const R_CD = [120, 90, 60]; // post-effect: starts when the 15 s buff ends
const R_DURATION = 15;
const R_DELAY = 0.5; // bonuses and Wind Slash become available 0.5 s after the cast
const R_AD = 0.2; // of total AD (game data: PercentBonusAD × AD), locked at cast
const R_CAST = 0.25;
const R_BUFF = 'riven.blade';
const WS_BASE = [100, 150, 200];
const WS_BONUS_AD = 0.55;
const WS_MISSING_SCALE = 8 / 3; // +2.667% per 1% missing health
const WS_MAX_INCREASE = 2; // up to +200% at 75% missing health

export const runicBladeRatio = (level: number) => byLevel(P_FROM, P_TO, level);
export const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + rankValue(Q_BONUS_AD, rank) * bonus(sheet, 'ad');
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + bonus(sheet, 'ad');
/** Wind Slash: minimum damage × (1 + 0–200% by missing health, maxed at 75% missing). */
export const windSlash = (rank: number, sheet: StatSheet, missingFrac: number) =>
  (rankValue(WS_BASE, rank) + WS_BONUS_AD * bonus(sheet, 'ad')) *
  (1 + Math.min(WS_MAX_INCREASE, WS_MISSING_SCALE * Math.max(0, missingFrac)));

/**
 * `mid`: the run starts mid-combat (analytical DPS terms). ENGINE-GAP: there, one Broken Wings
 * press performs all three casts and an attack spends every Runic Blade charge, because the
 * analytical model credits one cast and at most one following attack per ability use.
 */
const st = simState((sim) => ({
  mid: sim.t > 0,
  charges: 0,
  chargesUntil: -1,
  qStage: 0,
  qSeq: 0,
  qReadyAt: 0,
  rCastAt: -Infinity,
}));

function addCharges(sim: SimApi, n: number) {
  const s = sim.state(st);
  if (s.chargesUntil < sim.t) s.charges = 0;
  s.charges = Math.min(P_MAX, s.charges + n);
  s.chargesUntil = sim.t + P_DURATION;
}

function qHit(sim: SimApi, rank: number, stage: number) {
  sim.dash();
  sim.schedule(Q_LOCK, () => {
    if (!sim.target.targetable) return;
    const third = stage >= 3;
    sim.deal(hit(ID, 'Q', third ? 'Q · Broken Wings (3rd)' : 'Q · Broken Wings', 'physical', qDamage(rank, sim.sheet), ['ability', 'aoe']));
    if (third) sim.applyCC('knockup', 0.5);
  });
}

const windSlashWait = (sim: SimApi) => Math.max(0, sim.state(st).rCastAt + R_DELAY - sim.t);

/** The Broken Wings sequence ends: its 13 s cooldown (started on the first cast) keeps running. */
function endQ(sim: SimApi) {
  const s = sim.state(st);
  s.qStage = 0;
  sim.setCooldownRemaining('Q', s.qReadyAt - sim.t);
}

/** Runic Blade procs: each cast (every Broken Wings stage) gives a charge (up to 3); each attack spends one. */
function runicProcs(w: AnalyticWindow) {
  const per = (s: 'Q' | 'W' | 'E' | 'R') => (s === 'Q' ? 3 : s === 'R' ? 2 : 1);
  if (!w.castTimes) return Math.min(w.autos, (['Q', 'W', 'E', 'R'] as const).reduce((a, s) => a + per(s) * (w.castsBySlot[s] ?? 0), 0));
  const ev: { t: number; n: number }[] = (w.autoTimes ?? []).map((t) => ({ t, n: -1 }));
  for (const s of ['Q', 'W', 'E', 'R'] as const) for (const t of w.castTimes[s] ?? []) ev.push({ t: t - 1e-6, n: 1 });
  ev.sort((a, b) => a.t - b.t);
  let charges = 0;
  let procs = 0;
  for (const e of ev)
    if (e.n > 0) charges = Math.min(P_MAX, charges + 1);
    else if (charges > 0) {
      charges--;
      procs++;
    }
  return procs;
}

const effect: Effect = {
  id: ID,
  name: 'Riven',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · Runic Blade', physical: runicProcs(w) * runicBladeRatio(ctx.level) * ctx.sheet.total.ad * critFactor(ctx.sheet), onHit: true }],
    stats: (ctx, w) => {
      const up = ctx.rank('R') > 0 ? uptime(w.castsBySlot.R ?? 0, w, R_DURATION - R_DELAY) : 0;
      return up > 0 ? [{ stat: 'ad', op: 'add', value: up * R_AD * ctx.sheet.total.ad, kind: 'buff', source: 'Blade of the Exile' }] : [];
    },
  },
  options: [
    {
      id: 'eShield',
      label: 'Valor shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Broken Wings and Wind Slash hit at the end of their dash or cast (no travel time).',
    'Blade of the Exile’s bonus AD lasts the full 15 s even after Wind Slash.',
  ],
  hooks: {
    init(sim) {
      sim.state(st); // created at the run's start time (mid-combat or not)
    },
    onCast(sim) {
      addCharges(sim, 1);
    },
    onAttack(sim, h) {
      const s = sim.state(st);
      if (!h.basic || s.charges <= 0 || s.chargesUntil < sim.t) return;
      const n = s.mid ? s.charges : 1;
      s.charges -= n;
      s.chargesUntil = sim.t + P_DURATION;
      // Affected by critical strikes (wiki): expected crit multiplier on the bonus.
      const raw = n * runicBladeRatio(sim.level) * sim.sheet.total.ad * sim.critMultiplier();
      h.addOnHit(hit(ID, 'P', 'Passive · Runic Blade', 'physical', raw, ['onHit']));
    },
  },
  defense(ctx) {
    const rank = ctx.rank('E');
    if (!ctx.opt<boolean>('eShield') || rank <= 0) return undefined;
    const shield = rankValue(E_SHIELD, rank) + E_SHIELD_BONUS_AD * bonus(ctx.sheet, 'ad');
    return { shield, describe: () => [`Valor shield: ${fmt(shield)}`] };
  },
};

export const riven: ChampionKit = {
  key: 'Riven',
  effect,
  passive: {
    name: 'Runic Blade',
    icon: kitIcon('Riven', 'P'),
    describe(sheet, level) {
      const r = runicBladeRatio(level);
      return [
        `Each ability cast grants a charge (max 3, 6 s); attacks spend one for +${fmt(r * 100, 1)}% AD = ${fmt(r * sheet.total.ad)} physical (can crit).`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // Animation-cancel all-in: Valor and the ultimate first, Q-AA weaves, Wind Slash to finish.
  defaultCombo: ['E', 'R', 'Q', 'AA', 'W', 'AA', 'Q', 'AA', 'Q', 'AA', 'R'],
  // Attacks first: Broken Wings (which resets the attack timer) fills the gap between attacks.
  defaultPriority: ['R', 'AA', 'Q', 'W', 'E'],
  abilities: {
    // "Riven dashes and slashes, dealing 45–165 (+60–80% bonus AD) physical damage. Can be cast
    // 3 times within 4 s of each other (0.3125 s apart); the third cast knocks up. Resets the
    // attack timer. Cooldown 13 s, starting on the first cast."
    Q: {
      slot: 'Q',
      name: 'Broken Wings',
      icon: kitIcon('Riven', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_LOCK,
      analytic: {
        // A use: three casts.
        damage: (rank, ctx) => ({ physical: 3 * qDamage(rank, ctx.sheet) }),
        aoe: true,
        hits: 3,
        presses: 3,
        lockout: () => 3 * Q_LOCK,
        cc: 1,
        immobilize: 1,
        dash: 3,
        resets: 3,
      },
      cast(sim, rank) {
        const s = sim.state(st);
        sim.resetAttack();
        if (s.mid) {
          // One press, three casts (see the state comment). The cooldown runs from this press.
          qHit(sim, rank, 1);
          for (const stage of [2, 3])
            sim.schedule((stage - 1) * Q_GAP, () => {
              qHit(sim, rank, stage);
              addCharges(sim, 1);
            });
          return;
        }
        // ENGINE-GAP: RecastDef allows one recast, so the three casts are gated by hand: each
        // press is its own cast (Runic Blade charge, Spellblade).
        if (s.qStage === 0) s.qReadyAt = sim.t + sim.cooldownRemaining('Q');
        const stage = ++s.qStage;
        qHit(sim, rank, stage);
        if (stage >= 3) {
          endQ(sim);
          return;
        }
        sim.setCooldownRemaining('Q', Q_GAP);
        const id = ++s.qSeq;
        sim.schedule(
          Q_WINDOW,
          () => {
            if (s.qSeq === id && s.qStage === stage) endQ(sim);
          },
          'dot',
        );
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet);
        return [`Per cast: ${fmt(d)} physical (3 casts: ${fmt(3 * d)}); resets the attack timer`];
      },
    },
    // "Riven deals 65–185 (+100% bonus AD) physical damage to nearby enemies and stuns them for
    // 0.75 s." Effects apply at the start of the 0.25 s cast.
    W: {
      slot: 'W',
      name: 'Ki Burst',
      icon: kitIcon('Riven', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: wDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        if (!sim.target.targetable) return;
        sim.deal(hit(ID, 'W', 'W · Ki Burst', 'physical', wDamage(rank, sim.sheet), ['ability', 'aoe']));
        sim.applyCC('stun', W_STUN);
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(wDamage(rank, sheet))}, 0.75 s stun`];
      },
    },
    // "Riven dashes and gains a 70–170 (+110% bonus AD) shield for 1.5 s." Cast for its Runic
    // Blade charge; the shield counts in eHP.
    E: {
      slot: 'E',
      name: 'Valor',
      icon: kitIcon('Riven', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        dash: 1,
        restore: (rank, ctx) => [{ type: 'shield', amount: rankValue(E_SHIELD, rank) + E_SHIELD_BONUS_AD * bonus(ctx.sheet, 'ad'), inEhp: ctx.opt<boolean>('eShield') }],
      },
      cast(sim, rank) {
        shield(sim, 'Riven', 'E', 'E · Valor', rankValue(E_SHIELD, rank) + E_SHIELD_BONUS_AD * bonus(sim.sheet, 'ad'), { inEhp: sim.opt<boolean>(ID, 'eShield') });
        sim.dash();
      },
      describe(rank, sheet) {
        return [`Shield: ${fmt(rankValue(E_SHIELD, rank) + E_SHIELD_BONUS_AD * bonus(sheet, 'ad'))} for 1.5 s`];
      },
    },
    // "Riven gains 20% AD as bonus AD (locked at cast) for 15 s; after 0.5 s she can cast Wind
    // Slash once: 100–200 (+55% bonus AD) physical damage, increased by 2.667% per 1% of the
    // target's missing health (up to +200% at 75% missing)." Cooldown post-effect.
    R: {
      slot: 'R',
      name: 'Blade of the Exile / Wind Slash',
      icon: kitIcon('Riven', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        // A use: Blade of the Exile, then Wind Slash (more damage the lower the target).
        damage: (rank, ctx, w) => {
          const t = w.castTimes?.R?.[1];
          const missing = 1 - (t !== undefined ? ctx.targetHpAt(t + R_CAST) : ctx.targetHp);
          return [{ source: 'R · Wind Slash', physical: windSlash(rank, ctx.sheet, missing), aoe: true }];
        },
        cycleExtra: () => R_DURATION,
      },
      cast(sim) {
        sim.state(st).rCastAt = sim.t;
        // Post-effect cooldown: it starts when the 15 s buff ends.
        sim.setCooldownRemaining('R', sim.cooldownRemaining('R') + R_DURATION);
        const ad = R_AD * sim.sheet.total.ad;
        sim.schedule(R_DELAY, () =>
          sim.setBuff(R_BUFF, [{ stat: 'ad', op: 'add', value: ad, kind: 'buff', source: 'Blade of the Exile' }], R_DURATION - R_DELAY),
        );
      },
      recast: {
        window: R_DURATION,
        // Pressed early, Wind Slash waits until it becomes available (0.5 s after the cast).
        lockout: (_rank, _sheet, sim) => (sim ? windSlashWait(sim) : 0) + R_CAST,
        cast(sim, rank) {
          sim.schedule(windSlashWait(sim) + R_CAST, () => {
            if (!sim.target.targetable) return;
            const missing = 1 - sim.target.hp / sim.target.maxHp;
            sim.deal(hit(ID, 'R', 'R · Wind Slash', 'physical', windSlash(rank, sim.sheet, missing), ['ability', 'aoe']));
          });
        },
      },
      describe(rank, sheet) {
        return [
          `Bonus AD: ${fmt(R_AD * sheet.total.ad)} for 15 s`,
          `Wind Slash: ${fmt(windSlash(rank, sheet, 0))}–${fmt(windSlash(rank, sheet, 0.75))} physical (by missing health)`,
        ];
      },
    },
  },
};
