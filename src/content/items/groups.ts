/**
 * Unique item groups: a build may hold at most one item from each group.
 *
 * Two sources, merged: the wiki's `itemlimit` (synced into items.json: Annul, Blight, Stasis,
 * Quicksilver, Eternity...) and the game's item data (CommunityDragon items.cdtb.bin.json item
 * `mItemGroups` with `mMaxGroupOwnable: 1`), kept here for memberships the wiki's single
 * `itemlimit` can't express (Terminus is both Fatality and Blight; Bloodsong is Spellblade).
 * Group ids are the wiki names, lowercased. Boots are detected from item data automatically.
 */
export const UNIQUE_GROUPS: Record<string, { label: string; items: number[] }> = {
  immolate: { label: 'Immolate', items: [3068, 6664] },
  spellblade: { label: 'Spellblade', items: [6662, 3877, 3078, 3100, 3508, 2510] },
  hydra: { label: 'Hydra', items: [3748, 3074, 6698, 6631] },
  starter: { label: 'Support item', items: [3867, 3869, 3870, 3871, 3876, 3877] },
  lifeline: { label: 'Lifeline', items: [2525, 3053, 3156, 6673, 3003] },
  manaflow: { label: 'Manaflow', items: [3003, 3004, 3119, 2526] },
  // Fatality replaced Last Whisper in V14.1 (also covers Black Cleaver and Terminus).
  fatality: { label: 'Fatality', items: [3033, 3036, 6694, 3071, 3302] },
  blight: { label: 'Blight (Void Pen)', items: [3135, 3137, 3302, 8010] },
  glory: { label: 'Glory', items: [3041, 1082] },
  annul: { label: 'Annul', items: [3102, 3814] },
};

/** Groups of an item: the hand-kept game-data groups plus its wiki `itemlimit` groups. */
export function groupsOf(id: number, isBoots: boolean, itemLimit: string[] = []): string[] {
  const out = new Set(
    Object.entries(UNIQUE_GROUPS)
      .filter(([, g]) => g.items.includes(id))
      .map(([k]) => k),
  );
  for (const l of itemLimit) out.add(l.toLowerCase());
  if (isBoots) out.add('boots');
  return [...out];
}

/** Display label for a group id (wiki-only groups show their wiki name). */
export const groupLabel = (id: string) =>
  UNIQUE_GROUPS[id]?.label ?? (id === 'boots' ? 'Boots' : id.replace(/(^|\s)\w/g, (c) => c.toUpperCase()));
