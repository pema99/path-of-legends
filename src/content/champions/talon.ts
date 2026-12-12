/**
 * Talon — numbers from CommunityDragon game data (reference/kits/Talon.json, 16.24),
 * mechanics from the League Wiki.
 */
import { BASE_CRIT_DAMAGE, bonus, simState, totalCritDamage, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Talon';

const WOUND = 'talon.wound';
const WOUND_MAX = 3;
const WOUND_DURATION = 6;
const BLEED = 'talon.bleed';
const BLEED_DURATION = 2;
const BLEED_TICKS = 16; // every 0.125 s
const BLEED_AD = 2.1;

const Q_BASE = [65, 85, 105, 125, 145];
const Q_CD = [8, 7.5, 7, 6.5, 6];
const Q_CRIT = 1.5; // EnhancedDamageMod, + bonus crit damage
const Q_CAST = 0.25;

const W_OUT = [50, 60, 70, 80, 90];
const W_OUT_AD = 0.4;
const W_RET = [60, 90, 120, 150, 180];
const W_RET_AD = 0.9;
const W_CD = [9, 8.5, 8, 7.5, 7];
const W_CAST = 0.25;
const W_OUT_HIT = 0.2; // outgoing blades reach the target (~500 units at 2500 speed)
const W_RET_HIT = 1.1; // blades reach max range (0.26 s), linger 0.7 s, fly back

const E_CD = 2; // DisplayCD (per-terrain cooldown aside)

const R_BASE = [90, 135, 180];
const R_CD = [100, 80, 60];
const R_DURATION = 2.5;
const R_MIN_LIFETIME = 0.8;
const R_OUT_HIT = 0.2; // ring expands at 2400 speed
const R_RET_TRAVEL = 0.15; // blades converge at 4000 speed

/** Blade's End total bleed: 80–280 (game data, linear by level; wiki: 80–303.5) + 210% bonus AD. */
export const bleedDamage = (sheet: StatSheet) => byLevel(80, 280, sheet.level) + BLEED_AD * bonus(sheet, 'ad');
const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + bonus(sheet, 'ad');
/** Melee Noxian Diplomacy crits for 150% + bonus crit damage (game data). */
export const qCritMult = (sheet: StatSheet) => Q_CRIT + (totalCritDamage(sheet) - BASE_CRIT_DAMAGE);
const wOut = (rank: number, sheet: StatSheet) => rankValue(W_OUT, rank) + W_OUT_AD * bonus(sheet, 'ad');
const wRet = (rank: number, sheet: StatSheet) => rankValue(W_RET, rank) + W_RET_AD * bonus(sheet, 'ad');
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + bonus(sheet, 'ad');

/** Q casts so far (for "first Q leaps"); Shadow Assault's blades waiting to converge. */
const st = simState(() => ({ qCasts: 0, rId: 0, rActive: false, rCastAt: -1, rRank: 1 }));

/** Abilities apply one Wound per pass; no Wounds while the target bleeds. */
function wound(sim: SimApi) {
  if (sim.target.hasDebuff(BLEED)) return;
  sim.target.addStacks(WOUND, 1, WOUND_MAX, WOUND_DURATION);
}

/** Shadow Assault's blades converge (attack, Q, or expiry), after their 0.8 s minimum lifetime. */
function converge(sim: SimApi) {
  const s = sim.state(st);
  if (!s.rActive) return;
  s.rActive = false;
  const rank = s.rRank;
  const delay = Math.max(0, s.rCastAt + R_MIN_LIFETIME - sim.t) + R_RET_TRAVEL;
  sim.schedule(delay, () => {
    if (!sim.target.targetable) return;
    sim.deal(hit(ID, 'R', 'R · Shadow Assault', 'physical', rDamage(rank, sim.sheet), ['ability', 'aoe']));
    wound(sim);
  });
}

/** Noxian Diplomacy casts in melee range (crits): all, none, or all but the first. */
function meleeShare(ctx: AnalyticContext, w: AnalyticWindow) {
  const mode = ctx.opt<string>('qMode');
  if (mode === 'melee') return 1;
  if (mode !== 'firstLeap') return 0;
  const n = w.castTimes?.Q?.length;
  return n === undefined ? 1 : n > 0 ? (n - 1) / n : 0;
}
/**
 * Blade's End bleeds: Q, W (each pass) and R (each pass) wound (not while bleeding); at 3, the
 * next attack bleeds. Followed along a combo; a third of the wounds in a rotation.
 */
function bleeds(ctx: AnalyticContext, w: AnalyticWindow) {
  const passes = ctx.opt<boolean>('wReturn') ? 2 : 1;
  if (!w.castTimes) return Math.min(w.autos, ((w.castsBySlot.Q ?? 0) + passes * (w.castsBySlot.W ?? 0) + 2 * (w.castsBySlot.R ?? 0)) / WOUND_MAX);
  const ev: { t: number; wound: boolean }[] = (w.autoTimes ?? []).map((t) => ({ t, wound: false }));
  for (const t of w.castTimes.Q ?? []) ev.push({ t: t + Q_CAST, wound: true });
  for (const t of w.castTimes.W ?? []) {
    ev.push({ t: t + W_CAST + W_OUT_HIT, wound: true });
    if (passes > 1) ev.push({ t: t + W_CAST + W_RET_HIT, wound: true });
  }
  for (const t of w.castTimes.R ?? []) {
    ev.push({ t: t + R_OUT_HIT, wound: true });
    const next = (w.autoTimes ?? []).concat(w.castTimes.Q ?? []).filter((x) => x > t).sort((a, b) => a - b)[0] ?? t + R_DURATION;
    ev.push({ t: Math.max(next, t + R_MIN_LIFETIME) + R_RET_TRAVEL, wound: true });
  }
  ev.sort((a, b) => a.t - b.t);
  let stacks = 0;
  let last = -Infinity;
  let bleedUntil = -Infinity;
  let n = 0;
  for (const e of ev) {
    if (e.t > last + WOUND_DURATION) stacks = 0;
    if (e.wound) {
      if (e.t >= bleedUntil) {
        stacks = Math.min(WOUND_MAX, stacks + 1);
        last = e.t;
      }
    } else if (stacks >= WOUND_MAX && e.t >= bleedUntil) {
      stacks = 0;
      bleedUntil = e.t + BLEED_DURATION;
      n++;
    } else if (stacks > 0) last = e.t;
  }
  return n;
}

const effect: Effect = {
  id: ID,
  name: 'Talon',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: "Passive · Blade's End", physical: bleeds(ctx, w) * bleedDamage(ctx.sheet) }],
  },
  options: [
    {
      id: 'qMode',
      label: 'Noxian Diplomacy range',
      type: 'select',
      default: 'firstLeap',
      choices: [
        { value: 'firstLeap', label: 'First Q leaps, later ones in melee (crit)' },
        { value: 'melee', label: 'Always in melee range (crit)' },
        { value: 'leap', label: 'Always leaps (no crit)' },
      ],
      affects: ['damage'],
    },
    {
      id: 'wReturn',
      label: 'Rake: returning blades hit too',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
  ],
  notes: ['Rake and Shadow Assault hit with fixed travel times (Rake returns ~1.1 s after its cast).'],
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(st);
      if (s.rActive) converge(sim); // the attack breaks stealth and the blades converge
      if (!h.basic) return;
      const stacks = sim.target.getStacks(WOUND);
      if (stacks >= WOUND_MAX && !sim.target.hasDebuff(BLEED)) {
        sim.target.clearStacks(WOUND);
        sim.target.setDebuff(BLEED, BLEED_DURATION);
        const total = bleedDamage(sim.sheet);
        for (let i = 1; i <= BLEED_TICKS; i++)
          sim.schedule(
            (i * BLEED_DURATION) / BLEED_TICKS,
            () => sim.deal(hit(ID, 'P', "Passive · Blade's End", 'physical', total / BLEED_TICKS, ['ability', 'dot'])),
            'dot',
          );
      } else if (stacks > 0) {
        sim.target.setStacks(WOUND, stacks, WOUND_DURATION); // attacks refresh Wound
      }
    },
  },
};

export const talon: ChampionKit = {
  key: 'Talon',
  effect,
  passive: {
    name: "Blade's End",
    icon: kitIcon('Talon', 'P'),
    describe(sheet) {
      return [
        `Abilities Wound (3 max, 6 s); an attack on 3 Wounds bleeds the target for ${fmt(bleedDamage(sheet))} physical over 2 s`,
        `= ${fmt(byLevel(80, 280, sheet.level))} (level) + 210% bonus AD`,
      ];
    },
  },
  defaultMaxOrder: ['W', 'Q', 'E'],
  defaultCombo: ['W', 'Q', 'AA', 'R', 'AA', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'AA'],
  abilities: {
    // "Talon leaps to the target dealing 65–145 (+100% bonus AD) physical damage. If cast in melee
    // range, he instead critically strikes for 150% damage. Resets Talon's basic attack timer."
    Q: {
      slot: 'Q',
      name: 'Noxian Diplomacy',
      icon: kitIcon('Talon', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx, w) => ({ physical: qDamage(rank, ctx.sheet) * (1 + meleeShare(ctx, w) * (qCritMult(ctx.sheet) - 1)) }),
        resets: 1,
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const mode = sim.opt<string>(ID, 'qMode');
        const melee = mode === 'melee' || (mode === 'firstLeap' && s.qCasts > 0);
        s.qCasts++;
        if (s.rActive) converge(sim);
        sim.schedule(Q_CAST, () => {
          if (!melee) sim.dash();
          if (!sim.target.targetable) return;
          const raw = qDamage(rank, sim.sheet) * (melee ? qCritMult(sim.sheet) : 1);
          sim.deal(hit(ID, 'Q', 'Q · Noxian Diplomacy', 'physical', raw));
          wound(sim);
          sim.resetAttack();
        });
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet);
        return [`Leap: ${fmt(d)} physical; melee: ${fmt(d * qCritMult(sheet))} (crit ×${fmt(qCritMult(sheet), 2)})`, 'Resets the attack timer'];
      },
    },
    // "Talon throws a volley of daggers dealing 50–90 (+40% bonus AD) physical damage, then they
    // return dealing 60–180 (+90% bonus AD). Each pass applies a Wound."
    W: {
      slot: 'W',
      name: 'Rake',
      icon: kitIcon('Talon', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'W · Rake', physical: wOut(rank, ctx.sheet), aoe: true },
          { source: 'W · Rake (return)', physical: ctx.opt<boolean>('wReturn') ? wRet(rank, ctx.sheet) : 0, aoe: true },
        ],
        hits: (_rank, ctx) => (ctx.opt<boolean>('wReturn') ? 2 : 1),
        cc: 1,
      },
      cast(sim, rank) {
        sim.schedule(W_CAST + W_OUT_HIT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Rake', 'physical', wOut(rank, sim.sheet), ['ability', 'aoe']));
          wound(sim);
        });
        if (!sim.opt<boolean>(ID, 'wReturn')) return;
        sim.schedule(W_CAST + W_RET_HIT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Rake (return)', 'physical', wRet(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 1);
          wound(sim);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(wOut(rank, sheet))} out + ${fmt(wRet(rank, sheet))} back = ${fmt(wOut(rank, sheet) + wRet(rank, sheet))}`];
      },
    },
    // "Talon vaults over terrain." No damage.
    E: {
      slot: 'E',
      name: "Assassin's Path",
      icon: kitIcon('Talon', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => E_CD,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Vaults over terrain (no damage).'];
      },
    },
    // "Talon disperses a ring of blades dealing 90–180 (+100% bonus AD) physical damage and becomes
    // invisible for 2.5 s. When he attacks, casts Q, or the stealth ends, the blades converge, dealing
    // the damage again. Each pass applies a Wound."
    R: {
      slot: 'R',
      name: 'Shadow Assault',
      icon: kitIcon('Talon', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: { damage: (rank, ctx) => ({ physical: 2 * rDamage(rank, ctx.sheet) }), aoe: true, hits: 2 },
      cast(sim, rank) {
        const s = sim.state(st);
        const id = ++s.rId;
        s.rActive = true;
        s.rCastAt = sim.t;
        s.rRank = rank;
        sim.schedule(R_OUT_HIT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Shadow Assault', 'physical', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          wound(sim);
        });
        sim.schedule(R_DURATION, () => {
          if (s.rId === id) converge(sim);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(rDamage(rank, sheet))} per pass, ${fmt(2 * rDamage(rank, sheet))} total`];
      },
    },
  },
};
