import type { AbilitySlot } from '../engine/types';

export const maxBasicRank = (level: number) => Math.min(5, Math.floor((level + 1) / 2));
export const maxUltRank = (level: number) => (level >= 16 ? 3 : level >= 11 ? 2 : level >= 6 ? 1 : 0);

/**
 * Standard leveling: one point in each basic ability at 1–3 (in max order),
 * R at 6/11/16, otherwise the highest-priority ability that can take a point.
 */
export function autoRanks(level: number, maxOrder: AbilitySlot[]): Record<AbilitySlot, number> {
  const r: Record<AbilitySlot, number> = { Q: 0, W: 0, E: 0, R: 0 };
  for (let l = 1; l <= level; l++) {
    if (r.R < maxUltRank(l)) {
      r.R++;
      continue;
    }
    if (l <= 3) {
      r[maxOrder[l - 1]]++;
      continue;
    }
    const s = maxOrder.find((s) => r[s] < maxBasicRank(l));
    if (s) r[s]++;
  }
  return r;
}

export function rankIssues(level: number, ranks: Record<AbilitySlot, number>): string[] {
  const issues: string[] = [];
  const spent = ranks.Q + ranks.W + ranks.E + ranks.R;
  if (spent > level) issues.push(`${spent} points spent but only ${level} available.`);
  for (const s of ['Q', 'W', 'E'] as const)
    if (ranks[s] > maxBasicRank(level)) issues.push(`${s} rank ${ranks[s]} exceeds max ${maxBasicRank(level)} at level ${level}.`);
  if (ranks.R > maxUltRank(level)) issues.push(`R rank ${ranks.R} exceeds max ${maxUltRank(level)} at level ${level}.`);
  return issues;
}
