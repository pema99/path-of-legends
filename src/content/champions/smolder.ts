/**
 * Smolder — numbers from CommunityDragon game data (reference/kits/Smolder.json, 16.24),
 * mechanics and timings from the League Wiki.
 */
import { attacksPerSecond, bonus, simState, totalCritDamage, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Smolder';

// Dragon Practice
const P_Q = 0.25; // magic damage per stack on Q
const P_Q_CRIT = 1.4;
const P_W = 0.55; // on W's explosion
const P_E = 0.08; // per E bolt
const P_E_CRIT = 0.75;

const Q_BASE = [60, 70, 80, 90, 100];
const Q_BONUS_AD = 1.3;
const Q_CRIT = 0.75;
const Q_CD = [5.5, 5, 4.5, 4, 3.5];
const Q_WINDUP = 0.261; // cast time = attack windup: 0.261 s at base attack speed (wiki)
const Q_BASE_AS = 0.638;
const Q_TRAVEL = 0.2;
const Q_TIER3 = 225;
const Q_BURN_AD = 0.00025; // of max health per bonus AD (2.5% per 100)
const Q_BURN_STACK = 0.00005; // per stack (0.5% per 100)
const Q_BURN_DURATION = 3;
const Q_EXECUTE = 0.065;
const BURN = 'smolder.burn';

const W_BASE = [60, 70, 80, 90, 100];
const W_BONUS_AD = 0.6;
const W_EXPLOSION = [25, 50, 75, 100, 125];
const W_EXPLOSION_BONUS_AD = 0.5;
const W_EXPLOSION_AP = 0.8;
const W_CD = [14, 13, 12, 11, 10];
const W_CAST = 0.35;
const W_TRAVEL = 0.3;

const E_BASE = [10, 15, 20, 25, 30];
const E_AD = 0.3; // total AD
const E_BOLTS = 5;
const E_BOLTS_PER_STACK = 0.01;
const E_CD = [24, 22, 20, 18, 16];
const E_DURATION = 1.25;

const R_BASE = [150, 250, 350];
const R_SWEETSPOT = 1.5;
const R_CD = [120, 110, 100];
const R_CAST = 0.75;
const R_TRAVEL = 0.65; // Mom's wave from 600 units behind Smolder, at 1700

/** Dragon Practice stacks from the options: a rate × game time, or a fixed count. */
export function stacksOf(sim: SimApi) {
  const n =
    sim.opt<string>(ID, 'stackMode') === 'fixed'
      ? sim.opt<number>(ID, 'stacks')
      : sim.opt<number>(ID, 'stacksPerMinute') * sim.setting<number>('gameMinute');
  return Math.max(0, Math.floor(n));
}

/** 1 + ratio × crit chance × (crit damage − 1): Smolder's crit-scaled terms. */
const critScale = (s: StatSheet, ratio: number) =>
  1 + ratio * Math.min(1, s.total.critChance / 100) * (totalCritDamage(s) - 1);

export const qPhysical = (rank: number, s: StatSheet) => (rankValue(Q_BASE, rank) + Q_BONUS_AD * bonus(s, 'ad')) * critScale(s, Q_CRIT);
export const qMagic = (stacks: number, s: StatSheet) => P_Q * stacks * critScale(s, P_Q_CRIT);
/** Tier 3 burn: total fraction of max health as true damage over 3 s. */
export const burnPct = (stacks: number, s: StatSheet) => Q_BURN_AD * bonus(s, 'ad') + Q_BURN_STACK * stacks;
const wGlob = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + W_BONUS_AD * bonus(s, 'ad');
const wExplosion = (rank: number, s: StatSheet) =>
  rankValue(W_EXPLOSION, rank) + W_EXPLOSION_BONUS_AD * bonus(s, 'ad') + W_EXPLOSION_AP * s.total.ap;
const eBolt = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_AD * s.total.ad;
export const eBolts = (stacks: number) => Math.floor(E_BOLTS + E_BOLTS_PER_STACK * stacks);
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + bonus(s, 'ad') + s.total.ap;

const burnState = simState(() => ({ id: 0 }));

const stacksAt = (ctx: AnalyticContext) =>
  Math.max(0, Math.floor(ctx.opt<string>('stackMode') === 'fixed' ? ctx.opt<number>('stacks') : ctx.opt<number>('stacksPerMinute') * ctx.setting<number>('gameMinute')));

const effect: Effect = {
  id: ID,
  name: 'Smolder',
  kind: 'kit',
  analytic: {},
  assumptions: ['gameMinute'],
  options: [
    {
      id: 'stackMode',
      label: 'Dragon Practice stacks',
      type: 'select',
      default: 'time',
      choices: [
        { value: 'time', label: 'From game time' },
        { value: 'fixed', label: 'Fixed number' },
      ],
      affects: ['damage'],
      help: '"From game time" uses stacks per minute × the game time setting. Q evolves at 25 / 125 / 225 stacks.',
    },
    {
      id: 'stacksPerMinute',
      label: 'Stacks per minute (from game time)',
      type: 'number',
      default: 8,
      min: 0,
      max: 20,
      step: 0.5,
      affects: ['damage'],
    },
    {
      id: 'stacks',
      label: 'Stacks (fixed number)',
      type: 'number',
      default: 125,
      min: 0,
      max: 1000,
      step: 5,
      affects: ['damage'],
    },
    {
      id: 'rSweetspot',
      label: 'MMOOOMMMM! hits the target with the center (+50%)',
      type: 'boolean',
      default: false,
      affects: ['damage'],
    },
  ],
  notes: [
    'Stacks gained during the fight are not added.',
    'Super Scorcher Breath’s explosion (25 stacks) and fireballs (125) hit other enemies, not the target.',
  ],
  hooks: {
    onDamage(sim, dealt) {
      if (dealt.source === 'Q · Super Scorcher Breath' || dealt.source === 'Q · Dragon Practice')
        sim.heal(0.5 * (sim.sheet.total.lifeSteal / 100) * dealt.final, { source: 'Life steal', effectId: ID, power: false });
      // 225 stacks: champions that drop below 6.5% max health while burning are executed.
      const t = sim.target;
      if (dealt.source === 'Q · Execute' || !t.hasDebuff(BURN)) return;
      if (t.hp > 0 && t.hp <= Q_EXECUTE * t.maxHp) sim.deal(hit(ID, 'Q', 'Q · Execute', 'true', t.hp));
    },
  },
};

export const smolder: ChampionKit = {
  key: 'Smolder',
  effect,
  passive: {
    name: 'Dragon Practice',
    icon: kitIcon('Smolder', 'P'),
    describe(sheet) {
      return [
        `Per 100 stacks: Q +${fmt(100 * P_Q * critScale(sheet, P_Q_CRIT))} magic, W +${fmt(100 * P_W)} magic, E +${fmt(100 * P_E * critScale(sheet, P_E_CRIT))} magic per bolt`,
        'One stack per ability hit on a champion.',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['W', 'Q', 'AA', 'Q', 'R', 'AA', 'Q'],
  defaultPriority: ['R', 'Q', 'W', 'AA'],
  abilities: {
    // "Smolder belches flame, dealing 60–100 (+130% bonus AD) physical damage [+0–75% with crit
    // chance] + 25% × stacks magic damage [crit-scaled ×1.4]. 225 stacks: burns the target for
    // 2.5% per 100 bonus AD (+0.5% per 100 stacks) max health true damage over 3 s; champions
    // below 6.5% max health while burning are executed." Cast time = attack windup.
    Q: {
      slot: 'Q',
      name: 'Super Scorcher Breath',
      icon: kitIcon('Smolder', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: (_rank, sheet) => (sheet ? (Q_WINDUP * Q_BASE_AS) / attacksPerSecond(sheet) : Q_WINDUP),
      analytic: {
        damage: (rank, ctx) => {
          const s = ctx.sheet;
          const n = stacksAt(ctx);
          return [
            { source: 'Q · Super Scorcher Breath', physical: qPhysical(rank, s) },
            { source: 'Q · Dragon Practice', magic: n > 0 ? qMagic(n, s) : 0 },
            { source: 'Q · Burn', true: n >= Q_TIER3 ? burnPct(n, s) * ctx.target.maxHealth : 0 },
          ];
        },
        hits: 2,
      },
      cast(sim, rank) {
        const stacks = stacksOf(sim);
        const delay = (Q_WINDUP * Q_BASE_AS) / attacksPerSecond(sim.sheet) + Q_TRAVEL;
        sim.schedule(delay, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Super Scorcher Breath', 'physical', qPhysical(rank, sim.sheet)));
          if (stacks > 0) sim.deal(hit(ID, 'Q', 'Q · Dragon Practice', 'magic', qMagic(stacks, sim.sheet)));
          if (stacks < Q_TIER3) return;
          const st = sim.state(burnState);
          const id = ++st.id;
          const perSecond = (burnPct(stacks, sim.sheet) / Q_BURN_DURATION) * sim.target.maxHp;
          sim.target.setDebuff(BURN, Q_BURN_DURATION);
          for (let i = 1; i <= Q_BURN_DURATION; i++)
            sim.schedule(i, () => {
              if (st.id !== id || !sim.target.targetable) return;
              sim.deal(hit(ID, 'Q', 'Q · Burn', 'true', perSecond, ['ability', 'dot']));
            }, 'dot');
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(qPhysical(rank, sheet))} + Dragon Practice magic (${fmt(P_Q * critScale(sheet, P_Q_CRIT), 2)} per stack)`,
          `225 stacks: burn ${fmt(Q_BURN_AD * bonus(sheet, 'ad') * 100, 2)}% (+0.5% per 100 stacks) max health true over 3 s; execute below 6.5%`,
        ];
      },
    },
    // "Smolder sneezes, dealing 60–100 (+60% bonus AD) physical damage. Hitting champions causes
    // an explosion, dealing 25–125 (+50% bonus AD) (+80% AP) physical + 55% × stacks magic."
    W: {
      slot: 'W',
      name: 'Achooo!',
      icon: kitIcon('Smolder', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'W · Achooo!', physical: wGlob(rank, ctx.sheet) },
          { source: 'W · Explosion', physical: wExplosion(rank, ctx.sheet), aoe: true },
          { source: 'W · Dragon Practice', magic: P_W * stacksAt(ctx), aoe: true },
        ],
        hits: 3,
        cc: 1,
      },
      cast(sim, rank) {
        const stacks = stacksOf(sim);
        sim.schedule(W_CAST + W_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Achooo!', 'physical', wGlob(rank, sim.sheet)));
          sim.deal(hit(ID, 'W', 'W · Explosion', 'physical', wExplosion(rank, sim.sheet), ['ability', 'aoe']));
          if (stacks > 0) sim.deal(hit(ID, 'W', 'W · Dragon Practice', 'magic', P_W * stacks, ['ability', 'aoe']));
          sim.applyCC('slow', 1.5);
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(wGlob(rank, sheet))} + explosion ${fmt(wExplosion(rank, sheet))}`,
          `Explosion: + ${fmt(P_W, 2)} magic per stack`,
        ];
      },
    },
    // "Smolder takes flight for 1.25 s, bombarding the lowest health enemy 5 (+1 per 100 stacks,
    // rounded down) times for 10–30 (+30% AD) physical + 8% × stacks magic [crit-scaled ×0.75]."
    // Casting another ability ends the flight, so it is treated as a 1.25 s channel.
    E: {
      slot: 'E',
      name: 'Flap, Flap, Flap',
      icon: kitIcon('Smolder', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DURATION,
      analytic: {
        damage: (rank, ctx) => {
          const n = stacksAt(ctx);
          const bolts = eBolts(n);
          return [
            { source: 'E · Flap, Flap, Flap', physical: bolts * eBolt(rank, ctx.sheet) },
            { source: 'E · Dragon Practice', magic: n > 0 ? bolts * P_E * n * critScale(ctx.sheet, P_E_CRIT) : 0 },
          ];
        },
        hits: (_rank, ctx) => 2 * eBolts(stacksAt(ctx)),
        lockout: () => E_DURATION,
      },
      cast(sim, rank) {
        const stacks = stacksOf(sim);
        const n = eBolts(stacks);
        for (let i = 1; i <= n; i++)
          sim.schedule((i * E_DURATION) / n, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'E', 'E · Flap, Flap, Flap', 'physical', eBolt(rank, sim.sheet)));
            if (stacks > 0)
              sim.deal(hit(ID, 'E', 'E · Dragon Practice', 'magic', P_E * stacks * critScale(sim.sheet, P_E_CRIT)));
          });
      },
      describe(rank, sheet) {
        return [`Per bolt: ${fmt(eBolt(rank, sheet))} physical + ${fmt(P_E * critScale(sheet, P_E_CRIT), 3)} magic per stack; 5 bolts +1 per 100 stacks`];
      },
    },
    // "Smolder's mom breathes fire from above, dealing 150/250/350 (+100% bonus AD) (+100% AP)
    // physical damage. Enemies in the center take 150% damage instead."
    R: {
      slot: 'R',
      name: 'MMOOOMMMM!',
      icon: kitIcon('Smolder', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet) * (ctx.opt<boolean>('rSweetspot') ? R_SWEETSPOT : 1) }),
        aoe: true,
        cc: 1,
      },
      cast(sim, rank) {
        const mult = sim.opt<boolean>(ID, 'rSweetspot') ? R_SWEETSPOT : 1;
        sim.schedule(R_CAST + R_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · MMOOOMMMM!', 'physical', rDamage(rank, sim.sheet) * mult, ['ability', 'aoe']));
          if (mult > 1) sim.applyCC('slow', 2);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(rDamage(rank, sheet))} (center: ${fmt(rDamage(rank, sheet) * R_SWEETSPOT)})`];
      },
    },
  },
};
