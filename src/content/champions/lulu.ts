/**
 * Lulu — numbers from CommunityDragon game data (reference/kits/Lulu.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Lulu/*).
 */
import { uptime } from '../../engine/analytic';
import type { AnalyticContext, ChampionKit, Effect, StatSheet } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Lulu';

const PIX_BOLTS = 3;

const Q_BASE = [60, 95, 130, 165, 200];
const Q_CD = 7;
const Q_CAST = 0.25;
const Q_SECOND_BOLT = 0.5; // DoubleHitBonus: enemies take 50% damage from the second bolt

const W_CD = 18;
const W_CAST_ENEMY = 0.2419;
const W_POLYMORPH = [1.2, 1.4, 1.6, 1.8, 2];
const W_AS = [20, 22.5, 25, 27.5, 30];
const W_AS_DURATION = [3, 3.25, 3.5, 3.75, 4];
const W_BUFF = 'lulu.whimsy';

const E_BASE = [70, 110, 150, 190, 230]; // damage and shield
const E_CD = [10, 9.5, 9, 8.5, 8];

const R_HEALTH = [275, 425, 575];
const R_CD = [120, 100, 80];
const R_CAST = 0.25; // game data castTime (wiki: none)
const R_DURATION = 7;
const R_BUFF = 'lulu.wildGrowth';

/** One Pix bolt: 5–39 by level (+5% AP); three per attack. */
export const pixBolt = (sheet: StatSheet) => byLevel(5, 39, sheet.level) + 0.05 * sheet.total.ap;
const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + 0.5 * sheet.total.ap;
const eValue = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + 0.5 * sheet.total.ap;
const rHealth = (rank: number, sheet: StatSheet) => rankValue(R_HEALTH, rank) + 0.55 * sheet.total.ap;

const wSelf = (ctx: AnalyticContext) => ctx.opt<string>('wTarget') === 'self';

const effect: Effect = {
  id: ID,
  name: 'Lulu',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'P · Pix', magic: w.autos * PIX_BOLTS * pixBolt(ctx.sheet) }],
    stats: (ctx, w) => {
      const r = ctx.rank('W');
      const up = r > 0 && wSelf(ctx) ? uptime(w.castsBySlot.W ?? 0, w, rankValue(W_AS_DURATION, r)) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * rankValue(W_AS, r), kind: 'buff', source: 'Whimsy' }] : [];
    },
  },
  options: [
    {
      id: 'eTarget',
      label: 'Help, Pix! target',
      type: 'select',
      default: 'enemy',
      choices: [
        { value: 'enemy', label: 'Enemy (damage)' },
        { value: 'ally', label: 'Ally (shield)' },
      ],
      affects: ['damage'],
    },
    {
      id: 'qBothBolts',
      label: 'Both Glitterlance bolts hit (Pix’s deals 50%)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'wTarget',
      label: 'Whimsy target',
      type: 'select',
      default: 'enemy',
      choices: [
        { value: 'enemy', label: 'Enemy (polymorph)' },
        { value: 'self', label: 'Self (attack speed)' },
      ],
      affects: ['damage'],
    },
    {
      id: 'eShield',
      label: 'Help, Pix! shield on self in eHP',
      type: 'boolean',
      default: false,
      affects: ['ehp'],
      help: 'In combos Help, Pix! is cast on the enemy for damage.',
    },
    {
      id: 'rSelf',
      label: 'Wild Growth on self (bonus health in eHP)',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: ['Pix’s bolts land with the attack (no travel time) and always hit the target.'],
  hooks: {
    onAttack(sim, h) {
      // Pix fires on-attack with basic attacks only (not with abilities that apply on-hits).
      if (!h.basic) return;
      const bolt = pixBolt(sim.sheet);
      for (let i = 0; i < PIX_BOLTS; i++) h.addOnHit(hit(ID, 'P', 'P · Pix', 'magic', bolt, ['proc']));
    },
  },
  defense(ctx) {
    const e = ctx.opt<boolean>('eShield') && ctx.rank('E') > 0 ? eValue(ctx.rank('E'), ctx.sheet) : 0;
    const r = ctx.opt<boolean>('rSelf') && ctx.rank('R') > 0 ? rHealth(ctx.rank('R'), ctx.sheet) : 0;
    if (!e && !r) return undefined;
    return {
      shield: e,
      health: r,
      describe: () => [
        ...(e ? [`Help, Pix! shield: ${fmt(e)}`] : []),
        ...(r ? [`Wild Growth bonus health: ${fmt(r)}`] : []),
      ],
    };
  },
};

export const lulu: ChampionKit = {
  key: 'Lulu',
  effect,
  passive: {
    name: 'Pix, Faerie Companion',
    icon: kitIcon('Lulu', 'P'),
    describe(sheet) {
      return [`Pix fires 3 bolts per attack: 3 × ${fmt(pixBolt(sheet), 1)} = ${fmt(PIX_BOLTS * pixBolt(sheet))} magic`];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['E', 'Q', 'AA', 'W', 'AA', 'R', 'AA'],
  defaultPriority: ['E', 'Q', 'W', 'AA'],
  abilities: {
    // "Lulu and Pix each fire a bolt dealing 60–200 (+50% AP) magic damage and slowing by 80%
    // decaying over 2 s. Enemies take 50% damage from a second bolt."
    Q: {
      slot: 'Q',
      name: 'Glitterlance',
      icon: kitIcon('Lulu', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) * (1 + (ctx.opt<boolean>('qBothBolts') ? Q_SECOND_BOLT : 0)) }),
        aoe: true,
        cc: 1,
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          const d = qDamage(rank, sim.sheet);
          sim.deal(hit(ID, 'Q', 'Q · Glitterlance', 'magic', d, ['ability', 'aoe']));
          if (sim.opt<boolean>(ID, 'qBothBolts'))
            sim.deal(hit(ID, 'Q', 'Q · Glitterlance (Pix)', 'magic', Q_SECOND_BOLT * d, ['ability', 'aoe']));
          sim.applyCC('slow', 2);
        });
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet);
        return [`Magic damage: ${fmt(d)} (+${fmt(Q_SECOND_BOLT * d)} from Pix’s bolt)`];
      },
    },
    // "Enemy cast: polymorphs the target for 1.2–2 s. Self/ally cast: 20–30% bonus attack speed
    // (and movement speed) for 3–4 s."
    W: {
      slot: 'W',
      name: 'Whimsy',
      icon: kitIcon('Lulu', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: (_rank, _sheet, sim) => (sim && sim.opt<string>(ID, 'wTarget') === 'self' ? 0 : W_CAST_ENEMY),
      analytic: { damage: () => ({}), hits: 0, cc: 1, lockout: (_rank, ctx) => (wSelf(ctx) ? 0 : W_CAST_ENEMY) },
      cast(sim, rank) {
        if (sim.opt<string>(ID, 'wTarget') === 'self') {
          sim.setBuff(
            W_BUFF,
            [{ stat: 'attackSpeed', op: 'add', value: rankValue(W_AS, rank), kind: 'buff', source: 'Whimsy' }],
            rankValue(W_AS_DURATION, rank),
          );
          return;
        }
        // ENGINE-GAP: no polymorph/disarm CC kind; counted as a silence.
        sim.schedule(W_CAST_ENEMY, () => {
          if (sim.target.targetable) sim.applyCC('silence', rankValue(W_POLYMORPH, rank));
        });
      },
      describe(rank) {
        return [
          `Enemy: polymorph ${fmt(rankValue(W_POLYMORPH, rank), 1)} s; self: +${fmt(rankValue(W_AS, rank), 1)}% attack speed for ${fmt(rankValue(W_AS_DURATION, rank), 2)} s`,
        ];
      },
    },
    // "Enemy cast: Pix deals 70–230 (+50% AP) magic damage. Self/ally cast: 70–230 (+50% AP)
    // shield for 2.5 s."
    E: {
      slot: 'E',
      name: 'Help, Pix!',
      icon: kitIcon('Lulu', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: ctx.opt<string>('eTarget') === 'ally' ? 0 : eValue(rank, ctx.sheet) }),
        restore: (rank, ctx) => (ctx.opt<string>('eTarget') === 'ally' ? [{ type: 'shield', amount: eValue(rank, ctx.sheet), ally: true }] : []),
      },
      cast(sim, rank) {
        if (sim.opt<string>(ID, 'eTarget') === 'ally') shield(sim, 'Lulu', 'E', 'E · Help, Pix!', eValue(rank, sim.sheet), { ally: true });
        else sim.deal(hit(ID, 'E', 'E · Help, Pix!', 'magic', eValue(rank, sim.sheet)));
      },
      describe(rank, sheet) {
        return [`Enemy: ${fmt(eValue(rank, sheet))} magic damage; self: ${fmt(eValue(rank, sheet))} shield`];
      },
    },
    // "Enlarges Lulu or an ally, knocking up nearby enemies for 1 s; the target gains
    // 275/425/575 (+55% AP) bonus health for 7 s."
    R: {
      slot: 'R',
      name: 'Wild Growth',
      icon: kitIcon('Lulu', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: () => ({}), hits: 0, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (sim.opt<boolean>(ID, 'rSelf'))
            sim.setBuff(
              R_BUFF,
              [{ stat: 'health', op: 'add', value: rHealth(rank, sim.sheet), kind: 'buff', source: 'Wild Growth' }],
              R_DURATION,
            );
          if (sim.target.targetable) sim.applyCC('knockup', 1);
        });
      },
      describe(rank, sheet) {
        return [`Bonus health: ${fmt(rHealth(rank, sheet))} for 7 s; knocks up nearby enemies for 1 s`];
      },
    },
  },
};
