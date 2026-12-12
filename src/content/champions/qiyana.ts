/**
 * Qiyana — numbers from CommunityDragon game data (reference/kits/Qiyana.json, 16.24),
 * mechanics from the League Wiki.
 */
import { procs } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Qiyana';
type Element = 'none' | 'brush' | 'river' | 'terrain';

// Royal Privilege: 15 + 4 per level (game data levelBreakpoints), + 25% bonus AD + 30% AP.
const P_AD = 0.25;
const P_AP = 0.3;
// Per-target cooldown: game data ICD = 14 s (the wiki says 25 s; game data used).
const P_ICD = 14;

const Q_BASE = [70, 100, 130, 160, 190];
const Q_AD = 0.9;
const Q_CD = 7;
const Q_CAST = 0.25;
const Q_TERRAIN_BONUS = 0.6; // Terrain: +60% damage to targets below 50% health
const Q_TERRAIN_THRESHOLD = 0.5;
const Q_RIVER_ROOT = 0.5;

const W_CD = 7;
const W_AS = [15, 20, 25, 30, 35];
const W_ONHIT = [8, 16, 24, 32, 40];
const W_ONHIT_AD = 0.2;
const W_ONHIT_AP = 0.45;
const W_DASH = 0.3; // 300 units at 440 + movement speed
const W_BUFF = 'qiyana.element';

const E_BASE = [50, 90, 130, 170, 210];
const E_AD = 0.5;
const E_CD = [11, 10, 9, 8, 7];
const E_DASH = 0.35;

const R_BASE = [100, 200, 300];
const R_AD = 1.25;
const R_MAX_HP = 0.1;
const R_CD = 120;
const R_DELAY = 0.5; // 0.25 s cast + windblast reaching the terrain
const R_STUN = 1;

export const royalPrivilege = (sheet: StatSheet) =>
  15 + 4 * (Math.min(sheet.level, 18) - 1) + P_AD * bonus(sheet, 'ad') + P_AP * sheet.total.ap;

export const terrashapeBonus = (rank: number, sheet: StatSheet) =>
  rankValue(W_ONHIT, rank) + W_ONHIT_AD * bonus(sheet, 'ad') + W_ONHIT_AP * sheet.total.ap;

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AD * bonus(sheet, 'ad');
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AD * bonus(sheet, 'ad');
const rDamage = (rank: number, sheet: StatSheet, maxHp: number) =>
  rankValue(R_BASE, rank) + R_AD * bonus(sheet, 'ad') + R_MAX_HP * maxHp;

/** Held element, Royal Privilege's per-target cooldown and the element it last procced with. */
const qState = simState((sim) => ({
  element: (sim.opt<boolean>(ID, 'startElement') ? sim.opt<string>(ID, 'element') : 'none') as Element,
  pReadyAt: 0,
  pElement: 'none' as Element,
}));

function gainElement(sim: SimApi, el: Element) {
  const st = sim.state(qState);
  st.element = el;
  const rank = sim.rank('W');
  sim.setBuff(W_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(W_AS, rank), kind: 'buff', source: 'Terrashape' }], Infinity);
}

/** Royal Privilege (if off its per-target cooldown) and Terrashape's bonus on a basic ability hit. */
function abilityProcs(sim: SimApi, slot: 'Q' | 'E', element: Element) {
  const st = sim.state(qState);
  if (sim.t >= st.pReadyAt) {
    st.pReadyAt = sim.t + P_ICD;
    st.pElement = element;
    sim.deal(hit(ID, 'P', `${slot} · Royal Privilege`, 'physical', royalPrivilege(sim.sheet)));
  }
  if (element !== 'none' && sim.rank('W') > 0)
    sim.deal(hit(ID, 'W', `${slot} · Terrashape`, 'magic', terrashapeBonus(sim.rank('W'), sim.sheet)));
}

const elementOf = (ctx: AnalyticContext) => ctx.opt<string>('element') as Element;
/**
 * Hits with an element: in a combo, attacks and Audacity between Terrashape and Elemental Wrath;
 * in a rotation Terrashape resets Edge of Ixtal, which spends the element at once.
 */
function elemental(ctx: AnalyticContext, w: AnalyticWindow) {
  if (elementOf(ctx) === 'none' || ctx.rank('W') <= 0 || !w.castTimes) return 0;
  const ws = w.castTimes.W ?? [];
  const qs = w.castTimes.Q ?? [];
  const live = (t: number) => ws.some((s) => s <= t && !qs.some((q) => q > s && q < t)) || (ctx.opt<boolean>('startElement') && !qs.some((q) => q < t));
  return (w.autoTimes ?? []).filter(live).length + (w.castTimes.E ?? []).filter(live).length;
}

const effect: Effect = {
  id: ID,
  name: 'Qiyana',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [
      { source: 'Royal Privilege', physical: procs(w.autos + (w.castsBySlot.Q ?? 0) + (w.castsBySlot.E ?? 0), w, P_ICD) * royalPrivilege(ctx.sheet) },
      { source: 'Terrashape · on-hit', magic: elemental(ctx, w) * terrashapeBonus(Math.max(1, ctx.rank('W')), ctx.sheet) },
    ],
  },
  options: [
    {
      id: 'element',
      label: 'Element gathered with Terrashape',
      type: 'select',
      default: 'terrain',
      choices: [
        { value: 'terrain', label: 'Terrain (Q +60% below 50% health)' },
        { value: 'river', label: 'River (Q roots)' },
        { value: 'brush', label: 'Brush (Q stealth)' },
      ],
      affects: ['damage'],
    },
    {
      id: 'startElement',
      label: 'Holding an Element at fight start',
      type: 'boolean',
      default: false,
      affects: ['damage'],
    },
  ],
  notes: [
    'Royal Privilege per-target cooldown: 14 s (game data; the wiki lists 25 s).',
    'Elemental Wrath and the windblast hit instantly at the end of their cast (no travel time).',
  ],
  hooks: {
    init(sim) {
      const st = sim.state(qState);
      if (st.element !== 'none' && sim.rank('W') > 0) gainElement(sim, st.element);
    },
    onAttack(sim, h) {
      const st = sim.state(qState);
      if (sim.t >= st.pReadyAt) {
        st.pReadyAt = sim.t + P_ICD;
        st.pElement = st.element;
        h.addOnHit(hit(ID, 'P', 'Royal Privilege', 'physical', royalPrivilege(sim.sheet), ['onHit']));
      }
      if (st.element !== 'none' && sim.rank('W') > 0)
        h.addOnHit(hit(ID, 'W', 'Terrashape · on-hit', 'magic', terrashapeBonus(sim.rank('W'), sim.sheet), ['onHit']));
    },
  },
};

export const qiyana: ChampionKit = {
  key: 'Qiyana',
  effect,
  passive: {
    name: 'Royal Privilege',
    icon: kitIcon('Qiyana', 'P'),
    describe(sheet) {
      return [
        `First attack or basic ability on a target: +${fmt(royalPrivilege(sheet))} physical (15 + 4/level + 25% bonus AD + 30% AP)`,
        `Per-target cooldown ${P_ICD} s; gathering a different Element resets it.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['W', 'E', 'AA', 'Q', 'R', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'E', 'AA'],
  abilities: {
    // "Qiyana slashes forward, dealing 70–190 (+90% bonus AD) physical damage. Gathering an Element
    // resets the cooldown and upgrades it into Elemental Wrath, consuming the Element: Brush grants
    // invisibility, River roots for 0.5 s, Terrain deals 60% increased damage to enemies below 50%
    // health."
    Q: {
      slot: 'Q',
      name: 'Edge of Ixtal',
      icon: kitIcon('Qiyana', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => {
          const terrain = elementOf(ctx) === 'terrain' ? 1 + Q_TERRAIN_BONUS * ctx.targetBelow(Q_TERRAIN_THRESHOLD) : 1;
          // Cast with an element (Terrashape comes first): its bonus damage too.
          const shaped = elementOf(ctx) !== 'none' && ctx.rank('W') > 0 ? terrashapeBonus(ctx.rank('W'), ctx.sheet) : 0;
          return [
            { source: 'Q · Elemental Wrath', physical: qDamage(rank, ctx.sheet) * terrain, aoe: true },
            { source: 'Q · Terrashape', magic: shaped },
          ];
        },
        aoe: true,
        cc: 1,
        immobilize: 0,
      },
      cast(sim, rank) {
        const st = sim.state(qState);
        const el = st.element;
        // Elemental Wrath consumes the Element (and Terrashape's passive with it).
        if (el !== 'none') {
          st.element = 'none';
          sim.clearBuff(W_BUFF);
        }
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          let raw = qDamage(rank, sim.sheet);
          if (el === 'terrain' && sim.target.hp < Q_TERRAIN_THRESHOLD * sim.target.maxHp) raw *= 1 + Q_TERRAIN_BONUS;
          const name = el === 'none' ? 'Q · Edge of Ixtal' : 'Q · Elemental Wrath';
          sim.deal(hit(ID, 'Q', name, 'physical', raw, ['ability', 'aoe']));
          abilityProcs(sim, 'Q', el);
          if (el === 'river') sim.applyCC('root', Q_RIVER_ROOT);
        });
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet);
        return [
          `Physical damage: ${fmt(d)} (${fmt(rankValue(Q_BASE, rank))} + 90% bonus AD)`,
          `Terrain Wrath below 50% health: ${fmt(d * (1 + Q_TERRAIN_BONUS))}`,
        ];
      },
    },
    // "Qiyana dashes and gathers an Element, resetting Edge of Ixtal. While holding an Element she
    // gains 15–35% attack speed, and her attacks and basic abilities deal 8–40 (+20% bonus AD)
    // (+45% AP) bonus magic damage."
    W: {
      slot: 'W',
      name: 'Terrashape',
      icon: kitIcon('Qiyana', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => 0, // abilities can be cast during the dash
      cast(sim) {
        const st = sim.state(qState);
        const el = sim.opt<string>(ID, 'element') as Element;
        // Gathering an Element resets Royal Privilege on targets it last hit with a different one.
        if (st.pElement !== el) st.pReadyAt = 0;
        gainElement(sim, el);
        sim.setCooldownRemaining('Q', 0);
        sim.blockAttacks(W_DASH);
        sim.dash();
      },
      analytic: { damage: () => ({}), hits: 0, dash: 1, lockout: () => W_DASH },
      describe(rank, sheet) {
        return [
          `Holding an Element: +${rankValue(W_AS, rank)}% attack speed, +${fmt(terrashapeBonus(rank, sheet))} magic on-hit and on Q/E`,
          'Resets Edge of Ixtal.',
        ];
      },
    },
    // "Qiyana dashes to an enemy, dealing 50–210 (+50% bonus AD) physical damage, then attacks it."
    E: {
      slot: 'E',
      name: 'Audacity',
      icon: kitIcon('Qiyana', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DASH,
      analytic: { damage: (rank, ctx) => ({ physical: eDamage(rank, ctx.sheet) }), dash: 1, resets: 1 },
      cast(sim, rank) {
        sim.dash();
        sim.resetAttack();
        sim.schedule(E_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Audacity', 'physical', eDamage(rank, sim.sheet)));
          abilityProcs(sim, 'E', sim.state(qState).element);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDamage(rank, sheet))} (${fmt(rankValue(E_BASE, rank))} + 50% bonus AD)`];
      },
    },
    // "Windblast that detonates on terrain: 100/200/300 (+125% bonus AD) (+10% target max health)
    // physical damage and a 0.5–1 s stun."
    R: {
      slot: 'R',
      name: 'Supreme Display of Talent',
      icon: kitIcon('Qiyana', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: () => R_CD,
      lockout: () => 0.25,
      analytic: { damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet, ctx.target.maxHealth) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(R_DELAY, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Supreme Display of Talent', 'physical', rDamage(rank, sim.sheet, sim.target.maxHp), ['ability', 'aoe']));
          sim.applyCC('stun', R_STUN);
        });
      },
      describe(rank, sheet, target) {
        return [
          `Physical damage: ${fmt(rDamage(rank, sheet, target.maxHealth))} (${fmt(rankValue(R_BASE, rank))} + 125% bonus AD + 10% max health)`,
        ];
      },
    },
  },
};

