/** Helpers shared by the per-tree rune modules. */
import type { DamageInstance, Effect, SimApi, StatSheet } from '../../engine/types';

export type RuneBehavior = Omit<Effect, 'id' | 'name' | 'kind' | 'icon'>;

export const rid = (id: number) => `rune:${id}`;

/** Adaptive damage type for runes like PTA: physical if adaptive resolved to AD. */
export const adaptiveType = (sim: SimApi): DamageInstance['type'] => (sim.sheet.adaptiveAs === 'ad' ? 'physical' : 'magic');

/** The same, from a stat sheet (closed-form formulas). */
export const adaptiveOf = (s: StatSheet): DamageInstance['type'] => (s.adaptiveAs === 'ad' ? 'physical' : 'magic');

/**
 * "Variable damage" (Electrocute, Comet): physical if the bonus-AD part of the formula
 * contributes more than the AP part, otherwise magic (ties default to magic).
 */
export const variableType = (adPart: number, apPart: number): DamageInstance['type'] =>
  adPart > apPart ? 'physical' : 'magic';

/** A rune whose effects touch none of the metrics: modeled as notes only. */
export const notesOnly = (...notes: string[]): RuneBehavior => ({ notes });

/** Basic attack or champion ability damage: what the wiki calls non-proc damage. */
export const isNonProc = (tags: DamageInstance['tags']) => tags.includes('basic') || tags.includes('ability');
