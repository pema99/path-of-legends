/**
 * Wukong — values from CommunityDragon game data (reference/kits/MonkeyKing.json, 16.24),
 * mechanics from the League Wiki (V26.24).
 */
import { critFactor, uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type AnalyticWindow, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:MonkeyKing';

const P_MAX_STACKS = 5;

const Q_BASE = [20, 45, 70, 95, 120];
const Q_CD = [8, 7.5, 7, 6.5, 6];
const Q_SHRED = [0.1, 0.15, 0.2, 0.25, 0.3];
const Q_SHRED_DURATION = 3;
const Q_SHRED_DEBUFF = 'wukong.qShred';
/** Game data BuffDuration 6 (the wiki says 5 s). */
const Q_BUFF_DURATION = 6;
const Q_CDR_PER_ATTACK = 0.5;

const W_CD = [22, 21, 20, 19, 18];
/** Clone outgoing damage (V26.24: 35–55%). */
const W_CLONE_DAMAGE = [0.35, 0.4, 0.45, 0.5, 0.55];
const W_CLONE_DURATION = 4;

const E_BASE = [80, 120, 160, 200, 240];
const E_CD = [10, 9.25, 8.5, 7.75, 7];
const E_AS = [40, 45, 50, 55, 60];
const E_AS_DURATION = 5;
const E_DASH = 0.25;

const R_CD = [130, 120, 110];
const R_PCT_PER_SECOND = [0.04, 0.06, 0.08];
const R_AD_PER_SECOND = 1.375;
const R_TICK = 0.25;
const R_SPIN = 2;
const R_TICKS = R_SPIN / R_TICK;
const R_RECAST_WINDOW = 8;
const R_KNOCKUP = 0.6;

/** Stone Skin armor per stack (and the innate amount): 4.5–10 by level. */
export const stoneSkinArmor = (level: number) => byLevel(4.5, 10, level);
const qBonus = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.5 * bonus(s, 'ad');
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + s.total.ap;
/** One Cyclone tick: 1/1.5/2% max health + 34.375% AD. */
const rTick = (rank: number, s: StatSheet, maxHp: number) =>
  R_TICK * (rankValue(R_PCT_PER_SECOND, rank) * maxHp + R_AD_PER_SECOND * s.total.ad);

const st = simState(() => ({
  /** Crushing Blow empowerment waiting for Wukong's next attack (cast time identifies it). */
  qPending: false,
  qCastAt: -1,
  qRank: 0,
  /** The clone: generation, expiry, spin end, pending Crushing Blow. */
  cloneGen: 0,
  cloneUntil: -1,
  cloneSpinUntil: -1,
  cloneQ: false,
}));

const cloneAlive = (sim: SimApi) => sim.t <= sim.state(st).cloneUntil + 1e-9;

function reduceQ(sim: SimApi) {
  if (sim.rank('Q') > 0) sim.setCooldownRemaining('Q', sim.cooldownRemaining('Q') - Q_CDR_PER_ATTACK);
}

/** Armor reduction lands after the empowered hit's own damage. */
function shred(sim: SimApi, rank: number) {
  sim.state(st).qRank = rank;
  sim.schedule(0, () => sim.target.setDebuff(Q_SHRED_DEBUFF, Q_SHRED_DURATION));
}

function summonClone(sim: SimApi, rank: number) {
  const s = sim.state(st);
  const gen = ++s.cloneGen;
  s.cloneUntil = sim.t + W_CLONE_DURATION;
  s.cloneSpinUntil = -1;
  s.cloneQ = false;
  if (!sim.opt<boolean>(ID, 'cloneFights')) return;
  const pct = rankValue(W_CLONE_DAMAGE, rank);
  const onHit = sim.opt<boolean>(ID, 'cloneOnHit');
  const attack = () => {
    if (s.cloneGen !== gen || sim.t > s.cloneUntil + 1e-9) return;
    if (sim.t < s.cloneSpinUntil - 1e-9) {
      sim.schedule(s.cloneSpinUntil - sim.t, attack, 'dot');
      return;
    }
    if (sim.target.targetable) {
      const inst = hit(ID, 'W', 'W · Clone attacks', 'physical', pct * sim.sheet.total.ad * sim.critMultiplier(), ['basic']);
      if (onHit) sim.strike(inst, { isAttack: false, onHitScale: pct });
      else sim.deal(inst);
      if (s.cloneQ) {
        s.cloneQ = false;
        sim.deal(hit(ID, 'W', 'W · Clone Crushing Blow', 'physical', pct * qBonus(sim.rank('Q'), sim.sheet)));
        shred(sim, sim.rank('Q'));
      }
      reduceQ(sim);
    }
    sim.schedule(1 / attacksPerSecond(sim.sheet), attack, 'dot');
  };
  sim.schedule(1 / attacksPerSecond(sim.sheet), attack, 'dot');
}

/** One 2 s Cyclone by Wukong, and by his clone if it is alive. */
function cyclone(sim: SimApi, rank: number) {
  sim.blockAttacks(R_SPIN);
  const s = sim.state(st);
  const clone = cloneAlive(sim) && sim.opt<boolean>(ID, 'cloneFights') ? rankValue(W_CLONE_DAMAGE, sim.rank('W')) : 0;
  if (clone) s.cloneSpinUntil = sim.t + R_SPIN;
  let knocked = false;
  for (let i = 1; i <= R_TICKS; i++)
    sim.schedule(i * R_TICK, () => {
      if (!sim.target.targetable) return;
      const raw = rTick(rank, sim.sheet, sim.target.maxHp);
      sim.deal(hit(ID, 'R', 'R · Cyclone', 'physical', raw, ['ability', 'aoe']));
      if (clone) sim.deal(hit(ID, 'R', 'R · Clone Cyclone', 'physical', clone * raw, ['ability', 'aoe']));
      if (!knocked) {
        knocked = true;
        sim.applyCC('knockup', R_KNOCKUP);
      }
    });
}

const cloneFights = (ctx: AnalyticContext) => ctx.opt<boolean>('cloneFights');
const clonePct = (ctx: AnalyticContext) => rankValue(W_CLONE_DAMAGE, Math.max(1, ctx.rank('W')));
const cloneAttacks = (ctx: AnalyticContext) => Math.floor(W_CLONE_DURATION * attacksPerSecond(ctx.sheet) + 1e-9);
/** A combo's Cyclone spins while the clone is out (it spins along instead of attacking). */
const cloneSpins = (w: AnalyticWindow) => {
  const wt = w.castTimes?.W ?? [];
  return (w.castTimes?.R ?? []).filter((r) => wt.some((t) => r >= t && r <= t + W_CLONE_DURATION)).length;
};

const effect: Effect = {
  id: ID,
  name: 'Wukong',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const spinning = w.fresh ? Math.min(W_CLONE_DURATION, cloneSpins(w) * R_SPIN) * attacksPerSecond(ctx.sheet) : 0;
      const n = cloneFights(ctx) ? Math.max(0, (w.castsBySlot.W ?? 0) * cloneAttacks(ctx) - spinning) : 0;
      return [{ source: 'W · Clone attacks', physical: n * clonePct(ctx) * ctx.sheet.total.ad * critFactor(ctx.sheet), basic: true }];
    },
    shred: (ctx, type, w) =>
      type === 'physical' && ctx.rank('Q') > 0 ? { pct: rankValue(Q_SHRED, ctx.rank('Q')) * uptime(w.castsBySlot.Q ?? 0, w, Q_SHRED_DURATION) } : undefined,
    stats: (ctx, w) => {
      const r = ctx.rank('E');
      const up = r > 0 ? uptime(w.castsBySlot.E ?? 0, w, E_AS_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * rankValue(E_AS, r), kind: 'buff', source: 'Nimbus Strike' }] : [];
    },
    adjust: (ctx, w) => {
      if (cloneFights(ctx) && ctx.opt<boolean>('cloneOnHit')) w.attacks += (w.castsBySlot.W ?? 0) * cloneAttacks(ctx) * clonePct(ctx);
    },
  },
  options: [
    {
      id: 'stoneSkinStacks',
      label: 'Stone Skin stacks in eHP',
      type: 'number',
      default: P_MAX_STACKS,
      min: 0,
      max: P_MAX_STACKS,
      step: 1,
      affects: ['ehp'],
      help: 'One stack per hit on a champion, up to 5 (each adds 4.5–10 armor).',
    },
    {
      id: 'cloneFights',
      label: 'Warrior Trickster clone attacks the target',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'The clone attacks for 4 s at 35–55% damage and copies Cyclone if Wukong casts it while it lives.',
    },
    {
      id: 'cloneOnHit',
      label: 'Clone applies on-hit effects (at its damage %)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
  ],
  notes: [
    'Cyclone always spins its full 2 s on the target; the clone spins on the target too.',
    'If no attack follows Crushing Blow, its bonus damage is still counted.',
  ],
  modifiers(ctx) {
    return [{ stat: 'armor', op: 'add', value: stoneSkinArmor(ctx.level), kind: 'kit', source: 'Stone Skin' }];
  },
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return; // clone strikes handle themselves
      reduceQ(sim);
      const s = sim.state(st);
      if (!s.qPending) return;
      s.qPending = false;
      sim.restartCooldown('Q'); // cooldown starts after the empowered attack (wiki: post-effect)
      // The bonus is separate proc damage; it doesn't crit.
      h.addOnHit(hit(ID, 'Q', 'Q · Crushing Blow', 'physical', qBonus(sim.rank('Q'), sim.sheet)));
      shred(sim, sim.rank('Q'));
    },
    resistReduction(sim, type) {
      if (type === 'physical' && sim.target.hasDebuff(Q_SHRED_DEBUFF)) return { pct: rankValue(Q_SHRED, sim.state(st).qRank) };
      return undefined;
    },
  },
  defense(ctx) {
    const n = Math.max(0, Math.min(P_MAX_STACKS, Math.round(ctx.opt<number>('stoneSkinStacks'))));
    if (!n) return undefined;
    const armor = n * stoneSkinArmor(ctx.sheet.level);
    return { armor, describe: () => [`Stone Skin: ${n} stacks → +${fmt(armor, 1)} armor`] };
  },
};

export const monkeyKing: ChampionKit = {
  key: 'MonkeyKing',
  effect,
  passive: {
    name: 'Stone Skin',
    icon: kitIcon('MonkeyKing', 'P'),
    describe(_sheet, level) {
      const a = stoneSkinArmor(level);
      return [`+${fmt(a, 1)} armor; +${fmt(a, 1)} more per stack (hits on champions, up to 5: ${fmt(a * 6, 1)} total)`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'AA', 'Q', 'AA', 'W', 'R', 'R', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'W', 'AA'],
  abilities: {
    // Crushing Blow: "Wukong's next attack within 5 s gains range, deals 20–120 (+50% bonus AD)
    // bonus physical damage and reduces the target's armor by 10–30% for 3 s. Resets Wukong's and
    // his clone's attack timer. The cooldown is reduced by 0.5 s whenever Wukong or his clone
    // hits an enemy with an attack."
    Q: {
      slot: 'Q',
      name: 'Crushing Blow',
      icon: kitIcon('MonkeyKing', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ physical: qBonus(rank, ctx.sheet) }),
        resets: 1,
        // Each attack takes 0.5 s off it; it starts after the empowered attack.
        period: (_rank, ctx, cd) => cd / (1 + Q_CDR_PER_ATTACK * attacksPerSecond(ctx.sheet)) + 1 / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const castAt = sim.t;
        s.qPending = true;
        s.qCastAt = castAt;
        sim.resetAttack();
        if (cloneAlive(sim)) s.cloneQ = true;
        // No attack within one attack period (combo without AA, analytical mode): count the bonus.
        sim.schedule(Math.min(Q_BUFF_DURATION, 1 / attacksPerSecond(sim.sheet)), () => {
          if (!s.qPending || s.qCastAt !== castAt) return;
          s.qPending = false;
          sim.restartCooldown('Q'); // cooldown starts after the empowered attack (wiki: post-effect)
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Crushing Blow', 'physical', qBonus(rank, sim.sheet)));
          shred(sim, rank);
        });
      },
      describe(rank, sheet) {
        return [
          `Next attack: +${fmt(qBonus(rank, sheet))} physical, resets the attack timer`,
          `Target armor −${fmt(rankValue(Q_SHRED, rank) * 100)}% for 3 s`,
        ];
      },
    },
    // Warrior Trickster: "Wukong becomes invisible for 1 s and dashes, leaving a clone for 4 s that
    // attacks nearby enemies and deals 35–55% of Wukong's damage. The clone gains Crushing Blow and
    // Nimbus Strike's attack speed and casts Cyclone whenever Wukong does."
    W: {
      slot: 'W',
      name: 'Warrior Trickster',
      icon: kitIcon('MonkeyKing', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0, dash: 1 },
      cast(sim, rank) {
        sim.dash();
        summonClone(sim, rank);
      },
      describe(rank, sheet) {
        const pct = rankValue(W_CLONE_DAMAGE, rank);
        return [`Clone for 4 s: ${fmt(pct * 100)}% damage (attack ${fmt(pct * sheet.total.ad)} physical)`];
      },
    },
    // Nimbus Strike: "Wukong dashes to the target, dealing 80–240 (+100% AP) magic damage (clones
    // also strike up to two nearby enemies) and gains 40–60% bonus attack speed for 5 s."
    E: {
      slot: 'E',
      name: 'Nimbus Strike',
      icon: kitIcon('MonkeyKing', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DASH,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), dash: 1 },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(E_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Nimbus Strike', 'magic', eDamage(rank, sim.sheet)));
          sim.setBuff(
            'wukong.nimbus',
            [{ stat: 'attackSpeed', op: 'add', value: rankValue(E_AS, rank), kind: 'buff', source: 'Nimbus Strike' }],
            E_AS_DURATION,
          );
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}; +${fmt(rankValue(E_AS, rank))}% attack speed for 5 s`];
      },
    },
    // Cyclone: "Wukong spins for 2 s, dealing 8/12/16% of the target's max health (+275% AD)
    // physical damage in ticks every 0.25 s and knocking up for 0.6 s once. Recastable after 1 s
    // within 8 s of the first cast."
    R: {
      slot: 'R',
      name: 'Cyclone',
      icon: kitIcon('MonkeyKing', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      // Casting a basic ability ends the spin early; the kit always spins fully.
      lockout: () => R_SPIN,
      analytic: {
        // Two spins (the recast), with the clone spinning along if it is out.
        damage: (rank, ctx, w) => {
          const spin = R_TICKS * rTick(rank, ctx.sheet, ctx.target.maxHealth);
          const clone = !cloneFights(ctx) ? 0 : w.fresh ? (clonePct(ctx) * cloneSpins(w)) / Math.max(1, w.castsBySlot.R ?? 1) : 2 * clonePct(ctx) * uptime(w.castsBySlot.W ?? 0, w, W_CLONE_DURATION);
          return [
            { source: 'R · Cyclone', physical: 2 * spin, aoe: true },
            { source: 'R · Clone Cyclone', physical: clone * spin, aoe: true },
          ];
        },
        hits: 2 * R_TICKS,
        cc: 2,
        immobilize: 2,
        lockout: () => 2 * R_SPIN,
      },
      cast(sim, rank) {
        cyclone(sim, rank);
      },
      recast: {
        window: R_RECAST_WINDOW,
        cooldownOnRecast: true,
        lockout: () => R_SPIN,
        cast(sim, rank) {
          cyclone(sim, rank);
        },
      },
      describe(rank, sheet, target) {
        const pct = rankValue(R_PCT_PER_SECOND, rank) * R_SPIN;
        return [
          `Per spin: ${fmt(pct * 100)}% max health + ${fmt(R_AD_PER_SECOND * R_SPIN * sheet.total.ad)} = ${fmt(R_TICKS * rTick(rank, sheet, target.maxHealth))} physical`,
          'Recast for a second spin within 8 s.',
        ];
      },
    },
  },
};
