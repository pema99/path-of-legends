import { getItem, items as itemData, popularItems, type ItemData } from '../../data';
import { statsToBlock } from '../../engine/stats';
import type { Effect, Modifier, StatKey } from '../../engine/types';
import * as defense from './defense';
import * as fighter from './fighter';
import * as mage from './mage';
import * as marksman from './marksman';
import * as support from './support';
import { groupLabel, groupsOf } from './groups';
import * as offense from './offense';
import type { ItemBehavior } from './types';

const behaviors = new Map<number, ItemBehavior>();
for (const mod of [offense, defense, marksman, fighter, mage, support]) {
  for (const v of Object.values(mod)) {
    const list = Array.isArray(v) ? v : [v];
    for (const b of list as ItemBehavior[]) if (b && typeof b.id === 'number') behaviors.set(b.id, b);
  }
}

export type ModelStatus = 'modeled' | 'stats' | 'unmodeled';

export interface ItemInfo {
  id: number;
  data: ItemData;
  behavior?: ItemBehavior;
  status: ModelStatus;
  groups: string[];
  isBoots: boolean;
  /** "Can only be purchased on ranged champions" (Runaan's Hurricane). */
  rangedOnly: boolean;
}

const isBoots = (d: ItemData) => d.types.includes('Boots');

/**
 * Non-legendary items players keep as a full build slot, treated as buildable:
 * Dark Seal (a 350 g starter whose Glory stacks are the point of buying it).
 */
export const SPECIAL_BUILDABLE = new Set([1082]);

/**
 * Items you only get by transforming another (Manaflow at 360 mana): modeled by the base item's
 * Manaflow setting, never bought directly. Seraph's Embrace, Muramana, Fimbulwinter, Diadem of Songs.
 */
const TRANSFORM_ONLY = new Set([3040, 3042, 3121, 2530]);

/** Items that can appear in builds: SR legendaries, boots and support upgrades. */
export const buildableItems: ItemInfo[] = Object.values(itemData)
  .filter((d) => {
    if (SPECIAL_BUILDABLE.has(d.id)) return true;
    if (TRANSFORM_ONLY.has(d.id)) return false;
    if (d.cost <= 0 && !d.types.includes('Boots')) return false;
    // Tier 2 and tier 3 boots: un-upgraded Boots (tier 1) aren't interesting to build. Tier 3
    // boots (Feats of Strength upgrades, same gold) are out of the recommended pool.
    if (isBoots(d)) return d.tier === 2 || d.tier === 3;
    return d.types.includes('Legendary');
  })
  .map((d) => {
    const behavior = behaviors.get(d.id);
    const hasPassive = d.effects.some((e) => e.text.trim().length > 0 && e.slot !== 'act');
    const status: ModelStatus = behavior
      ? behavior.statsComplete
        ? 'stats'
        : 'modeled'
      : hasPassive
        ? 'unmodeled'
        : 'stats';
    const rangedOnly = !!d.limit?.toLowerCase().includes('ranged champions');
    return { id: d.id, data: d, behavior, status, groups: groupsOf(d.id, isBoots(d), d.itemLimit), isBoots: isBoots(d), rangedOnly };
  })
  .sort((a, b) => a.data.name.localeCompare(b.data.name));

export const itemInfo = new Map(buildableItems.map((i) => [i.id, i]));

const effectCache = new Map<number, Effect>();

/** Build the Effect for an item: wiki stats + behavior. */
export function itemEffect(id: number): Effect {
  const cached = effectCache.get(id);
  if (cached) return cached;
  const data = getItem(id);
  if (!data) throw new Error(`Unknown item ${id}`);
  const b = behaviors.get(id);
  const statMods: Modifier[] = Object.entries(statsToBlock(data.stats)).map(([k, v]) => ({
    stat: k as StatKey,
    op: 'add',
    value: v as number,
    kind: 'item',
    source: data.name,
  }));
  const effect: Effect = {
    id: `item:${id}`,
    name: data.name,
    kind: 'item',
    options: b?.options,
    notes: b?.notes,
    assumptions: b?.assumptions,
    modifiers: (ctx) => [...statMods, ...(b?.modifiers?.(ctx) ?? []).map((m) => ({ kind: 'item' as const, ...m }))],
    hooks: b?.hooks,
    defense: b?.defense,
    active: b?.active,
    analytic: b?.analytic,
  };
  effectCache.set(id, effect);
  return effect;
}

export const itemCost = (id: number) => getItem(id)?.cost ?? 0;

/** Words an item can be found by: name, nicknames, categories, groups, effect names. */
const searchWords = new Map<number, string[]>();
const normalize = (s: string) => s.toLowerCase().replace(/['’]/g, '');
function searchWordsOf(info: ItemInfo) {
  let t = searchWords.get(info.id);
  if (t === undefined) {
    const d = info.data;
    t = [
      d.name,
      ...(d.nicknames ?? []),
      ...(d.categories ?? []),
      ...info.groups.map((g) => (g === 'boots' ? 'boots' : `${g} ${groupLabel(g)}`)),
      ...d.effects.map((e) => e.name),
      info.isBoots ? 'boots' : '',
      info.data.categories?.includes('onhit effects') ? 'on-hit onhit' : '',
    ]
      .flatMap((x) => normalize(x).split(/[^a-z0-9]+/))
      .filter(Boolean);
    searchWords.set(info.id, t);
  }
  return t;
}

/**
 * Does the item match a search query? Every typed word must be the start of a word in the
 * item's name, nicknames, shop categories (mage, marksman, tank…), unique groups
 * (lifeline, spellblade…) or passive/active names. So "lif" finds Lifeline items, but
 * "mage" doesn't match "damage". Empty query matches everything.
 */
export function matchesItemQuery(info: ItemInfo, query: string) {
  const typed = normalize(query).split(/[^a-z0-9]+/).filter(Boolean);
  if (!typed.length) return true;
  const words = searchWordsOf(info);
  return typed.every((q) => words.some((w) => w.startsWith(q)));
}

/** Champions who can't buy boots (Cassiopeia's Serpentine Ascension). */
const NO_BOOTS = new Set(['Cassiopeia']);
export const canBuyBoots = (champion: string) => !NO_BOOTS.has(champion);

/**
 * Can this champion buy the item at all (ranged-only items for melee champions; no boots for
 * Cassiopeia)? Without a champion, only the melee rule applies.
 */
export const buyableBy = (id: number, isMelee: boolean, champion?: string) => {
  const info = itemInfo.get(id);
  if (champion && info?.isBoots && !canBuyBoots(champion)) return false;
  return !(isMelee && info?.rangedOnly);
};

/**
 * Pseudo-items for the optimizer: locked, one stands for "some item of this unique group", and the
 * optimizer picks which one from the pool. Never a candidate themselves.
 */
export interface PseudoItem {
  id: number;
  /** Unique group (see groups.ts) the real item comes from. */
  group: string;
  /** Item whose icon stands for it. */
  icon: number;
  label: string;
}
export const ANY_BOOTS = -1;
export const ANY_SUPPORT = -2;
export const PSEUDO_ITEMS: PseudoItem[] = [
  { id: ANY_BOOTS, group: 'boots', icon: 1001, label: 'Any boots' },
  { id: ANY_SUPPORT, group: 'starter', icon: 3867, label: 'Any support item' },
];
export const pseudoItem = (id: number) => PSEUDO_ITEMS.find((p) => p.id === id);

/** Items with a behavior module (passive modeled or irrelevant): the default optimizer pool. */
export const defaultPool = buildableItems.filter((i) => i.behavior).map((i) => i.id);

// ------------------------------------------------------------ recommended pool

/** A role needs this many games before its item shares count on their own. */
const MIN_ROLE_GAMES = 100;
/** An item is "recommended" when built in at least this % of games. */
const MIN_BUILD_SHARE = 2;

/**
 * Items players actually build on the champion (Lolalytics snapshot, see
 * scripts/sync-popular.mjs): built in ≥2% of games in any role with ≥100 games, or
 * across all roles combined. Limited to modeled items the champion can buy, and never
 * includes un-upgraded items (tier-1 Boots are bought on the way to real boots). Falls
 * back to the full default pool when the champion isn't in the snapshot or has no data.
 */
export function recommendedPool(champion: string, isMelee: boolean): number[] {
  const stats = popularItems.champions[champion];
  const eligible = (id: number) =>
    buyableBy(id, isMelee, champion) && ((itemInfo.get(id)?.data.tier ?? 0) > 1 || SPECIAL_BUILDABLE.has(id));
  if (!stats) return defaultPool.filter(eligible);
  const totalGames = Object.values(stats.games).reduce((a, b) => a + b, 0) || 1;
  const recommended = (byLane: Record<string, number>) => {
    let overall = 0;
    for (const [lane, share] of Object.entries(byLane)) {
      const games = stats.games[lane] ?? 0;
      if (games >= MIN_ROLE_GAMES && share >= MIN_BUILD_SHARE) return true;
      overall += (share * games) / totalGames;
    }
    return overall >= MIN_BUILD_SHARE;
  };
  const pool = defaultPool.filter((id) => eligible(id) && stats.items[id] && recommended(stats.items[id]));
  // An empty snapshot entry (no games recorded) shouldn't leave the optimizer with nothing.
  return pool.length ? pool : defaultPool.filter(eligible);
}
