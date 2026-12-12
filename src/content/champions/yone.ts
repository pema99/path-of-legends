/**
 * Yone — numbers from CommunityDragon game data (reference/kits/Yone.json, 16.24),
 * mechanics from the League Wiki (V26.21).
 */
import { uptime } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, totalCritDamage, BASE_CRIT_DAMAGE, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Yone';

// Way of the Hunter / Steel and Spirit
const CRIT_DAMAGE_MOD = 0.95; // CritDamageMod
const EXCESS_CRIT_TO_AD = 0.5; // YoneCritToAD 50
const MAGIC_SPLIT = 0.5; // Azakana attacks: 50% physical, 50% magic

// Mortal Steel
const Q_BASE = [25, 50, 75, 100, 125];
const Q_AD = 1.05;
const Q_CD = 4;
const Q_CAST = 0.35;
const Q_STACK_DURATION = 6;
const Q3_KNOCKUP = 0.75;
const Q3_DASH = 0.3; // 450 units at 1500 speed

// Spirit Cleave: half physical, half magic
const W_BASE = [10, 20, 30, 40, 50];
const W_MAX_HP = [0.08, 0.09, 0.1, 0.11, 0.12];
const W_CD = 14;
const W_CAST = 0.5;
const W_SHIELD_BAD = 0.65;

// Soul Unbound
const E_STORE = [0.25, 0.275, 0.3, 0.325, 0.35];
const E_CD = [22, 19, 16, 13, 10];
const E_DURATION = 5;
const E_MIN_RECAST = 0.5;
const E_DASH = 0.25; // 300 units at 1200 speed

// Fate Sealed: half physical, half magic
const R_BASE = [200, 400, 600];
const R_BAD = 0.8;
const R_CD = [120, 100, 80];
const R_CAST = 0.75;

const bonusAS = (s: StatSheet) => Math.max(0, s.total.attackSpeed) / 100;

/** Mortal Steel cooldown: 4 s, −60% per 100% bonus AS, at most −66.7% (QAttackSpeedCD*). */
export const qCooldown = (s: StatSheet) => Q_CD * (1 - Math.min(0.66667, 0.6 * bonusAS(s)));
/** Spirit Cleave cooldown: 14 s, −60% per 100% bonus AS, at most −57.1% (14 → 6 s). */
export const wCooldown = (s: StatSheet) => W_CD * (1 - Math.min(0.57142, 0.6 * bonusAS(s)));
/** Cast times: −41.7% per 100% bonus AS, at most −50% (game data; the wiki lists W down to 0.19 s). */
const castTime = (base: number, s: StatSheet) => base * (1 - Math.min(0.5, 0.41667 * bonusAS(s)));

/** Expected Mortal Steel damage: the AD part crits with Yone's crit damage. */
const qDamage = (rank: number, sim: SimApi) => rankValue(Q_BASE, rank) + Q_AD * sim.sheet.total.ad * sim.critMultiplier();
const wDamage = (rank: number, maxHp: number) => rankValue(W_BASE, rank) + rankValue(W_MAX_HP, rank) * maxHp;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_BAD * bonus(s, 'ad');
/** Spirit Cleave shield: 40–90 by level + 65% bonus AD, doubled by the first champion hit. */
export const wShield = (s: StatSheet) => 2 * (byLevel(40, 90, s.level) + W_SHIELD_BAD * bonus(s, 'ad'));

const st = simState((sim) => ({
  /** The next basic attack is the Azakana sword (every second attack, starting with Steel). */
  azakana: false,
  qStacks: Number(sim.opt<number>(ID, 'qStartStacks')),
  qStacksUntil: Infinity,
  /** Soul Unbound: spirit form until, damage stored, which cast. */
  eUntil: -1,
  eStored: 0,
  eCast: 0,
}));

const whirlwindReady = (sim: SimApi) => {
  const s = sim.state(st);
  return s.qStacks >= 2 && sim.t <= s.qStacksUntil;
};

/** Spirit form ends: the marks detonate for the stored damage as true damage. */
function detonate(sim: SimApi, id: number) {
  const s = sim.state(st);
  if (s.eCast !== id || s.eUntil < 0) return;
  s.eUntil = -1;
  // The cooldown starts when Yone returns.
  sim.setCooldown('E', rankValue(E_CD, sim.rank('E')));
  if (sim.target.targetable && s.eStored > 0) sim.deal(hit(ID, 'E', 'E · Soul Unbound', 'true', s.eStored));
  s.eStored = 0;
}

const eDurationOf = (ctx: AnalyticContext) => Math.max(E_MIN_RECAST, Math.min(E_DURATION, Number(ctx.opt<number>('eDuration'))));
/** Share of the window's damage inside Soul Unbound (in a combo, from its cast to its end). */
function unboundShare(ctx: AnalyticContext, w: AnalyticWindow) {
  const es = w.castTimes?.E;
  if (!es) return uptime(w.castsBySlot.E ?? 0, w, eDurationOf(ctx));
  if (!es.length || !(w.duration > 0)) return 0;
  return Math.min(1, es.reduce((a, t) => a + Math.max(0, Math.min(w.duration, t + eDurationOf(ctx)) - t), 0) / w.duration);
}
const critOf = (ctx: AnalyticContext) => 1 + Math.min(1, ctx.sheet.total.critChance / 100) * (totalCritDamage(ctx.sheet) - 1);

const effect: Effect = {
  id: ID,
  name: 'Yone',
  kind: 'kit',
  analytic: {
    // Every second attack (Azakana) deals half its damage as magic.
    autoAttack: (ctx, w) => {
      const n = Math.round(w.autos);
      const split = w.fresh ? (n > 0 ? Math.floor(n / 2) / n : 0) : 0.5;
      const d = ctx.sheet.total.ad * critOf(ctx);
      return { physical: (1 - MAGIC_SPLIT * split) * d, magic: MAGIC_SPLIT * split * d };
    },
    // Soul Unbound: a share of Yone's own damage (abilities and attacks) dealt again as true damage.
    late: true,
    damage: (ctx, w) => {
      const r = ctx.rank('E');
      if (r <= 0) return [];
      const attacks = w.autos * ctx.sheet.total.ad * critOf(ctx) * (0.75 * ctx.mult('physical') + 0.25 * ctx.mult('magic'));
      return [{ source: 'E · Soul Unbound', true: rankValue(E_STORE, r) * unboundShare(ctx, w) * (ctx.dealtAbility + attacks) }];
    },
  },
  options: [
    {
      id: 'eDuration',
      label: 'Soul Unbound: return after (s)',
      type: 'number',
      default: E_DURATION,
      min: E_MIN_RECAST,
      max: E_DURATION,
      step: 0.5,
      affects: ['damage'],
      help: 'Spirit form lasts up to 5 s; the marks detonate when Yone returns.',
    },
    {
      id: 'qStartStacks',
      label: 'Mortal Steel stacks at fight start',
      type: 'number',
      default: 0,
      min: 0,
      max: 2,
      step: 1,
      affects: ['damage'],
      help: 'Gathering Storm stacks built on minions beforehand (2 = the Q3 dash is ready).',
    },
    {
      id: 'wShield',
      label: 'Spirit Cleave shield (one champion hit) in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Soul Unbound stores damage from Yone’s attacks and abilities only (not items or runes).',
    'Spirit Cleave doesn’t crit.',
  ],
  modifiers: () => [
    // As Yasuo: crit chance doubled, excess over 100% → 0.5 AD per 1%, crit damage × 0.95.
    { stat: 'critChance', op: 'mul', value: 2, stage: 2, kind: 'kit', source: 'Way of the Hunter' },
    {
      stat: 'ad',
      op: 'add',
      value: (s) => EXCESS_CRIT_TO_AD * Math.max(0, s.total.critChance - 100),
      stage: 2.2,
      kind: 'kit',
      source: 'Way of the Hunter',
    },
    {
      stat: 'critChance',
      op: 'add',
      value: (s) => -Math.max(0, s.total.critChance - 100),
      stage: 2.2,
      kind: 'kit',
      source: 'Way of the Hunter',
    },
    {
      stat: 'critDamage',
      op: 'add',
      value: (s) => -(1 - CRIT_DAMAGE_MOD) * (100 * BASE_CRIT_DAMAGE + s.total.critDamage),
      stage: 2.2,
      kind: 'kit',
      source: 'Way of the Hunter',
    },
  ],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return; // Mortal Steel's strike doesn't switch swords
      const s = sim.state(st);
      const azakana = s.azakana;
      s.azakana = !azakana;
      if (!azakana) return;
      // Azakana sword: half the attack becomes magic damage (it crits too).
      h.basic.multiplier *= 1 - MAGIC_SPLIT;
      h.addOnHit({
        source: 'Passive · Azakana (magic)',
        effectId: ID,
        type: 'magic',
        raw: MAGIC_SPLIT * sim.sheet.total.ad * sim.critMultiplier(),
        tags: ['basic'],
        slot: 'P',
      });
    },
    onDamage(sim, d) {
      const s = sim.state(st);
      if (s.eUntil < 0 || sim.t > s.eUntil + 1e-9 || d.slot === 'E') return;
      if (d.effectId !== ID && d.effectId !== 'basic') return;
      s.eStored += rankValue(E_STORE, sim.rank('E')) * d.final;
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('wShield') || ctx.rank('W') <= 0) return undefined;
    const shield = wShield(ctx.sheet);
    return { shield, describe: () => [`Spirit Cleave shield (one champion hit): ${fmt(shield)}`] };
  },
};

export const yone: ChampionKit = {
  key: 'Yone',
  effect,
  passive: {
    name: 'Way of the Hunter',
    icon: kitIcon('Yone', 'P'),
    describe(sheet) {
      return [
        `Crit chance doubled: ${fmt(sheet.total.critChance)}% (over 100% → 0.5 bonus AD per 1%)`,
        `Crit damage ×${CRIT_DAMAGE_MOD}: ${fmt(100 * totalCritDamage(sheet), 2)}% of AD`,
        'Every second attack (Azakana sword) deals 50% of its damage as magic.',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['E', 'Q', 'AA', 'Q', 'AA', 'W', 'Q', 'R', 'AA', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'W', 'AA'],
  abilities: {
    /**
     * Mortal Steel: thrust dealing 25–125 (+105% AD) physical damage (the AD part crits),
     * applying on-hit to the first target. On hit, gain a Gathering Storm stack for 6 s
     * (max 2); at 2 stacks Yone dashes and knocks up for 0.75 s. Cooldown 4 s and cast time
     * scale with bonus attack speed (static cooldown).
     */
    Q: {
      slot: 'Q',
      name: 'Mortal Steel',
      icon: kitIcon('Yone', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      noHaste: true,
      cooldown: (_rank, sheet) => (sheet ? qCooldown(sheet) : Q_CD),
      lockout: (_rank, sheet, sim) => (sheet ? castTime(Q_CAST, sheet) : Q_CAST) + (sim && whirlwindReady(sim) ? Q3_DASH : 0),
      analytic: {
        damage: (rank, ctx) => ({ physical: rankValue(Q_BASE, rank) + Q_AD * ctx.sheet.total.ad * critOf(ctx) }),
        attacks: 1,
        cc: 1 / 3,
        immobilize: 1 / 3,
        dash: 1 / 3,
        lockout: (_rank, ctx) => castTime(Q_CAST, ctx.sheet) + Q3_DASH / 3,
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const q3 = whirlwindReady(sim);
        if (q3 || sim.t > s.qStacksUntil) s.qStacks = 0;
        if (q3) sim.dash();
        sim.schedule(castTime(Q_CAST, sim.sheet) + (q3 ? Q3_DASH : 0), () => {
          if (!sim.target.targetable) return;
          // The first target takes basic damage and on-hit effects (wiki).
          sim.strike(hit(ID, 'Q', q3 ? 'Q · Mortal Steel (dash)' : 'Q · Mortal Steel', 'physical', qDamage(rank, sim), ['basic']), {
            isAttack: false, // applies on-hit, not a basic attack
          });
          if (q3) sim.applyCC('knockup', Q3_KNOCKUP);
          else {
            if (sim.t > s.qStacksUntil) s.qStacks = 0;
            s.qStacks = Math.min(2, s.qStacks + 1);
            s.qStacksUntil = sim.t + Q_STACK_DURATION;
          }
        });
      },
      describe(rank, sheet) {
        const ad = sheet.total.ad;
        return [
          `Physical damage: ${fmt(rankValue(Q_BASE, rank) + Q_AD * ad)} (crit ${fmt(rankValue(Q_BASE, rank) + Q_AD * ad * totalCritDamage(sheet))}), applies on-hit`,
          `Cooldown ${fmt(qCooldown(sheet), 2)} s, cast time ${fmt(castTime(Q_CAST, sheet), 3)} s; third cast dashes and knocks up`,
        ];
      },
    },
    /**
     * Spirit Cleave: cone dealing 5–25 (+4–6% max health) physical and the same magic damage
     * (10–50 (+8–12%) total); shield of 40–90 by level (+65% bonus AD) for 1.5 s, +100% for
     * the first champion hit. Cooldown 14 s and cast time scale with bonus attack speed.
     */
    W: {
      slot: 'W',
      name: 'Spirit Cleave',
      icon: kitIcon('Yone', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      noHaste: true,
      cooldown: (_rank, sheet) => (sheet ? wCooldown(sheet) : W_CD),
      lockout: (_rank, sheet) => (sheet ? castTime(W_CAST, sheet) : W_CAST),
      analytic: {
        damage: (rank, ctx) => [
          { source: 'W · Spirit Cleave (physical)', physical: wDamage(rank, ctx.target.maxHealth) / 2, aoe: true },
          { source: 'W · Spirit Cleave (magic)', magic: wDamage(rank, ctx.target.maxHealth) / 2, aoe: true },
        ],
        hits: 2,
        lockout: (_rank, ctx) => castTime(W_CAST, ctx.sheet),
        restore: (_rank, ctx) => [{ type: 'shield', amount: wShield(ctx.sheet), inEhp: ctx.opt<boolean>('wShield') }],
      },
      cast(sim, rank) {
        sim.schedule(castTime(W_CAST, sim.sheet), () => {
          if (!sim.target.targetable) return;
          shield(sim, 'Yone', 'W', 'W · Spirit Cleave', wShield(sim.sheet), { inEhp: sim.opt<boolean>(ID, 'wShield') });
          const half = wDamage(rank, sim.target.maxHp) / 2;
          sim.deal(hit(ID, 'W', 'W · Spirit Cleave (physical)', 'physical', half, ['ability', 'aoe']));
          sim.deal(hit(ID, 'W', 'W · Spirit Cleave (magic)', 'magic', half, ['ability', 'aoe']));
        });
      },
      describe(rank, sheet, target) {
        return [
          `Mixed damage: ${fmt(wDamage(rank, target.maxHealth))} (half physical, half magic)`,
          `Cooldown ${fmt(wCooldown(sheet), 2)} s; shield ${fmt(wShield(sheet))} (one champion hit)`,
        ];
      },
    },
    /**
     * Soul Unbound: dash in spirit form for 5 s. Marks store 25–35% of the post-mitigation
     * damage Yone deals to champions; when he returns (recast or after 5 s) each mark deals
     * the stored amount as true damage. Cooldown starts on return.
     */
    E: {
      slot: 'E',
      name: 'Soul Unbound',
      icon: kitIcon('Yone', 'E'),
      maxRank: 5,
      targetsEnemy: false, // only repeats damage dealt by other actions
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DASH,
      analytic: {
        damage: () => ({}),
        hits: 0,
        dash: 1,
        cycleExtra: (_rank, ctx) => eDurationOf(ctx),
      },
      cast(sim) {
        sim.dash();
        const s = sim.state(st);
        const id = ++s.eCast;
        const duration = Math.max(E_MIN_RECAST, Math.min(E_DURATION, Number(sim.opt<number>(ID, 'eDuration'))));
        s.eUntil = sim.t + duration;
        s.eStored = 0;
        // Hold the cooldown until the return (detonate() starts it).
        sim.setCooldownRemaining('E', sim.cooldownRemaining('E') + duration);
        sim.schedule(duration, () => detonate(sim, id));
      },
      describe(rank) {
        return [`Stores ${fmt(rankValue(E_STORE, rank) * 100, 1)}% of damage dealt for 5 s, repeated as true damage`];
      },
    },
    /**
     * Fate Sealed: after 0.75 s, strikes all enemies in a line for 200/400/600 (+80% bonus AD),
     * half physical and half magic, blinks behind the last champion and knocks them up.
     */
    R: {
      slot: 'R',
      name: 'Fate Sealed',
      icon: kitIcon('Yone', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'R · Fate Sealed (magic)', magic: rDamage(rank, ctx.sheet) / 2, aoe: true },
          { source: 'R · Fate Sealed (physical)', physical: rDamage(rank, ctx.sheet) / 2, aoe: true },
        ],
        hits: 2,
        cc: 1,
        immobilize: 1,
        dash: 1,
      },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          sim.dash();
          if (!sim.target.targetable) return;
          const half = rDamage(rank, sim.sheet) / 2;
          sim.deal(hit(ID, 'R', 'R · Fate Sealed (magic)', 'magic', half, ['ability', 'aoe']));
          sim.deal(hit(ID, 'R', 'R · Fate Sealed (physical)', 'physical', half, ['ability', 'aoe']));
          sim.applyCC('knockup', 1);
        });
      },
      describe(rank, sheet) {
        return [`Mixed damage: ${fmt(rDamage(rank, sheet))} (half physical, half magic)`];
      },
    },
  },
};
