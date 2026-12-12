/**
 * Camille — numbers from CommunityDragon game data (reference/kits/Camille.json, patch 16.24),
 * mechanics from the League Wiki (Template:Data_Camille/*).
 */
import { procs, uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon, shield } from './shared';

const ID = 'kit:Camille';

// Adaptive Defenses
const P_SHIELD_DURATION = 2;

// Precision Protocol
const Q_AD = [0.2, 0.25, 0.3, 0.35, 0.4]; // TADRatio (total AD)
const Q_CD = [9, 8, 7, 6, 5]; // starts when the first empowered attack lands
const Q_EMPOWER_DELAY = 1.5; // QRampUpTime
const Q_AMP = 2; // QEmpoweredAmp
const Q_ATTACK_WINDOW = 4;
const Q_RECAST_OPEN = 0.25;
const Q_RECAST_WINDOW = 3.5; // QTotalRecastTime

// Tactical Sweep
const W_BASE = [60, 85, 110, 135, 160];
// Data Dragon and the wiki: 12–10. CDragon's CamilleW spell record still says 15–11.
const W_CD = [12, 11.5, 11, 10.5, 10];
const W_OUTER = [0.07, 0.075, 0.08, 0.085, 0.09]; // OuterConeMaxHPDamage, + 1% per 40 bonus AD
const W_DELAY = 1.1;

// Hookshot / Wall Dive
const E_BASE = [60, 90, 120, 150, 180];
const E_CD = [16, 15, 14, 13, 12];
const E_AS = [40, 45, 50, 55, 60]; // ASBuff
const E_AS_DURATION = 5;
const E_STUN = 0.75;
const E_GRAPPLE = 0.5; // grapple travel and pull to the wall
const E_HANG = 1; // WallHangDuration
const E_DIVE = 0.4; // 400–800 units at 1050 + movement speed

// The Hextech Ultimatum
const R_PCT = [0.04, 0.06, 0.08]; // RPercentCurrentHPDamage
const R_CD = [140, 115, 90];
const R_DURATION = [2.5, 3.25, 4];
const R_DASH = 0.5;
const R_ZONE = 'camille.r';

/** Adaptive Defenses shield: 10 / 15 / 20% max health at levels 1 / 7 / 13. */
export const shieldRatio = (level: number) => (level >= 13 ? 0.2 : level >= 7 ? 0.15 : 0.1);
/** Precision Protocol true damage share: 40% + 4% per level after 1, 100% from level 16. */
export const trueShare = (level: number) => Math.min(1, 0.4 + 0.04 * (level - 1));

const qBonus = (rank: number, s: StatSheet) => rankValue(Q_AD, rank) * s.total.ad;
const wBase = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + 0.6 * bonus(s, 'ad');
const wOuterRatio = (rank: number, s: StatSheet) => rankValue(W_OUTER, rank) + 0.00025 * bonus(s, 'ad');
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + 0.75 * bonus(s, 'ad');

/**
 * q1: first empowered attack waiting (cast time); firstAt: when it landed; q2: recast waiting.
 */
const st = simState(() => ({ q1: false, q1At: -1, firstAt: -1, q2: false, q2At: -1, shieldAt: -Infinity }));
const P_SHIELD_CD = 20;

/** Precision Protocol's cooldown starts when the first empowered attack lands. */
function startQCooldown(sim: SimApi, castAt: number) {
  sim.setCooldownRemaining('Q', sim.cooldownRemaining('Q') + (sim.t - castAt));
}

/** Is the second attack empowered (started 1.5 s or more after the first)? No first attack: assume so. */
const q2Empowered = (sim: SimApi) => {
  const first = sim.state(st).firstAt;
  return first < 0 || sim.t - first >= Q_EMPOWER_DELAY - 1e-9;
};

/** Precision Protocol's two empowered attacks (the second, after 1.5 s, partly true damage). */
const qAttacks = (rank: number, ctx: AnalyticContext) => {
  const s = ctx.sheet;
  const total = s.total.ad + Q_AMP * qBonus(rank, s);
  const share = trueShare(ctx.level);
  return [
    { source: 'Q · Precision Protocol', physical: s.total.ad + qBonus(rank, s), basic: true, onHit: true },
    { source: 'Q · Precision Protocol (empowered)', physical: (1 - share) * total, basic: true, onHit: true },
    { source: 'Q · Precision Protocol (true)', true: share * total },
  ];
};
const rZoneAttacks = (ctx: AnalyticContext, w: AnalyticWindow) =>
  ctx.rank('R') > 0 ? w.attacks * uptime(w.castsBySlot.R ?? 0, w, rankValue(R_DURATION, ctx.rank('R'))) : 0;

const effect: Effect = {
  id: ID,
  name: 'Camille',
  kind: 'kit',
  analytic: {
    onHit: true,
    damage: (ctx, w) => [
      { source: 'R · The Hextech Ultimatum', magic: rZoneAttacks(ctx, w) * rankValue(R_PCT, Math.max(1, ctx.rank('R'))) * ctx.targetHp * ctx.target.maxHealth },
    ],
    restore: (ctx, w) => {
      const mode = ctx.opt<string>('shield');
      return [{ type: 'shield', source: 'P · Adaptive Defenses', amount: procs(w.autos, w, P_SHIELD_CD) * shieldRatio(ctx.level) * ctx.sheet.total.health, inEhp: mode !== 'off' }];
    },
    stats: (ctx, w) => {
      const up = ctx.rank('E') > 0 ? uptime(w.castsBySlot.E ?? 0, w, E_AS_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: rankValue(E_AS, ctx.rank('E')) * up, kind: 'buff', source: 'Wall Dive' }] : [];
    },
    // Precision Protocol's attacks are two of the attacks.
    adjust: (_ctx, w) => {
      w.autos = Math.max(0, w.autos - 2 * (w.castsBySlot.Q ?? 0));
    },
  },
  options: [
    {
      id: 'wOuter',
      label: 'Tactical Sweep hits with the outer half',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: '+7–9% (+2.5% per 100 bonus AD) of the target’s max health.',
    },
    {
      id: 'shield',
      label: 'Adaptive Defenses shield in eHP',
      type: 'select',
      default: 'physical',
      choices: [
        { value: 'off', label: 'Not counted' },
        { value: 'physical', label: 'Physical shield' },
        { value: 'magic', label: 'Magic shield' },
      ],
      affects: ['ehp'],
      help: 'The shield blocks the damage type the enemy has dealt most of.',
    },
  ],
  notes: [
    'After Precision Protocol’s recast, Camille holds her attack until the 1.5 s delay has passed (empowered).',
    'Hookshot always finds a wall; Wall Dive always lands on the target.',
  ],
  hooks: {
    onAttack(sim, h) {
      if (sim.target.hasDebuff(R_ZONE))
        h.addOnHit(hit(ID, 'R', 'R · The Hextech Ultimatum', 'magic', rankValue(R_PCT, sim.rank('R')) * sim.target.hp, ['onHit']));
      const s = sim.state(st);
      if (!h.basic) return;
      if (sim.t >= s.shieldAt + P_SHIELD_CD) {
        s.shieldAt = sim.t;
        shield(sim, 'Camille', 'P', 'P · Adaptive Defenses', shieldRatio(sim.level) * sim.sheet.total.health, { inEhp: sim.opt<string>(ID, 'shield') !== 'off' });
      }
      const rank = sim.rank('Q');
      if (s.q1) {
        s.q1 = false;
        s.firstAt = sim.t;
        // Neither empowered attack can crit (wiki).
        h.basic.canCrit = false;
        h.basic.flat += qBonus(rank, sim.sheet);
        h.basic.source = 'Q · Precision Protocol';
        startQCooldown(sim, s.q1At);
      } else if (s.q2) {
        s.q2 = false;
        h.basic.canCrit = false;
        if (!q2Empowered(sim)) {
          h.basic.flat += qBonus(rank, sim.sheet);
          h.basic.source = 'Q · Precision Protocol (recast)';
          return;
        }
        // Part of the attack's total damage (attack + bonus) is dealt as true damage.
        const total = sim.sheet.total.ad + Q_AMP * qBonus(rank, sim.sheet);
        const share = trueShare(sim.level);
        h.basic.multiplier = 0;
        h.basic.flat = (1 - share) * total;
        h.basic.source = 'Q · Precision Protocol (empowered)';
        h.addOnHit(hit(ID, 'Q', 'Q · Precision Protocol (true)', 'true', share * total, ['basic']));
      }
    },
  },
  defense(ctx) {
    const mode = ctx.opt<string>('shield');
    if (mode === 'off') return undefined;
    const shield = shieldRatio(ctx.sheet.level) * ctx.sheet.total.health;
    return {
      ...(mode === 'magic' ? { magicShield: shield } : { physicalShield: shield }),
      describe: () => [`Adaptive Defenses: ${fmt(shield)} ${mode} shield`],
    };
  },
};

/** If no attack consumes a Precision Protocol empowerment, count its bonus damage anyway. */
function qFallback(sim: SimApi, which: 'q1' | 'q2', at: number, wait = 0) {
  sim.schedule(wait + 1 / attacksPerSecond(sim.sheet), () => {
    const s = sim.state(st);
    const at2 = which === 'q1' ? s.q1At : s.q2At;
    if (!s[which] || at2 !== at) return;
    s[which] = false;
    const rank = sim.rank('Q');
    if (which === 'q1') {
      s.firstAt = sim.t;
      startQCooldown(sim, at);
      if (sim.target.targetable) sim.deal(hit(ID, 'Q', 'Q · Precision Protocol', 'physical', qBonus(rank, sim.sheet), ['basic']));
      return;
    }
    if (!sim.target.targetable) return;
    if (!q2Empowered(sim)) {
      sim.deal(hit(ID, 'Q', 'Q · Precision Protocol (recast)', 'physical', qBonus(rank, sim.sheet), ['basic']));
      return;
    }
    const total = Q_AMP * qBonus(rank, sim.sheet);
    const share = trueShare(sim.level);
    sim.deal(hit(ID, 'Q', 'Q · Precision Protocol (empowered)', 'physical', (1 - share) * total, ['basic']));
    sim.deal(hit(ID, 'Q', 'Q · Precision Protocol (true)', 'true', share * total, ['basic']));
  });
}

export const camille: ChampionKit = {
  key: 'Camille',
  effect,
  passive: {
    name: 'Adaptive Defenses',
    icon: kitIcon('Camille', 'P'),
    describe(sheet, level) {
      return [
        `Attacking a champion grants a ${fmt(shieldRatio(level) * sheet.total.health)} shield (${fmt(shieldRatio(level) * 100)}% max health) against its damage type for ${P_SHIELD_DURATION} s`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // Hookshot in, Precision Protocol, ult, sweep while waiting out the 1.5 s, then the empowered recast.
  defaultCombo: ['E', 'E', 'Q', 'AA', 'R', 'AA', 'W', 'AA', 'Q', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Camille's next attack within 4 s deals 20–40% AD bonus physical damage. Recast within 3.5 s
    // (from 0.25 s after that attack): if the second attack starts 1.5 s or more after the first,
    // its bonus is doubled and 40–100% (by level) of the attack's total damage is dealt as true
    // damage. Both casts reset the attack timer; neither empowered attack can crit." Cooldown
    // starts on the first attack.
    Q: {
      slot: 'Q',
      name: 'Precision Protocol',
      icon: kitIcon('Camille', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => qAttacks(rank, ctx),
        hits: 2,
        resets: 1,
        // Attacks wait for the recast to empower (1.5 s after the first), once per use (a use's
        // lockout is split over its two presses); the cooldown starts when the first lands.
        lockout: (_rank, ctx) => {
          const wait = Math.max(0, Q_EMPOWER_DELAY - 1 / attacksPerSecond(ctx.sheet));
          return wait > 0 ? wait + 0.4 / attacksPerSecond(ctx.sheet) : 0;
        },
        cycleExtra: (_rank, ctx) => 0.25 / attacksPerSecond(ctx.sheet),
      },
      cast(sim) {
        const s = sim.state(st);
        s.q1 = true;
        s.q1At = sim.t;
        s.firstAt = -1;
        s.q2 = false;
        sim.resetAttack();
        qFallback(sim, 'q1', sim.t);
      },
      recast: {
        window: Q_ATTACK_WINDOW + Q_RECAST_OPEN + Q_RECAST_WINDOW,
        canRecast(sim) {
          const s = sim.state(st);
          // The 0.25 s before the recast opens is ignored (it only delays the next attack, which waits anyway).
          return s.firstAt >= 0 && sim.t <= s.firstAt + Q_RECAST_OPEN + Q_RECAST_WINDOW;
        },
        cast(sim) {
          const s = sim.state(st);
          s.q2 = true;
          s.q2At = sim.t;
          sim.resetAttack();
          // Camille holds the attack until the 1.5 s delay has passed, for the empowered version.
          const wait = s.firstAt >= 0 ? Math.max(0, s.firstAt + Q_EMPOWER_DELAY - sim.t) : 0;
          if (wait > 0) sim.blockAttacks(wait);
          qFallback(sim, 'q2', sim.t, wait);
        },
      },
      describe(rank, sheet) {
        const b = qBonus(rank, sheet);
        const share = trueShare(sheet.level);
        return [
          `First attack: +${fmt(b)} physical`,
          `Empowered second attack: +${fmt(Q_AMP * b)}; ${fmt(share * 100)}% of its total damage is true damage`,
        ];
      },
    },
    // "After 1.1 s Camille sweeps a cone for 60–160 (+60% bonus AD) physical damage. Enemies in the
    // outer half take 7–9% (+2.5% per 100 bonus AD) of their max health as bonus physical damage."
    // She can't attack during the sweep but can cast other abilities.
    W: {
      slot: 'W',
      name: 'Tactical Sweep',
      icon: kitIcon('Camille', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ physical: wBase(rank, ctx.sheet) + (ctx.opt<boolean>('wOuter') ? wOuterRatio(rank, ctx.sheet) * ctx.target.maxHealth : 0) }),
        aoe: true,
        cc: 1,
        lockout: () => W_DELAY,
        // The outer cone heals for its max-health part.
        restore: (rank, ctx) =>
          ctx.opt<boolean>('wOuter') ? [{ type: 'heal', amount: wOuterRatio(rank, ctx.sheet) * ctx.target.maxHealth * ctx.mult('physical') }] : [],
      },
      cast(sim, rank) {
        sim.blockAttacks(W_DELAY);
        sim.schedule(W_DELAY, () => {
          if (!sim.target.targetable) return;
          const outer = sim.opt<boolean>(ID, 'wOuter') ? wOuterRatio(rank, sim.sheet) * sim.target.maxHp : 0;
          const raw = wBase(rank, sim.sheet) + outer;
          const final = sim.deal(hit(ID, 'W', 'W · Tactical Sweep', 'physical', raw, ['ability', 'aoe']));
          // "healed for 100% of this bonus damage post-mitigation"
          if (outer) heal(sim, 'Camille', 'W', 'W · Tactical Sweep', (final * outer) / raw);
          if (outer) sim.applyCC('slow', 2);
        });
      },
      describe(rank, sheet, target) {
        const r = wOuterRatio(rank, sheet);
        return [
          `Physical damage: ${fmt(wBase(rank, sheet))}`,
          `Outer half: +${fmt(r * 100, 2)}% max health (${fmt(r * target.maxHealth)} on this target)`,
        ];
      },
    },
    // "Hookshot: Camille grapples to a wall and hangs for up to 1 s. Wall Dive (recast): she dashes,
    // dealing 60–180 (+75% bonus AD) physical damage and stunning champions for 0.75 s, then gains
    // 40–60% bonus attack speed for 5 s."
    E: {
      slot: 'E',
      name: 'Hookshot / Wall Dive',
      icon: kitIcon('Camille', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_GRAPPLE,
      analytic: {
        damage: (rank, ctx) => ({ physical: eDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
        dash: 2,
        lockout: () => E_GRAPPLE + E_DIVE,
      },
      cast(sim) {
        sim.dash();
      },
      recast: {
        window: E_GRAPPLE + E_HANG,
        // Cooldown assumed to start on Wall Dive (the wiki doesn't say).
        cooldownOnRecast: true,
        lockout: () => E_DIVE,
        cast(sim, rank) {
          sim.dash();
          sim.schedule(E_DIVE, () => {
            sim.setBuff('camille.eAS', [{ stat: 'attackSpeed', op: 'add', value: rankValue(E_AS, rank), kind: 'buff', source: 'Wall Dive' }], E_AS_DURATION);
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'E', 'E · Wall Dive', 'physical', eDamage(rank, sim.sheet), ['ability', 'aoe']));
            sim.applyCC('stun', E_STUN);
          });
        },
      },
      describe(rank, sheet) {
        return [`Wall Dive: ${fmt(eDamage(rank, sheet))} physical, 0.75 s stun, +${rankValue(E_AS, rank)}% attack speed for 5 s`];
      },
    },
    // "Camille leaps to the target champion (untargetable for 0.5 s) and traps it in a zone for
    // 2.5/3.25/4 s. Her attacks against it deal 4/6/8% of its current health as bonus magic damage."
    // No damage of its own: it empowers attacks (targetsEnemy false so it counts as a buff).
    R: {
      slot: 'R',
      name: 'The Hextech Ultimatum',
      icon: kitIcon('Camille', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_DASH,
      analytic: { damage: () => ({}), hits: 0, dash: 1, resets: 1 },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(R_DASH, () => {
          sim.target.setDebuff(R_ZONE, rankValue(R_DURATION, rank));
          sim.resetAttack();
        });
      },
      describe(rank) {
        return [`Attacks on the target: +${fmt(rankValue(R_PCT, rank) * 100)}% current health magic for ${rankValue(R_DURATION, rank)} s`];
      },
    },
  },
};
