/**
 * Items whose passives affect survivability (eHP), plus items whose passives
 * don't affect any current metric (fully modeled by stats).
 */
import { byLevel, fmt } from '../util';
import { abilityDamageSlow } from './slows';
import type { StatSheet } from '../../engine/types';
import type { ItemBehavior } from './types';

// Warmog's Vitality: "Gain bonus health equal to 12% bonus health from items."
export const warmogs: ItemBehavior = {
  id: 3083,
  notes: [
    'Assumption: "bonus health from items" includes Heartsteel/Grasp-style stack health granted by items (Heartsteel yes, Grasp no).',
    "Warmog's Heart regeneration is not part of any metric.",
  ],
  modifiers: () => [
    { stat: 'health', op: 'add', stage: 2, kind: 'item', value: (s) => 0.12 * (s.flatByKind.item?.health ?? 0) },
  ],
};

// Spirit Visage. Boundless Vitality: "Increases all healing and shielding received by 25%."
export const spiritVisage: ItemBehavior = {
  id: 3065,
  notes: ['Strengthens every self-shield in eHP and every heal and shield you receive in a fight.'],
  modifiers: () => [{ stat: 'shieldReceived', op: 'add', value: 25, kind: 'item' }],
};

// Magebane: "gain a shield that absorbs magic damage equal to 15% of maximum health"
export const kaenicRookern: ItemBehavior = {
  id: 2504,
  options: [{ id: 'shieldUp', label: 'Magebane shield up', type: 'boolean', default: true, affects: ['ehp'] }],
  defense(ctx) {
    if (!ctx.opt<boolean>('shieldUp')) return undefined;
    const s = 0.15 * ctx.sheet.total.health;
    return { magicShield: s, describe: () => [`Kaenic Rookern: ${fmt(s)} magic shield`] };
  },
};

// Voidborn Resilience: at 5 stacks (5 s in combat), bonus armor and MR increased by 30%.
export const jakSho: ItemBehavior = {
  id: 6665,
  options: [
    { id: 'maxStacks', label: 'Max stacks (+30% bonus resists)', type: 'boolean', default: true, affects: ['ehp'] },
  ],
  notes: ['Modeled as a toggle (static stats) rather than ramping during the simulated fight.'],
  modifiers: (ctx) =>
    ctx.opt<boolean>('maxStacks')
      ? [
          { stat: 'armor', op: 'mulBonus', value: 1.3, stage: 2 },
          { stat: 'mr', op: 'mulBonus', value: 1.3, stage: 2 },
        ]
      : [],
};

// Steadfast: at 8 stacks gain 70 bonus magic resistance.
export const forceOfNature: ItemBehavior = {
  id: 4401,
  options: [{ id: 'maxStacks', label: 'Max Steadfast stacks (+70 MR)', type: 'boolean', default: true, affects: ['ehp'] }],
  modifiers: (ctx) => (ctx.opt<boolean>('maxStacks') ? [{ stat: 'mr', op: 'add', value: 70, kind: 'item' }] : []),
};

// Plating: "Reduces all incoming basic damage by 10%"
export const platedSteelcaps: ItemBehavior = {
  id: 3047,
  defense: () => ({ reduction: { basic: 0.1 }, describe: () => ['Plated Steelcaps: −10% basic attack damage'] }),
};

// Blessing of the Mountain: reduce incoming champion damage by 35% (melee) / 25% (ranged) pre-mitigation.
export const celestialOpposition: ItemBehavior = {
  id: 3869,
  options: [
    { id: 'blessed', label: 'Blessed active', type: 'boolean', default: true, affects: ['ehp'] },
    {
      id: 'killTime',
      label: 'Time over which you die (s)',
      type: 'number',
      default: 3,
      min: 0,
      max: 30,
      step: 0.5,
      affects: ['ehp'],
      help: 'Blessed reduces champion damage for 2 s after you are first hit (18 s cooldown). With damage arriving evenly over this time, the share of it that falls inside those 2 s is reduced. 0 = instant burst (fully reduced).',
    },
  ],
  defense(ctx) {
    if (!ctx.opt<boolean>('blessed')) return undefined;
    const T = ctx.opt<number>('killTime');
    const r = (ctx.isMelee ? 0.35 : 0.25) * (T <= 2 ? 1 : 2 / T);
    return { reduction: { all: r }, describe: () => [`Celestial Opposition: −${fmt(r * 100, 1)}% champion damage (2 s of Blessed)`] };
  },
};

// Lifeline: below 30% health, gain 100–300 (based on level) bonus health for 5 s (+ heal over time).
export const protoplasmHarness: ItemBehavior = {
  id: 2525,
  options: [{ id: 'lifeline', label: 'Count Lifeline bonus health and heal', type: 'boolean', default: true, affects: ['ehp'] }],
  defense(ctx) {
    if (!ctx.opt<boolean>('lifeline')) return undefined;
    const s = ctx.sheet;
    const hp = byLevel(100, 300, s.level);
    // "heal yourself for 100 – 400 (based on level) (+ 175% bonus armor) (+ 175% bonus magic resistance)"
    const heal = byLevel(100, 400, s.level) + 1.75 * (s.total.armor - s.base.armor) + 1.75 * (s.total.mr - s.base.mr);
    return {
      shield: heal,
      health: hp,
      describe: () => [`Protoplasm Harness: +${fmt(hp)} temporary health, ${fmt(heal)} heal`],
    };
  },
};

// Resilience: "Reduces incoming damage from critical strikes by 30%."
export const randuinsOmen: ItemBehavior = {
  id: 3143,
  notes: ['The Humility active (slow) is not modeled.'],
  defense: () => ({ reduction: { crit: 0.3 }, describe: () => ["Randuin's Omen: −30% critical strike damage"] }),
};

// Winter's Caress: "Cripples the attack speed of enemy champions within 700 units by 20%."
// 20% slower attacks deal 20% less basic attack damage over the same time.
export const frozenHeart: ItemBehavior = {
  id: 3110,
  options: [{ id: 'cripple', label: "Count Winter's Caress", type: 'boolean', default: true, affects: ['ehp'] }],
  defense(ctx) {
    if (!ctx.opt<boolean>('cripple')) return undefined;
    return { reduction: { basic: 0.2 }, describe: () => ['Frozen Heart: −20% enemy attack speed'] };
  },
};

// ------------------------------------------------------------ tier 3 boots (Feats of Strength)

const totalMoveSpeed = (s: StatSheet) => {
  const raw = s.total.moveSpeed * (1 + s.total.moveSpeedPct / 100);
  return raw > 490 ? raw * 0.5 + 230 : raw > 415 ? raw * 0.8 + 83 : raw < 220 ? raw * 0.5 + 110 : raw;
};

// Noxian Fervor: "Gain adaptive force equal to 5% of your total movement speed."
export const swiftmarch: ItemBehavior = {
  id: 3170,
  notes: ['Slow resist is not part of any metric.'],
  modifiers: () => [{ stat: 'adaptiveForce', op: 'add', stage: 2, kind: 'item', value: (s) => 0.05 * totalMoveSpeed(s) }],
};

// Noxian Endurance / Persistence: "Taking physical (magic) damage from champions grants you a shield
// that absorbs 100 – 200 (based on level) (+ 8% bonus health) physical (magic) damage for 5 seconds."
// Armored Advance keeps Plated Steelcaps' Plating (the wiki's "pass = =>Plated Steelcaps").
const noxianShield = (id: number, type: 'physical' | 'magic', name: string, plating = false): ItemBehavior => ({
  id,
  options: [{ id: 'shield', label: `Count ${name} shield`, type: 'boolean', default: true, affects: ['ehp'] }],
  defense(ctx) {
    const reduction = plating ? { basic: 0.1 } : undefined;
    if (!ctx.opt<boolean>('shield'))
      return reduction ? { reduction, describe: () => [`${name}: −10% basic attack damage`] } : undefined;
    const s = byLevel(100, 200, ctx.sheet.level) + 0.08 * (ctx.sheet.total.health - ctx.sheet.base.health);
    return {
      ...(type === 'physical' ? { physicalShield: s } : { magicShield: s }),
      reduction,
      describe: () => [`${name}: ${fmt(s)} ${type} shield`, ...(plating ? [`${name}: −10% basic attack damage`] : [])],
    };
  },
});
export const armoredAdvance = noxianShield(3174, 'physical', 'Armored Advance', true);
export const chainlacedCrushers = noxianShield(3173, 'magic', 'Chainlaced Crushers');

// Now and Forever: "While above 50% of your maximum health, you deal 4% increased damage. While
// below 50% of your maximum health, you gain 12% increased healing, shielding, and health
// regeneration." Slay (from Gluttonous Greaves) needs takedowns.
export const immortalPath: ItemBehavior = {
  id: 3168,
  assumptions: ['selfHealthPct'],
  notes: ['Slay (omnivamp on takedowns) is not part of any metric.'],
  modifiers: (ctx) => (ctx.selfHealthPct < 50 ? [{ stat: 'shieldReceived', op: 'add', value: 12, kind: 'item' }] : []),
  analytic: { amp: (ctx) => ({ all: ctx.setting<number>('selfHealthPct') > 50 ? 0.04 : 0 }) },
  hooks: {
    amp: (sim) => (sim.setting<number>('selfHealthPct') > 50 ? 0.04 : 0),
  },
};

/** Items whose passives don't touch any current metric: fully modeled by stats. */
const statsComplete = (id: number, note?: string): ItemBehavior => ({
  id,
  statsComplete: true,
  notes: note ? [note] : undefined,
});

export const statsCompleteItems: ItemBehavior[] = [
  statsComplete(3075, 'Thorns reflect damage is not part of any metric (it needs incoming attacks).'),
  statsComplete(3135),
  statsComplete(3137, 'Takedown heal is not modeled.'),
  abilityDamageSlow(3116, 'The slow is not part of any metric, but counts as a slow for slow-triggered effects.'),
  statsComplete(3111),
  statsComplete(3009),
  statsComplete(3158),
  statsComplete(3020),
  statsComplete(3006),
  statsComplete(3008),
  statsComplete(3171, 'Summoner spell haste and Noxian Haste movement speed are not part of any metric.'),
  statsComplete(3172),
  statsComplete(3175),
];
