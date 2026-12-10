import type { Modifier, StatBlock, StatKey } from '../engine/types';

/** Value for a 1-based ability rank (clamped). */
export const rankValue = (values: number[], rank: number) =>
  values[Math.min(values.length, Math.max(1, rank)) - 1];

/** Linear interpolation over levels 1–18 (the wiki's default `{{pp|a to b}}`). */
export const byLevel = (from: number, to: number, level: number, levels = 18) =>
  from + ((to - from) * (Math.min(level, levels) - 1)) / (levels - 1);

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
