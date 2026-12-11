/**
 * Allies' items that act on you or on your target: picked per scenario, they apply as if an ally
 * built them and kept them on you (buffs at full uptime, shred at full stacks, shields and heals
 * once per fight in eHP).
 */
import type { Effect } from '../engine/types';
import { byLevel, fmt } from './util';

export interface AllyItem {
  /** The item's id (its icon and name). */
  id: number;
  effect: Effect;
}

const eid = (id: number) => `ally:${id}`;
const ally = (id: number, name: string, effect: Omit<Effect, 'id' | 'name' | 'kind'>): AllyItem => ({
  id,
  effect: { id: eid(id), name: `Ally ${name}`, kind: 'buff', ...effect },
});

export const ALLY_ITEMS: AllyItem[] = [
  // Sanctify: "granting 25% bonus attack speed and 20 bonus magic damage on-hit on basic attacks."
  ally(3504, 'Ardent Censer', {
    modifiers: () => [{ stat: 'attackSpeed', op: 'add', value: 25, kind: 'buff', source: 'Ally Ardent Censer' }],
    hooks: {
      onAttack(_sim, h) {
        if (h.basic) h.addOnHit({ source: 'Ally Ardent Censer', effectId: eid(3504), type: 'magic', raw: 20, tags: ['onHit'] });
      },
    },
  }),
  // Rapids: "grants you and them 40 ability power and 15 ability haste for 6 seconds."
  ally(6616, 'Staff of Flowing Water', {
    modifiers: () => [
      { stat: 'ap', op: 'add', value: 40, kind: 'buff', source: 'Ally Staff of Flowing Water' },
      { stat: 'abilityHaste', op: 'add', value: 15, kind: 'buff', source: 'Ally Staff of Flowing Water' },
    ],
  }),
  // Carve: "up to 30% armor reduction at 5 stacks."
  ally(3071, 'Black Cleaver', {
    hooks: { resistReduction: (_sim, type) => (type === 'physical' ? { pct: 0.3 } : undefined) },
  }),
  // Vile Decay: "up to 30% magic resistance reduction at 4 stacks."
  ally(8010, "Bloodletter's Curse", {
    hooks: { resistReduction: (_sim, type) => (type === 'magic' ? { pct: 0.3 } : undefined) },
  }),
  // Unmake: cursed enemies "receive 12% increased magic damage post-mitigation from all sources."
  ally(8020, 'Abyssal Mask', {
    hooks: { amp: (_sim, inst) => (inst.type === 'magic' ? 0.12 : 0) },
  }),
  // Devotion: "a shield for 290 – 360 (based on target's level)".
  ally(3190, 'Locket of the Iron Solari', {
    defense(ctx) {
      const s = byLevel(290, 360, ctx.sheet.level);
      return { shield: s, describe: () => [`Ally Locket of the Iron Solari: ${fmt(s)} shield`] };
    },
  }),
  // Purify: "heal the target for 100 – 250 (based on target's level)".
  ally(3222, "Mikael's Blessing", {
    defense(ctx) {
      const h = byLevel(100, 250, ctx.sheet.level);
      return { shield: h, describe: () => [`Ally Mikael's Blessing: ${fmt(h)} heal`] };
    },
  }),
  // Sacrifice: "redirect 14% of the pre-mitigation physical and magic damage they take to you".
  ally(3109, "Knight's Vow", {
    defense: () => ({ reduction: { physical: 0.14, magic: 0.14 }, describe: () => ["Ally Knight's Vow: 14% of physical and magic damage redirected"] }),
  }),
];

export const allyEffects = (ids: readonly number[] = []): Effect[] =>
  ALLY_ITEMS.filter((a) => ids.includes(a.id)).map((a) => a.effect);
