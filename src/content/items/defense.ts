/**
 * Items whose passives affect survivability (eHP), plus items whose passives
 * don't affect any current metric (fully modeled by stats).
 */
import { byLevel, fmt } from '../util';
import type { ItemBehavior } from './types';

// Warmog's Vitality: "Gain bonus health equal to 12% bonus health from items."
// In game it is 12% of ALL flat bonus health (runes and shards too): measured in the Practice Tool,
// Tahm Kench level 11 with Heartsteel (279 stacks), Warmog's, Dusk and Dawn, Riftmaker, Titanic
// Hydra, 2 health-scaling shards and Overgrowth: 5730 health, matching 12% of all bonus health and
// not 12% of item health only (5694).
export const warmogs: ItemBehavior = {
  id: 3083,
  notes: [
    "12% of all bonus health (runes and shards too), as measured in game; the tooltip says \"from items\".",
    "Warmog's Heart regeneration is not part of any metric.",
  ],
  modifiers: () => [
    { stat: 'health', op: 'add', stage: 2, kind: 'item', value: (s) => 0.12 * (s.total.health - s.base.health) },
  ],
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
  options: [{ id: 'maxStacks', label: 'Max Steadfast stacks (+70 MR)', type: 'boolean', default: false, affects: ['ehp'] }],
  modifiers: (ctx) => (ctx.opt<boolean>('maxStacks') ? [{ stat: 'mr', op: 'add', value: 70, kind: 'item' }] : []),
};

// Plating: "Reduces all incoming basic damage by 10%"
export const platedSteelcaps: ItemBehavior = {
  id: 3047,
  options: [
    {
      id: 'basicShare',
      label: 'Share of physical damage from basic attacks (%)',
      type: 'number',
      default: 50,
      min: 0,
      max: 100,
      step: 5,
      affects: ['ehp'],
    },
  ],
  defense(ctx) {
    const r = 0.1 * (ctx.opt<number>('basicShare') / 100);
    return { reduction: { physical: r }, describe: () => [`Plated Steelcaps: −${fmt(r * 100, 1)}% physical damage`] };
  },
};

// Blessing of the Mountain: reduce incoming champion damage by 35% (melee) / 25% (ranged) pre-mitigation.
export const celestialOpposition: ItemBehavior = {
  id: 3869,
  options: [{ id: 'blessed', label: 'Blessed active', type: 'boolean', default: true, affects: ['ehp'] }],
  notes: ['Blessed has an 18 s cooldown; eHP assumes it is up for the whole engagement when enabled.'],
  defense(ctx) {
    if (!ctx.opt<boolean>('blessed')) return undefined;
    const r = ctx.isMelee ? 0.35 : 0.25;
    return { reduction: { all: r }, describe: () => [`Celestial Opposition: −${r * 100}% champion damage`] };
  },
};

// Lifeline: below 30% health, gain 100–300 (based on level) bonus health for 5 s (+ heal over time).
export const protoplasmHarness: ItemBehavior = {
  id: 2525,
  options: [{ id: 'lifeline', label: 'Count Lifeline bonus health', type: 'boolean', default: true, affects: ['ehp'] }],
  notes: ['Only the temporary bonus health counts toward eHP; the heal over 5 s does not.'],
  defense(ctx) {
    if (!ctx.opt<boolean>('lifeline')) return undefined;
    const hp = byLevel(100, 300, ctx.sheet.level);
    return { shield: hp, describe: () => [`Protoplasm Harness: +${fmt(hp)} temporary health`] };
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
  statsComplete(3065, 'Healing/shielding amplification is not part of any metric yet.'),
  statsComplete(3143, 'Critical strike damage reduction and the active slow are not modeled.'),
  statsComplete(3110, 'Attack speed slow aura is not modeled.'),
  statsComplete(3135),
  statsComplete(3137, 'Takedown heal is not modeled.'),
  statsComplete(3116, 'Slow is not part of any metric.'),
  statsComplete(3111),
  statsComplete(3009),
  statsComplete(3158),
  statsComplete(3020),
  statsComplete(3006),
  statsComplete(3008),
];
