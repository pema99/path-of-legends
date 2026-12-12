import type { ItemBehavior } from './types';

/**
 * "Dealing ability damage slows enemies hit by 30% for 1 second" (Rylai's Rimefrost; Serylda's
 * Bitter Cold below 50% health). The slow itself isn't a metric, but it counts as crowd control
 * for slow-triggered effects (Bandlepipes, Cheap Shot...).
 */
export const abilityDamageSlow = (
  id: number,
  note: string,
  when: (target: { hp: number; maxHp: number }) => boolean = () => true,
): ItemBehavior => ({
  id,
  notes: [note],
  // A slow per ability hit: crowd control for slow-triggered effects, no damage.
  analytic: {},
  hooks: {
    onDamage(sim, d) {
      if (!d.tags.includes('ability') || !sim.target.targetable || !when(sim.target)) return;
      sim.applyCC('slow', 1);
    },
  },
});
