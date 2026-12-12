/**
 * Jax — numbers from CommunityDragon game data (reference/kits/Jax.json, 16.24), mechanics
 * from the League Wiki.
 */
import { stacksOf, uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Jax';

// Relentless Assault
const P_MAX_STACKS = 8;
const P_DURATION = 2.5;

// Leap Strike
const Q_BASE = [65, 105, 145, 185, 225];
const Q_CD = [8, 7.5, 7, 6.5, 6];
const Q_LEAP = 0.25; // approximate dash time to a target at mid range (no data)

// Empower
const W_BASE = [50, 85, 120, 155, 190];
const W_AP = 0.6;
const W_CD = [7, 6, 5, 4, 3];
const W_WINDOW = 10;

// Counter Strike
const E_BASE = [40, 70, 100, 130, 160];
const E_AP = 0.7;
const E_MAX_HP = 0.04;
const E_PER_DODGE = 0.2;
const E_MAX_DODGES = 5;
const E_CD = [17, 15, 13, 11, 9];
const E_DURATION = 2;
const E_MIN_RECAST = 1;
const E_STUN = 1;

// Grandmaster-at-Arms
const R_PASSIVE = [75, 130, 185];
const R_PASSIVE_AP = 0.6;
const R_STACK_DURATION = 2.5;
const R_SWING = [100, 175, 250];
const R_CD = [110, 100, 90];
const R_CAST = 0.25;
const R_DURATION = 8;
const R_ARMOR = [45, 60, 75];
const R_ARMOR_AD = 0.4;
const R_MR_MULT = 0.6; // MR = 60% of the armor value
const R_BUFF = 'jax.r';

/** Relentless Assault attack speed per stack: 5% at level 1, +1.5% at levels 4/7/10/13/16. */
export const passiveAsPerStack = (level: number) => 5 + 1.5 * [4, 7, 10, 13, 16].filter((l) => level >= l).length;

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + bonus(sheet, 'ad');
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + W_AP * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet, maxHp: number, dodges: number) =>
  (rankValue(E_BASE, rank) + E_AP * sheet.total.ap + E_MAX_HP * maxHp) * (1 + E_PER_DODGE * Math.min(E_MAX_DODGES, dodges));
const rPassive = (rank: number, sheet: StatSheet) => rankValue(R_PASSIVE, rank) + R_PASSIVE_AP * sheet.total.ap;
const rSwing = (rank: number, sheet: StatSheet) => rankValue(R_SWING, rank) + sheet.total.ap;
const rArmor = (rank: number, sheet: StatSheet) => rankValue(R_ARMOR, rank) + R_ARMOR_AD * bonus(sheet, 'ad');

const st = simState(() => ({
  pStacks: 0,
  pUntil: -1,
  rStacks: 0,
  rUntil: -1,
  /** Empower waiting for the next attack or Leap Strike (identified by its cast time). */
  wPending: false,
  wCastAt: -1,
  wUntil: -1,
  /** Counter Strike in progress (id cancels the automatic trigger once recast). */
  eId: 0,
  eActive: false,
  eStart: -1,
}));

/** Consume a pending Empower: its magic damage as a separate instance. */
function consumeEmpower(sim: SimApi) {
  const s = sim.state(st);
  if (!s.wPending || sim.t > s.wUntil) return undefined;
  s.wPending = false;
  sim.restartCooldown('W'); // cooldown starts after the empowered attack (post-effect)
  return hit(ID, 'W', 'W · Empower', 'magic', wDamage(sim.rank('W'), sim.sheet));
}

function detonate(sim: SimApi, rank: number) {
  const s = sim.state(st);
  if (!s.eActive) return;
  s.eActive = false;
  if (!sim.target.targetable) return;
  const dodges = Number(sim.opt<number>(ID, 'eDodges'));
  sim.deal(hit(ID, 'E', 'E · Counter Strike', 'magic', eDamage(rank, sim.sheet, sim.target.maxHp, dodges), ['ability', 'aoe']));
  sim.applyCC('stun', E_STUN);
}

/** Grandmaster-at-Arms: every 3rd attack, every 2nd during the ultimate (8 s). */
const rProcs = (ctx: AnalyticContext, w: AnalyticWindow) => {
  if (ctx.rank('R') <= 0) return 0;
  const up = uptime(w.castsBySlot.R ?? 0, w, R_CAST + R_DURATION);
  const n = w.autos * ((1 - up) / 3 + up / 2);
  return w.fresh ? Math.floor(n) : n;
};
const dodgesOf = (ctx: AnalyticContext) => Number(ctx.opt<number>('eDodges'));

const effect: Effect = {
  id: ID,
  name: 'Jax',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'R · Grandmaster-at-Arms', magic: rProcs(ctx, w) * rPassive(Math.max(1, ctx.rank('R')), ctx.sheet), onHit: true }],
    stats: (ctx, w) => {
      const n = stacksOf(w.autos, w, P_DURATION, P_MAX_STACKS);
      return n > 0 ? [{ stat: 'attackSpeed', op: 'add', value: n * passiveAsPerStack(ctx.level), kind: 'kit', source: 'Relentless Assault' }] : [];
    },
  },
  options: [
    {
      id: 'eDodges',
      label: 'Attacks dodged by Counter Strike',
      type: 'number',
      default: 0,
      min: 0,
      max: E_MAX_DODGES,
      step: 1,
      affects: ['damage'],
      help: '+20% damage per dodged basic attack, up to +100%.',
    },
    {
      id: 'rResists',
      label: 'Grandmaster-at-Arms active resists in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: 'Bonus armor and MR for 8 s after the active hits a champion (one champion).',
    },
  ],
  notes: [
    'Relentless Assault and Grandmaster stacks expire all at once (in game: one at a time).',
    'Leap Strike lands 0.25 s after the cast and does not apply on-hit effects.',
    'If no attack follows Empower, its damage still counts (as if the attack landed).',
  ],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return; // only real basic attacks build stacks
      const s = sim.state(st);
      // Relentless Assault: attack speed per stack, refreshed by each attack.
      s.pStacks = sim.t > s.pUntil ? 1 : Math.min(P_MAX_STACKS, s.pStacks + 1);
      s.pUntil = sim.t + P_DURATION;
      sim.setBuff(
        'jax.passive',
        [{ stat: 'attackSpeed', op: 'add', value: s.pStacks * passiveAsPerStack(sim.level), kind: 'kit', source: 'Relentless Assault' }],
        P_DURATION,
      );
      // Empower.
      const w = consumeEmpower(sim);
      if (w) h.addOnHit(w);
      // Grandmaster-at-Arms passive: every 3rd attack (every 2nd while the active lasts).
      const rRank = sim.rank('R');
      if (rRank > 0) {
        if (sim.t > s.rUntil) s.rStacks = 0;
        const needed = sim.hasBuff(R_BUFF) ? 1 : 2;
        if (s.rStacks >= needed) {
          s.rStacks = 0;
          h.addOnHit(hit(ID, 'R', 'R · Grandmaster-at-Arms', 'magic', rPassive(rRank, sim.sheet), ['onHit']));
        } else {
          s.rStacks++;
          s.rUntil = sim.t + R_STACK_DURATION;
        }
      }
    },
  },
  defense(ctx) {
    const rank = ctx.rank('R');
    if (!ctx.opt<boolean>('rResists') || rank <= 0) return undefined;
    const armor = rArmor(rank, ctx.sheet);
    const mr = R_MR_MULT * armor;
    return { armor, mr, describe: () => [`Grandmaster-at-Arms: +${fmt(armor)} armor, +${fmt(mr)} MR`] };
  },
};

export const jax: ChampionKit = {
  key: 'Jax',
  effect,
  passive: {
    name: 'Relentless Assault',
    icon: kitIcon('Jax', 'P'),
    describe(_sheet, level) {
      const per = passiveAsPerStack(level);
      return [`Each attack: +${fmt(per, 1)}% attack speed for 2.5 s, up to 8 stacks (${fmt(per * P_MAX_STACKS)}%)`];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  // Counter Strike first, leap in, Empower as an attack reset, ult, then detonate E.
  defaultCombo: ['E', 'Q', 'AA', 'W', 'AA', 'R', 'E', 'AA', 'AA'],
  defaultPriority: ['R', 'E', 'W', 'Q', 'AA'],
  abilities: {
    // "Jax leaps to a unit. If it is an enemy, he deals 65–225 (+100% bonus AD) physical
    // damage." Consumes Empower.
    Q: {
      slot: 'Q',
      name: 'Leap Strike',
      icon: kitIcon('Jax', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_LEAP,
      analytic: { damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }), dash: 1 },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(Q_LEAP, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Leap Strike', 'physical', qDamage(rank, sim.sheet)));
          const w = consumeEmpower(sim);
          if (w) sim.deal(w);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // "Jax's next basic attack or Leap Strike within 10 s deals 50–190 (+60% AP) bonus magic
    // damage. Resets Jax's basic attack timer."
    W: {
      slot: 'W',
      name: 'Empower',
      icon: kitIcon('Jax', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }),
        resets: 1,
        cycleExtra: (_rank, ctx) => 0.25 / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const castAt = sim.t;
        s.wPending = true;
        s.wCastAt = castAt;
        s.wUntil = sim.t + W_WINDOW;
        sim.resetAttack();
        // Nothing consumed it within an attack period (no AA in the combo, analytical mode):
        // count the damage anyway.
        sim.schedule(Math.max(Q_LEAP, 1 / attacksPerSecond(sim.sheet)), () => {
          if (!s.wPending || s.wCastAt !== castAt) return;
          s.wPending = false;
          sim.restartCooldown('W');
          if (sim.target.targetable) sim.deal(hit(ID, 'W', 'W · Empower', 'magic', wDamage(rank, sim.sheet)));
        });
      },
      describe(rank, sheet) {
        return [`Next attack or Leap Strike: +${fmt(wDamage(rank, sheet))} magic; resets the attack timer`];
      },
    },
    // "Jax dodges all basic attacks for 2 s (recast after 1 s, or automatically at the end),
    // then deals 40–160 (+70% AP) (+4% target max health) magic damage around him and stuns
    // for 1 s; +20% per attack dodged, up to +100%." Cooldown starts when it ends.
    E: {
      slot: 'E',
      name: 'Counter Strike',
      icon: kitIcon('Jax', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet, ctx.target.maxHealth, dodgesOf(ctx)) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
        cycleExtra: () => E_MIN_RECAST,
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const id = ++s.eId;
        s.eActive = true;
        s.eStart = sim.t;
        sim.schedule(E_DURATION, () => {
          if (s.eId === id) detonate(sim, rank);
        });
      },
      recast: {
        window: E_DURATION,
        cooldownOnRecast: true,
        // The recast unlocks 1 s in: pressed earlier, it goes off as soon as it can (the cast
        // condition would otherwise make a combo skip it).
        cast(sim, rank) {
          const s = sim.state(st);
          const id = s.eId;
          const wait = Math.max(0, s.eStart + E_MIN_RECAST - sim.t);
          if (wait <= 1e-9) detonate(sim, rank);
          else
            sim.schedule(wait, () => {
              if (s.eId === id) detonate(sim, rank);
            });
        },
      },
      describe(rank, sheet, target) {
        const min = eDamage(rank, sheet, target.maxHealth, 0);
        return [`Magic damage: ${fmt(min)}–${fmt(2 * min)} (by attacks dodged), 1 s stun`];
      },
    },
    // "Passive: every third consecutive attack deals 75/130/185 (+60% AP) bonus magic damage.
    // Active: 100/175/250 (+100% AP) magic damage around Jax; if it hits a champion, 45/60/75
    // (+40% bonus AD) armor and 60% as much MR for 8 s, and the passive triggers every 2nd attack."
    R: {
      slot: 'R',
      name: 'Grandmaster-at-Arms',
      icon: kitIcon('Jax', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rSwing(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Grandmaster-at-Arms active', 'magic', rSwing(rank, sim.sheet), ['ability', 'aoe']));
          const armor = rArmor(rank, sim.sheet);
          sim.setBuff(
            R_BUFF,
            [
              { stat: 'armor', op: 'add', value: armor, kind: 'buff', source: 'Grandmaster-at-Arms' },
              { stat: 'mr', op: 'add', value: R_MR_MULT * armor, kind: 'buff', source: 'Grandmaster-at-Arms' },
            ],
            R_DURATION,
          );
        });
      },
      describe(rank, sheet) {
        return [
          `Every 3rd attack: +${fmt(rPassive(rank, sheet))} magic`,
          `Active: ${fmt(rSwing(rank, sheet))} magic; +${fmt(rArmor(rank, sheet))} armor, +${fmt(R_MR_MULT * rArmor(rank, sheet))} MR for 8 s`,
        ];
      },
    },
  },
};
