import { BASE_CRIT_DAMAGE } from './types';
/**
 * Resistance and mitigation math (wiki: Armor penetration, Magic penetration).
 */

/** Damage multiplier for a given effective resistance. */
export const resistMultiplier = (r: number) => (r >= 0 ? 100 / (100 + r) : 2 - 100 / (100 - r));

export interface PenProfile {
  flatReduction: number;
  pctReduction: number; // 0..1
  pctPen: number; // 0..1
  flatPen: number; // lethality or flat magic pen
}

/**
 * Effective resistance, applied in the game's order:
 * flat reduction → % reduction → % penetration → flat penetration.
 * Reductions can take resists negative; penetration cannot.
 */
export const effectiveResist = (total: number, p: PenProfile): number =>
  effectiveResistOf(total, p.flatReduction, p.pctReduction, p.pctPen, p.flatPen);

/** `effectiveResist` with positional arguments (no allocation; used per hit by the simulator). */
export function effectiveResistOf(total: number, flatReduction: number, pctReduction: number, pctPen: number, flatPen: number) {
  let r = total - flatReduction;
  if (r <= 0) return r;
  r *= 1 - Math.min(1, pctReduction);
  r *= 1 - Math.min(1, pctPen);
  r = Math.max(0, r - flatPen);
  return r;
}

/** Expected-value crit multiplier for a basic attack. */
export const expectedCritMultiplier = (critChancePct: number, bonusCritDamagePct: number) => {
  const chance = Math.min(1, critChancePct / 100);
  return 1 + chance * (BASE_CRIT_DAMAGE - 1 + bonusCritDamagePct / 100);
};
