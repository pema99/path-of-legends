/**
 * Morgana — values from CommunityDragon game data (reference/kits/Morgana.json, 16.24),
 * mechanics from the League Wiki (V26.24).
 */
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon, shield } from './shared';

const ID = 'kit:Morgana';

const Q_BASE = [80, 135, 190, 245, 300];
const Q_ROOT = [2, 2.25, 2.5, 2.75, 3];
const Q_CD = 10;
const Q_CAST = 0.25;
const Q_TRAVEL = 0.5; // 1200 speed over ~600 units

/** Game data: 18–70 (+20% AP) per second, ticking every 0.5 s for 5 s (10 ticks). */
const W_PER_SECOND = [18, 31, 44, 57, 70];
const W_TICK = 0.5;
const W_MAX_TICKS = 10;
const W_CD = 12;
const W_CAST = 0.25;
/** Soul Siphon: each ability damage instance reduces Tormented Shadow's cooldown by 5% of its total. */
const W_REFUND = 0.05;

const E_SHIELD = [100, 155, 210, 265, 320];
const E_CD = [26, 23.5, 21, 18.5, 16];

const R_BASE = [200, 275, 350];
const R_CD = [120, 110, 100];
const R_STUN = [1.5, 1.75, 2];
const R_CAST = 0.35;
const R_TETHER = 3;

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.9 * s.total.ap;
/** Minimum Tormented Shadow tick (before the missing-health bonus, up to +100%). */
export const wTick = (rank: number, s: StatSheet) => W_TICK * (rankValue(W_PER_SECOND, rank) + 0.2 * s.total.ap);
const eShield = (rank: number, s: StatSheet) => rankValue(E_SHIELD, rank) + 0.7 * s.total.ap;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + 0.8 * s.total.ap;

/** Cast id for Tormented Shadow: a new cast replaces the old (they don't stack). */
const st = simState(() => ({ wId: 0 }));

const missingFraction = (sim: SimApi) => Math.min(1, Math.max(0, 1 - sim.target.hp / sim.target.maxHp));

const wTicksOf = (ctx: AnalyticContext) => Math.max(1, Math.min(W_MAX_TICKS, Math.round(ctx.opt<number>('wTicks'))));
const rTether = (ctx: AnalyticContext) => ctx.opt<boolean>('rTether');

const effect: Effect = {
  id: ID,
  name: 'Morgana',
  kind: 'kit',
  analytic: {
    late: true,
    // Soul Siphon heals 18% of ability damage.
    restore: (ctx) => [{ type: 'heal', source: 'P · Soul Siphon', amount: 0.18 * ctx.dealtAbility }],
  },
  options: [
    {
      id: 'wTicks',
      label: 'Tormented Shadow ticks on the target (of 10)',
      type: 'number',
      default: 6,
      min: 1,
      max: W_MAX_TICKS,
      step: 1,
      affects: ['damage'],
      help: 'The pool lasts 5 s, ticking every 0.5 s; a rooted target stays about 5–6 ticks.',
    },
    {
      id: 'rTether',
      label: 'Soul Shackles tether holds 3 s (second hit and stun)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'eSelf',
      label: 'Black Shield on Morgana in eHP (magic damage only)',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: ['Soul Siphon’s cooldown refund counts every damage instance of Morgana’s abilities on the target.'],
  hooks: {
    onDamage(sim, d) {
      // Tormented Shadow passive: each Soul Siphon trigger (ability damage to a champion).
      if (d.effectId === ID && d.final > 0 && sim.rank('W') > 0) sim.refundCooldown('W', W_REFUND);
      if (d.effectId === ID && d.tags.includes('ability')) heal(sim, 'Morgana', 'P', 'P · Soul Siphon', 0.18 * d.final);
    },
  },
  defense(ctx) {
    const rank = ctx.rank('E');
    if (!ctx.opt<boolean>('eSelf') || rank <= 0) return undefined;
    const shield = eShield(rank, ctx.sheet);
    return { magicShield: shield, describe: () => [`Black Shield: ${fmt(shield)} magic shield`] };
  },
};

export const morgana: ChampionKit = {
  key: 'Morgana',
  effect,
  passive: {
    name: 'Soul Siphon',
    icon: kitIcon('Morgana', 'P'),
    describe() {
      return [
        'Heals for 18% of ability damage dealt to champions.',
        'Each trigger reduces Tormented Shadow’s cooldown by 5%.',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['Q', 'W', 'R', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'AA', 'E'],
  abilities: {
    // Dark Binding: "Morgana fires a bolt that deals 80–300 (+90% AP) magic damage to the first
    // enemy hit and roots it for 2–3 s."
    Q: {
      slot: 'Q',
      name: 'Dark Binding',
      icon: kitIcon('Morgana', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Dark Binding', 'magic', qDamage(rank, sim.sheet)));
          sim.applyCC('root', rankValue(Q_ROOT, rank));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}; root ${fmt(rankValue(Q_ROOT, rank), 2)} s`];
      },
    },
    // Tormented Shadow: "A pool for 5 s that ticks on cast and every 0.5 s for 9–35 (+10% AP)
    // magic damage, increased by up to 100% based on the target's missing health. Passive: Soul
    // Siphon triggers reduce the cooldown by 5%."
    W: {
      slot: 'W',
      name: 'Tormented Shadow',
      icon: kitIcon('Morgana', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: wTicksOf(ctx) * wTick(rank, ctx.sheet) * (1 + Math.max(0, 1 - ctx.targetHp)) }),
        aoe: true,
        hits: (_rank, ctx) => wTicksOf(ctx),
        // Each of its ticks takes 5% off its cooldown.
        period: (_rank, ctx, cd) => cd * Math.max(0.3, 1 - W_REFUND * wTicksOf(ctx)),
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const id = ++s.wId;
        const ticks = Math.max(1, Math.min(W_MAX_TICKS, Math.round(sim.opt<number>(ID, 'wTicks'))));
        for (let i = 0; i < ticks; i++)
          sim.schedule(
            W_CAST + i * W_TICK,
            () => {
              if (s.wId !== id || !sim.target.targetable) return;
              const raw = wTick(rank, sim.sheet) * (1 + missingFraction(sim));
              sim.deal(hit(ID, 'W', 'W · Tormented Shadow', 'magic', raw, ['ability', 'dot', 'aoe']));
            },
            'dot',
          );
      },
      describe(rank, sheet) {
        const t = wTick(rank, sheet);
        return [`Per tick: ${fmt(t, 1)}–${fmt(2 * t, 1)} magic (by missing health); 10 ticks: ${fmt(10 * t)}–${fmt(20 * t)}`];
      },
    },
    // Black Shield: "Shields an ally or Morgana for 5 s, absorbing 100–320 (+70% AP) magic damage
    // and blocking crowd control." eHP only.
    E: {
      slot: 'E',
      name: 'Black Shield',
      icon: kitIcon('Morgana', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [{ type: 'shield', amount: eShield(rank, ctx.sheet), ally: !ctx.opt<boolean>('eSelf'), inEhp: ctx.opt<boolean>('eSelf') }],
      },
      cast(sim, rank) {
        const self = sim.opt<boolean>(ID, 'eSelf');
        shield(sim, 'Morgana', 'E', 'E · Black Shield', eShield(rank, sim.sheet), self ? { inEhp: true } : { ally: true });
      },
      describe(rank, sheet) {
        return [`Magic shield: ${fmt(eShield(rank, sheet))} for 5 s`];
      },
    },
    // Soul Shackles: "Tethers nearby enemy champions, dealing 200/275/350 (+80% AP) magic damage
    // and slowing them. After 3 s, tethered enemies take the same damage again and are stunned for
    // 1.5/1.75/2 s."
    R: {
      slot: 'R',
      name: 'Soul Shackles',
      icon: kitIcon('Morgana', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) * (rTether(ctx) ? 2 : 1) }),
        aoe: true,
        hits: (_rank, ctx) => (rTether(ctx) ? 2 : 1),
        cc: 2,
        immobilize: 1,
      },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Soul Shackles', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', R_TETHER);
          if (!sim.opt<boolean>(ID, 'rTether')) return;
          sim.schedule(R_TETHER, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'R', 'R · Soul Shackles stun', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
            sim.applyCC('stun', rankValue(R_STUN, rank));
          });
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))} on cast, ${fmt(rDamage(rank, sheet))} more and a ${fmt(rankValue(R_STUN, rank), 2)} s stun after 3 s`];
      },
    },
  },
};
