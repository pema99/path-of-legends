/**
 * Ivern — numbers from CommunityDragon game data (reference/kits/Ivern.json, 16.24),
 * mechanics from the League Wiki.
 */
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Ivern';

const Q_BASE = [80, 125, 170, 215, 260];
const Q_CD = [14, 13, 12, 11, 10];
const Q_ROOT = [1.6, 1.7, 1.8, 1.9, 2];
const Q_CAST = 0.25;
const Q_TRAVEL = 0.5; // ~650 units at 1300

const W_BASE = [20, 30, 40, 50, 60];
const W_RECHARGE = 20; // one charge per 20 s (3 charges; ammo isn't modelled)
const W_CAST = 0.25;
const BRUSH_DURATION = 45;

const E_SHIELD = [75, 110, 145, 180, 215];
const E_BASE = [70, 90, 110, 130, 150];
const E_CD = [11, 10, 9, 8, 7];
const E_DELAY = 2;

const R_CD = [140, 130, 120];
const R_CAST = 0.5;
const DAISY_AD = [70, 100, 130];
const DAISY_BONUS_AS = [30, 45, 60];
const DAISY_BASE_AS = 0.75; // 0.75 × (1 + 30/45/60%) = 0.975 / 1.088 / 1.2 (wiki)
const SMASH_BASE = [90, 140, 190];
const SMASH_HITS = 3;
const SMASH_CHARGE = 0.625;
const SMASH_CD = 3;

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.8 * s.total.ap;
const wBolt = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + 0.3 * s.total.ap;
const eShield = (rank: number, s: StatSheet) => (rankValue(E_SHIELD, rank) + 0.6 * s.total.ap);
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + 0.8 * s.total.ap;
export const daisyAttack = (rank: number, s: StatSheet) => rankValue(DAISY_AD, rank) + 0.15 * s.total.ap;
export const daisySmash = (rank: number, s: StatSheet) => rankValue(SMASH_BASE, rank) + 0.5 * s.total.ap;
const daisyAS = (rank: number) => DAISY_BASE_AS * (1 + rankValue(DAISY_BONUS_AS, rank) / 100);

const st = simState(() => ({ brushUntil: -1, daisyGen: 0 }));

/** Is Ivern standing in brush (Brushmaker bolts on his attacks)? */
function inBrush(sim: SimApi) {
  const mode = sim.opt<string>(ID, 'brush');
  if (mode === 'always') return true;
  if (mode === 'never') return false;
  return sim.t <= sim.state(st).brushUntil;
}

function summonDaisy(sim: SimApi, rank: number) {
  const s = sim.state(st);
  const gen = ++s.daisyGen;
  const until = sim.t + Math.max(0, sim.opt<number>(ID, 'daisyDuration'));
  const interval = 1 / daisyAS(rank);
  let hits = 0;
  let smashReadyAt = 0;
  const attack = () => {
    if (s.daisyGen !== gen || sim.t > until + 1e-9) return;
    let next = interval;
    if (sim.target.targetable) {
      // Her attacks apply Ivern's on-hit effects (and Brushmaker bolts); damage is Ivern's.
      sim.strike(hit(ID, 'R', 'R · Daisy attacks', 'physical', daisyAttack(rank, sim.sheet), ['ability', 'aoe']), { isAttack: false });
      hits++;
      // Daisy Smash: the third consecutive hit on a champion sends a shockwave (3 s cooldown).
      if (hits >= SMASH_HITS && sim.t >= smashReadyAt - 1e-9) {
        hits = 0;
        smashReadyAt = sim.t + SMASH_CD;
        sim.deal(hit(ID, 'R', 'R · Daisy Smash', 'magic', daisySmash(rank, sim.sheet), ['ability', 'aoe']));
        sim.applyCC('knockup', 1);
        next += SMASH_CHARGE;
      }
    }
    sim.schedule(next, attack, 'dot');
  };
  sim.schedule(interval, attack, 'dot');
}

/** Attacks in the brush: always, never, or after casting Brushmaker (45 s, recast every 20 s). */
const brushShare = (ctx: AnalyticContext, w: AnalyticWindow) => {
  const mode = ctx.opt<string>('brush');
  if (mode === 'always') return 1;
  if (mode === 'never') return 0;
  return w.used.has('W') ? 1 : 0;
};
/** Daisy on the target for the chosen time: attacks, and a Smash after every 3 (3 s cooldown, 0.625 s charge). */
function daisy(rank: number, ctx: AnalyticContext) {
  const T = Math.max(0, ctx.opt<number>('daisyDuration'));
  const interval = 1 / daisyAS(rank);
  const cycle = Math.max(SMASH_HITS * interval, SMASH_CD) + SMASH_CHARGE;
  const smashes = Math.floor(T / cycle + 1e-9);
  return { attacks: Math.floor((T - smashes * SMASH_CHARGE) / interval + 1e-9), smashes };
}

const effect: Effect = {
  id: ID,
  name: 'Ivern',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => (ctx.rank('W') > 0 ? [{ source: 'W · Brushmaker', magic: w.attacks * brushShare(ctx, w) * wBolt(ctx.rank('W'), ctx.sheet), onHit: true }] : {}),
  },
  options: [
    {
      id: 'brush',
      label: 'Ivern fights in brush (Brushmaker bolts)',
      type: 'select',
      default: 'cast',
      choices: [
        { value: 'cast', label: 'After casting Brushmaker' },
        { value: 'always', label: 'Whole fight' },
        { value: 'never', label: 'Never' },
      ],
      affects: ['damage'],
    },
    {
      id: 'daisyDuration',
      label: 'Daisy fights the target for (s)',
      type: 'number',
      default: 10,
      min: 0,
      max: 45,
      step: 1,
      affects: ['damage'],
      help: 'Daisy lives up to 45 s. How long after the summon she keeps attacking the target.',
    },
    {
      id: 'eSelf',
      label: 'Triggerseed shield on Ivern in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Daisy stays on the target for the chosen time: no walking or retargeting.',
    'Brushmaker has one charge per 20 s (in game, 3 charges).',
  ],
  hooks: {
    onAttack(sim, h) {
      const rank = sim.rank('W');
      if (rank <= 0 || !inBrush(sim)) return;
      h.addOnHit(hit(ID, 'W', 'W · Brushmaker', 'magic', wBolt(rank, sim.sheet), ['onHit']));
    },
  },
  defense(ctx) {
    const rank = ctx.rank('E');
    if (!ctx.opt<boolean>('eSelf') || rank <= 0) return undefined;
    const shield = eShield(rank, ctx.sheet);
    return { shield, describe: () => [`Triggerseed: ${fmt(shield)} shield`] };
  },
};

export const ivern: ChampionKit = {
  key: 'Ivern',
  effect,
  passive: {
    name: 'Friend of the Forest',
    icon: kitIcon('Ivern', 'P'),
    describe() {
      return ['Can’t attack non-epic monsters; frees jungle camps with groves (no effect on any metric).'];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['W', 'R', 'Q', 'AA', 'E', 'AA', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'E', 'AA'],
  abilities: {
    // "Ivern conjures a vine dealing 80–260 (+80% AP) magic damage and rooting for 1.6–2 s.
    // Recast: dash to the rooted target."
    Q: {
      slot: 'Q',
      name: 'Rootcaller',
      icon: kitIcon('Ivern', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Rootcaller', 'magic', qDamage(rank, sim.sheet)));
          sim.applyCC('root', rankValue(Q_ROOT, rank));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}, root ${fmt(rankValue(Q_ROOT, rank), 1)} s`];
      },
    },
    // "Passive: in brush (and 3 s after leaving it), Ivern's attacks deal 20–60 (+30% AP) bonus
    // magic damage. Active: create a patch of brush for 45 s (3 charges, 20 s recharge)."
    W: {
      slot: 'W',
      name: 'Brushmaker',
      icon: kitIcon('Ivern', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_RECHARGE,
      lockout: () => W_CAST,
      analytic: { damage: () => ({}), hits: 0 },
      // Only worth casting when Ivern isn't already in his brush.
      canCast: (sim) => sim.opt<string>(ID, 'brush') === 'cast' && sim.t > sim.state(st).brushUntil,
      cast(sim) {
        sim.state(st).brushUntil = sim.t + W_CAST + BRUSH_DURATION;
      },
      describe(rank, sheet) {
        return [`In brush: attacks deal +${fmt(wBolt(rank, sheet))} magic damage`];
      },
    },
    // "Ivern shields an ally (or himself) for 75–215 (+60% AP) for 2 s. After 2 s the seed
    // explodes, dealing 70–150 (+80% AP) magic damage and slowing nearby enemies."
    E: {
      slot: 'E',
      name: 'Triggerseed',
      icon: kitIcon('Ivern', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
        restore: (rank, ctx) => [{ type: 'shield', amount: eShield(rank, ctx.sheet), ally: true }],
      },
      cast(sim, rank) {
        shield(sim, 'Ivern', 'E', 'E · Triggerseed', eShield(rank, sim.sheet), { ally: true });
        sim.schedule(E_DELAY, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Triggerseed', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 2);
        });
      },
      describe(rank, sheet) {
        return [`Shield: ${fmt(eShield(rank, sheet))} for 2 s`, `Explosion after 2 s: ${fmt(eDamage(rank, sheet))} magic`];
      },
    },
    // "Ivern summons Daisy for up to 45 s: 70/100/130 (+15% AP) attack damage, 0.975/1.088/1.2
    // attack speed; her attacks apply Ivern's on-hit effects. Her third consecutive attack on a
    // champion sends a shockwave for 90/140/190 (+50% AP) magic damage, knocking up for 1 s
    // (3 s cooldown)."
    R: {
      slot: 'R',
      name: 'Daisy!',
      icon: kitIcon('Ivern', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => {
          const d = daisy(rank, ctx);
          return [
            { source: 'R · Daisy attacks', physical: d.attacks * daisyAttack(rank, ctx.sheet), aoe: true },
            { source: 'R · Daisy Smash', magic: d.smashes * daisySmash(rank, ctx.sheet), aoe: true },
          ];
        },
        hits: (rank, ctx) => daisy(rank, ctx).attacks + daisy(rank, ctx).smashes,
        attacks: (rank, ctx) => daisy(rank, ctx).attacks,
        cc: 2,
        immobilize: 2,
      },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => summonDaisy(sim, rank));
      },
      describe(rank, sheet) {
        return [
          `Daisy: ${fmt(daisyAttack(rank, sheet))} physical per attack at ${fmt(daisyAS(rank), 3)} attacks/s`,
          `Daisy Smash (every 3rd hit, 3 s cooldown): ${fmt(daisySmash(rank, sheet))} magic + 1 s knockup`,
        ];
      },
    },
  },
};
