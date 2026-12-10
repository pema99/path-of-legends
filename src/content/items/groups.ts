/**
 * Unique item groups: a build may hold at most one item from each group.
 * Source of truth: the game's item data (CommunityDragon items.cdtb.bin.json, item
 * `mItemGroups` + group `mMaxGroupOwnable: 1`). The wiki's `limit` field does not
 * encode these, so they're maintained here.
 * Boots are detected from item data automatically.
 */
export const UNIQUE_GROUPS: Record<string, { label: string; items: number[] }> = {
  immolate: { label: 'Immolate', items: [3068, 6664] },
  spellblade: { label: 'Spellblade', items: [6662, 3877, 3078, 3100, 3508, 2510] },
  hydra: { label: 'Hydra', items: [3748, 3074, 6698, 6631] },
  support: { label: 'Support item', items: [3867, 3869, 3870, 3871, 3876, 3877] },
  lifeline: { label: 'Lifeline', items: [2525, 3053, 3156, 6673, 3003] },
  manaflow: { label: 'Manaflow', items: [3003, 3119, 2526] },
  // Fatality replaced Last Whisper in V14.1 (also covers Black Cleaver and Terminus).
  fatality: { label: 'Fatality', items: [3033, 3036, 6694, 3071, 3302] },
  voidPen: { label: 'Void Pen', items: [3135, 3137, 3302, 8010] },
  glory: { label: 'Glory', items: [3041, 1082] },
};

export function groupsOf(id: number, isBoots: boolean): string[] {
  const out = Object.entries(UNIQUE_GROUPS)
    .filter(([, g]) => g.items.includes(id))
    .map(([k]) => k);
  if (isBoots) out.push('boots');
  return out;
}
