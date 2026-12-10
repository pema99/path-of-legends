import type { Effect } from '../../engine/types';

/**
 * Behavior for an item beyond its raw stats. Stats and cost come from the
 * generated wiki data automatically; a behavior only describes the passive.
 */
export interface ItemBehavior extends Partial<Omit<Effect, 'id' | 'name' | 'kind'>> {
  id: number;
  /**
   * True when the passive is irrelevant to every current metric, so the item
   * is fully modeled by its stats (e.g. Spirit Visage).
   */
  statsComplete?: boolean;
}
