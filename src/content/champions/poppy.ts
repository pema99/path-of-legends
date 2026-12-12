/**
 * Poppy — numbers from CommunityDragon game data (reference/kits/Poppy.json, 16.24),
 * mechanics from the League Wiki.
 */
import { attackProcs } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type StatSheet } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Poppy';

const Q_BASE = [30, 55, 80, 105, 130];
const Q_BAD = 0.75;
const Q_PCT = [0.07, 0.075, 0.08, 0.085, 0.09];
const Q_CD = [8, 7, 6, 5, 4];
const Q_CAST = 0.3325;
const Q_DELAY = 1;

const W_RESIST = 0.16;
const W_LOW_HEALTH = 40; // % health below which the bonus doubles
const W_CD = [20, 18, 16, 14, 12];

const E_BASE = [40, 60, 80, 100, 120];
const E_BAD = 0.6;
const E_STUN = [1.6, 1.7, 1.8, 1.9, 2];
const E_CD = [14, 13, 12, 11, 10];
const E_HIT = 0.25; // 1800-speed dash over ≤ 475 units
const E_WALL = 0.2; // carrying the target into the wall

const R_BASE = [200, 300, 400];
const R_BAD = 0.9;
const R_QUICK_RATIO = 0.5;
const R_CD = [140, 120, 100];
const R_CAST = 0.35;
const R_CHARGE = 1;

/** Iron Ambassador: 20–180 magic by level (game data; the wiki's curve reaches 198.82). */
export const bucklerDamage = (level: number) => byLevel(20, 180, level);
/** Cooldown 16 s, 12 s from level 7, 8 s from level 13. */
const bucklerCd = (level: number) => (level >= 13 ? 8 : level >= 7 ? 12 : 16);
/** Shield on pickup: 11–20% max health by level (game data; wiki 21.06%). */
const bucklerShield = (s: StatSheet) => byLevel(0.11, 0.2, s.level) * s.total.health;

const qDamage = (rank: number, s: StatSheet, maxHp: number) =>
  rankValue(Q_BASE, rank) + Q_BAD * bonus(s, 'ad') + rankValue(Q_PCT, rank) * maxHp;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_BAD * bonus(s, 'ad');
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_BAD * bonus(s, 'ad');

const pState = simState((sim) => ({ readyAt: sim.opt<boolean>(ID, 'bucklerReady') ? 0 : bucklerCd(sim.level) }));

const effect: Effect = {
  id: ID,
  name: 'Poppy',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · Iron Ambassador', magic: attackProcs(w, bucklerCd(ctx.level), ctx.opt<boolean>('bucklerReady')) * bucklerDamage(ctx.level) }],
    restore: (ctx, w) =>
      ctx.opt<boolean>('bucklerShield')
        ? [{ type: 'shield', source: 'Passive · Iron Ambassador', amount: attackProcs(w, bucklerCd(ctx.level), ctx.opt<boolean>('bucklerReady')) * bucklerShield(ctx.sheet), inEhp: true }]
        : [],
  },
  assumptions: ['selfHealthPct'],
  options: [
    {
      id: 'bucklerReady',
      label: 'Iron Ambassador ready at fight start',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'bucklerShield',
      label: 'Buckler picked up (shield in eHP)',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: 'Picking up the buckler shields Poppy for 11–20% of her max health for 3 s.',
    },
    {
      id: 'qSecondHit',
      label: 'Hammer Shock: target still in the zone when it ruptures',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'eWall',
      label: 'Heroic Charge pushes the target into a wall',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'rCharged',
      label: 'Keeper’s Verdict fully charged',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'Off: quick cast for half damage. Charged knocks the target far away (the combo continues as if it stayed).',
    },
  ],
  notes: ['Steadfast Presence’s resists double with your health setting below 40% (not as health drops in a fight).'],
  modifiers(ctx) {
    if (ctx.rank('W') <= 0) return [];
    const pct = W_RESIST * (ctx.setting<number>('selfHealthPct') < W_LOW_HEALTH ? 2 : 1);
    return (['armor', 'mr'] as const).map((stat) => ({
      stat,
      op: 'mul' as const,
      value: 1 + pct,
      stage: 2,
      kind: 'kit' as const,
      source: 'Steadfast Presence',
    }));
  },
  hooks: {
    onAttack(sim, h) {
      const st = sim.state(pState);
      if (!h.basic || sim.t + 1e-9 < st.readyAt) return;
      st.readyAt = sim.t + bucklerCd(sim.level);
      h.addOnHit(hit(ID, 'P', 'Passive · Iron Ambassador', 'magic', bucklerDamage(sim.level), ['proc']));
      if (sim.opt<boolean>(ID, 'bucklerShield')) shield(sim, 'Poppy', 'P', 'Passive · Iron Ambassador', bucklerShield(sim.sheet), { inEhp: true });
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('bucklerShield')) return undefined;
    const shield = bucklerShield(ctx.sheet);
    return { shield, describe: () => [`Iron Ambassador buckler: ${fmt(shield)} shield`] };
  },
};

export const poppy: ChampionKit = {
  key: 'Poppy',
  effect,
  passive: {
    name: 'Iron Ambassador',
    icon: kitIcon('Poppy', 'P'),
    describe(sheet, level) {
      return [
        `Next attack throws the buckler: +${fmt(bucklerDamage(level))} magic damage (cooldown ${bucklerCd(level)} s)`,
        `Picking it up: ${fmt(bucklerShield(sheet))} shield for 3 s`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['AA', 'E', 'AA', 'Q', 'AA', 'R'],
  defaultPriority: ['R', 'Q', 'E', 'AA'],
  abilities: {
    // "Poppy slams her hammer: 30–130 (+75% bonus AD) (+7–9% target max health) physical damage.
    // The zone ruptures after 1 s, dealing the same damage again."
    Q: {
      slot: 'Q',
      name: 'Hammer Shock',
      icon: kitIcon('Poppy', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet, ctx.target.maxHealth) * (ctx.opt<boolean>('qSecondHit') ? 2 : 1) }),
        aoe: true,
        hits: 2,
        cc: 1,
      },
      cast(sim, rank) {
        const strike = (source: string) => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', source, 'physical', qDamage(rank, sim.sheet, sim.target.maxHp), ['ability', 'aoe']));
          sim.applyCC('slow', 0.5);
        };
        sim.schedule(Q_CAST, () => strike('Q · Hammer Shock'));
        if (sim.opt<boolean>(ID, 'qSecondHit')) sim.schedule(Q_CAST + Q_DELAY, () => strike('Q · Hammer Shock (rupture)'));
      },
      describe(rank, sheet, target) {
        return [
          `Physical damage: ${fmt(qDamage(rank, sheet, target.maxHealth))} per hit, twice ` +
            `(${fmt(rankValue(Q_BASE, rank) + Q_BAD * bonus(sheet, 'ad'))} + ${fmt(rankValue(Q_PCT, rank) * 100, 1)}% max health)`,
        ];
      },
    },
    // "Passive: +16% armor and MR, doubled below 40% health. Active: movement speed and stops
    // enemy dashes (70–230 (+70% AP) magic damage to dashing enemies)." The active needs the enemy
    // to dash, so it adds no damage here.
    W: {
      slot: 'W',
      name: 'Steadfast Presence',
      icon: kitIcon('Poppy', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return [`Passive: +${fmt(W_RESIST * 100)}% armor and magic resist (${fmt(2 * W_RESIST * 100)}% below 40% health)`];
      },
    },
    // "Poppy dashes to the target: 40–120 (+60% bonus AD) physical damage, carrying it. Into a
    // wall: the same damage again and a 1.6–2 s stun."
    E: {
      slot: 'E',
      name: 'Heroic Charge',
      icon: kitIcon('Poppy', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: (_rank, _sheet, sim) => (sim && !sim.opt<boolean>(ID, 'eWall') ? E_HIT : E_HIT + E_WALL),
      analytic: {
        damage: (rank, ctx) => ({ physical: eDamage(rank, ctx.sheet) * (ctx.opt<boolean>('eWall') ? 2 : 1) }),
        hits: (_rank, ctx) => (ctx.opt<boolean>('eWall') ? 2 : 1),
        dash: 1,
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(E_HIT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Heroic Charge', 'physical', eDamage(rank, sim.sheet)));
        });
        if (sim.opt<boolean>(ID, 'eWall'))
          sim.schedule(E_HIT + E_WALL, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'E', 'E · Heroic Charge (wall)', 'physical', eDamage(rank, sim.sheet)));
            sim.applyCC('stun', rankValue(E_STUN, rank));
          });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDamage(rank, sheet))}, again on wall impact (stun ${fmt(rankValue(E_STUN, rank), 1)} s)`];
      },
    },
    // "Quick cast: 100/150/200 (+45% bonus AD) physical, knock-up 1 s. Charged (1 s): 200/300/400
    // (+90% bonus AD) physical, knocking enemies back far."
    R: {
      slot: 'R',
      name: 'Keeper’s Verdict',
      icon: kitIcon('Poppy', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: (_rank, _sheet, sim) => (sim?.opt<boolean>(ID, 'rCharged') ? R_CHARGE + R_CAST : R_CAST),
      analytic: {
        damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet) * (ctx.opt<boolean>('rCharged') ? 1 : R_QUICK_RATIO) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        const charged = sim.opt<boolean>(ID, 'rCharged');
        sim.schedule(charged ? R_CHARGE + R_CAST : R_CAST, () => {
          if (!sim.target.targetable) return;
          const raw = rDamage(rank, sim.sheet) * (charged ? 1 : R_QUICK_RATIO);
          sim.deal(hit(ID, 'R', 'R · Keeper’s Verdict', 'physical', raw, ['ability', 'aoe']));
          sim.applyCC('knockup', charged ? 2 : 1);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(rDamage(rank, sheet) * R_QUICK_RATIO)} quick, ${fmt(rDamage(rank, sheet))} charged`];
      },
    },
  },
};
