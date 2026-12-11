import championsJson from './generated/champions.json';
import itemsJson from './generated/items.json';
import runesJson from './generated/runes.json';
import kitIconsJson from './generated/kit-icons.json';
import metaJson from './generated/meta.json';
import popularJson from './generated/popular-items.json';
import type { ChampionStats } from '../engine/stats';

export interface ChampionData {
  key: string;
  name: string;
  title: string;
  resource: string;
  rangeType: 'Melee' | 'Ranged' | string;
  adaptiveType: 'Physical' | 'Magic' | string;
  icon: string;
  stats: ChampionStats;
}

export interface ItemEffectText {
  slot: string;
  name: string;
  unique: boolean;
  text: string;
  cooldown?: string;
}

export interface ItemData {
  id: number;
  name: string;
  tier: number;
  types: string[];
  cost: number;
  stats: Record<string, number | string>;
  effects: ItemEffectText[];
  recipe: string[];
  limit?: string;
  /** One-per-build groups from the wiki (`itemlimit`). */
  itemLimit?: string[];
  /** Shop categories (tank, mage, marksman, fighter, assassin, support, onhit effects, …). */
  categories?: string[];
  nicknames?: string[];
  hasIcon: boolean;
}

export interface RuneData {
  id: number;
  key: string;
  name: string;
  icon: string;
  shortDesc: string;
}

export interface RuneTree {
  id: number;
  key: string;
  name: string;
  icon: string;
  slots: RuneData[][];
}

export const meta = metaJson as { ddragonVersion: string; syncedAt: string };

/** What players build per champion: games per role and item -> role -> % of games. */
export const popularItems = popularJson as unknown as {
  source: string;
  patch: string;
  tier: string;
  syncedAt: string;
  champions: Record<
    string,
    {
      games: Record<string, number>;
      items: Record<string, Record<string, number>>;
      /** Most-played rune page per role (Riot perk ids). */
      runes?: Record<string, { primary: number[]; secondary: number[]; shards: number[]; games: number }>;
    }
  >;
};
export const champions = championsJson as unknown as Record<string, ChampionData>;
export const items = itemsJson as unknown as Record<string, ItemData>;
export const runeTrees = runesJson as RuneTree[];
export const kitIcons = kitIconsJson as Record<
  string,
  { passive: { name: string; icon: string }; spells: { slot: string; name: string; icon: string }[] }
>;

export const runesById: Record<number, RuneData & { tree: number; row: number }> = {};
for (const tree of runeTrees) {
  tree.slots.forEach((row, rowIdx) => {
    for (const r of row) runesById[r.id] = { ...r, tree: tree.id, row: rowIdx };
  });
}

/** The Practice Tool target dummy, selectable as the enemy: 1000 health, 0 armor, 0 MR, can't die. */
export const TARGET_DUMMY = 'TargetDummy';
export const DUMMY_STATS = { health: 1000, armor: 0, mr: 0 };

export const championList = Object.values(champions).sort((a, b) => a.name.localeCompare(b.name));
export const getItem = (id: number): ItemData | undefined => items[String(id)];

// ------------------------------------------------------------------ icons

const DD = 'https://ddragon.leagueoflegends.com/cdn';
const V = meta.ddragonVersion;

export const icons = {
  champion: (key: string) =>
    key === TARGET_DUMMY
      ? 'https://raw.communitydragon.org/latest/game/assets/characters/practicetool_targetdummy/hud/dummy_enemy.png'
      : `${DD}/${V}/img/champion/${champions[key]?.icon ?? key + '.png'}`,
  item: (id: number) => `${DD}/${V}/img/item/${id}.png`,
  rune: (path: string) => `${DD}/img/${path}`,
  /** Data Dragon path, or a full URL (second-form spell icons from CommunityDragon). */
  kit: (path: string) => (path.startsWith('http') ? path : `${DD}/${V}/img/${path}`),
  shard: (file: string) =>
    `https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/v1/perk-images/statmods/${file}`,
  gold: `https://raw.communitydragon.org/latest/plugins/rcp-fe-lol-static-assets/global/default/images/icon-gold.png`,
};
