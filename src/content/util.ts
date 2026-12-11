import type { Modifier, StatBlock, StatKey } from '../engine/types';

/** Value for a 1-based ability rank (clamped). */
export const rankValue = (values: number[], rank: number) =>
  values[Math.min(values.length, Math.max(1, rank)) - 1];

/** Linear interpolation over levels 1–18 (the wiki's default `{{pp|a to b}}`). */
export const byLevel = (from: number, to: number, level: number, levels = 18) =>
  from + ((to - from) * (Math.min(level, levels) - 1)) / (levels - 1);

/**
 * Levels 1–18 on the champion stat-growth curve, (n−1) × (0.7025 + 0.0175 × (n−1)): CDragon's
 * ByCharLevelInterpolation with mScaleByStatProgressionMultiplier (`byLevelGrowth` in
 * reference/kits), the wiki's "based on level" with statistic growth.
 */
export const byLevelGrowth = (from: number, to: number, level: number) => {
  const n = Math.min(18, Math.max(1, level)) - 1;
  return from + ((to - from) / 17) * n * (0.7025 + 0.0175 * n);
};

export const fmt = (n: number, digits = 0) =>
  Number.isFinite(n)
    ? n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: 0 })
    : '∞';

export const add = (stat: StatKey, value: Modifier['value'], stage?: number): Modifier => ({
  stat,
  op: 'add',
  value,
  stage,
});

export const flat = (block: Partial<StatBlock>): Modifier[] =>
  Object.entries(block).map(([k, v]) => add(k as StatKey, v as number));
