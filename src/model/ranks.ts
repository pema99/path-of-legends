import type { AbilitySlot, ChampionKit } from '../engine/types';

/** What rank limits depend on: the kit's rank rules and max ranks. Omitted = standard champion. */
type RankKit = Pick<ChampionKit, 'ranks' | 'abilities'> | undefined;

const DEFAULT_ULT_LEVELS = [6, 11, 16];
const maxRankOf = (kit: RankKit, slot: AbilitySlot) => kit?.abilities[slot].maxRank ?? (slot === 'R' ? 3 : 5);

/**
 * Highest rank a basic ability can have at a level: one rank per two levels, up to its max.
 * Kits with no R to rank (Aphelios) may also rank one up at levels 2 and 3: rank 6 at level 9.
 */
export const maxBasicRank = (level: number, maxRank = 5, kit?: RankKit) =>
  Math.min(maxRank, kit?.ranks?.fastBasicRanks && level <= 3 ? level : Math.floor((level + (kit?.ranks?.fastBasicRanks ? 3 : 1)) / 2));
export const maxUltRank = (level: number, kit?: RankKit) =>
  kit?.ranks?.ultIsBasic
    ? maxBasicRank(level, maxRankOf(kit, 'R'), kit)
    : Math.min(maxRankOf(kit, 'R'), (kit?.ranks?.ultLevels ?? DEFAULT_ULT_LEVELS).filter((l) => level >= l).length);
export const maxRank = (level: number, slot: AbilitySlot, kit?: RankKit) =>
  slot === 'R' ? maxUltRank(level, kit) : maxBasicRank(level, maxRankOf(kit, slot), kit);

/** Skill points spent (R ranks are free for some kits, or only the first few). */
const points = (ranks: Record<AbilitySlot, number>, kit: RankKit) =>
  ranks.Q + ranks.W + ranks.E + (kit?.ranks?.freeUlt ? 0 : Math.max(0, ranks.R - (kit?.ranks?.freeUltRanks ?? 0)));

/**
 * Standard leveling: one point in each basic ability at 1–3 (in max order), R whenever a
 * rank unlocks, otherwise the highest-priority ability that can take a point.
 */
export function autoRanks(level: number, maxOrder: AbilitySlot[], kit?: RankKit): Record<AbilitySlot, number> {
  const r: Record<AbilitySlot, number> = { Q: 0, W: 0, E: 0, R: 0 };
  if (kit?.ranks?.ultIsBasic) {
    // Udyr: R is just a fourth basic ability in the max order.
    const order = maxOrder.includes('R') ? maxOrder : [...maxOrder, 'R' as const];
    for (let l = 1; l <= level; l++) {
      const s = l <= order.length && r[order[l - 1]] === 0 ? order[l - 1] : order.find((x) => r[x] < maxRank(l, x, kit));
      if (s) r[s]++;
    }
    return r;
  }
  const freeUlt = !!kit?.ranks?.freeUlt;
  const freeRanks = kit?.ranks?.freeUltRanks ?? 0;
  for (let l = 1; l <= level; l++) {
    while (r.R < maxUltRank(l, kit)) {
      r.R++;
      if (!freeUlt && r.R > freeRanks) break;
    }
    if (!freeUlt && points(r, kit) >= l) continue;
    if (l <= 3) {
      r[maxOrder[l - 1]]++;
      continue;
    }
    const s = maxOrder.find((s) => r[s] < maxBasicRank(l, maxRankOf(kit, s), kit));
    if (s) r[s]++;
  }
  return r;
}

export function rankIssues(level: number, ranks: Record<AbilitySlot, number>, kit?: RankKit): string[] {
  const issues: string[] = [];
  const spent = points(ranks, kit);
  if (spent > level) issues.push(`${spent} points spent but only ${level} available.`);
  for (const s of ['Q', 'W', 'E', 'R'] as const) {
    const max = maxRank(level, s, kit);
    if (ranks[s] > max) issues.push(`${s} rank ${ranks[s]} exceeds max ${max} at level ${level}.`);
  }
  return issues;
}
