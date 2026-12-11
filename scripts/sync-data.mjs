#!/usr/bin/env node
/**
 * Pulls static game data and writes a snapshot to src/data/generated/.
 *
 * Sources:
 *  - League Wiki Lua data modules (Module:ChampionData/data, Module:ItemData/data):
 *    exact base stats, item stats, costs and passive text. These are the primary
 *    numeric source, as the wiki tracks live patch values more reliably than Data Dragon.
 *  - Data Dragon: patch version, champion keys (for icons), rune tree structure + icons.
 *
 * Usage: npm run sync-data
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLua } from './lua-table.mjs';
import { wikiToText } from './wikitext.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'src', 'data', 'generated');
mkdirSync(outDir, { recursive: true });

const WIKI = 'https://wiki.leagueoflegends.com/en-us';
const DD = 'https://ddragon.leagueoflegends.com';

async function get(url, as = 'text') {
  const res = await fetch(url, { headers: { 'User-Agent': 'path-of-legends-data-sync/0.1' } });
  if (!res.ok) throw new Error(`${res.status} fetching ${url}`);
  return as === 'json' ? res.json() : res.text();
}

const write = (name, data) => {
  writeFileSync(join(outDir, name), JSON.stringify(data, null, 1) + '\n');
  console.log(`wrote ${name}`);
};

const version = (await get(`${DD}/api/versions.json`, 'json'))[0];
console.log(`Data Dragon version ${version}`);

// ---------------------------------------------------------------- champions
const champLua = parseLua(await get(`${WIKI}/Module:ChampionData/data?action=raw`));
const ddChamps = (await get(`${DD}/cdn/${version}/data/en_US/champion.json`, 'json')).data;
const ddByKey = Object.fromEntries(Object.values(ddChamps).map((c) => [c.key, c]));

const champions = {};
for (const [name, c] of Object.entries(champLua)) {
  const dd = ddByKey[String(c.id)];
  if (!dd || !c.stats) continue; // skip non-SR / unreleased entries
  const s = c.stats;
  champions[dd.id] = {
    key: dd.id,
    name,
    title: c.title ?? '',
    resource: c.resource ?? 'None',
    rangeType: c.rangetype ?? 'Melee',
    adaptiveType: c.adaptivetype ?? 'Physical',
    icon: dd.image.full,
    stats: {
      hp: [s.hp_base, s.hp_lvl],
      mp: [s.mp_base ?? 0, s.mp_lvl ?? 0],
      armor: [s.arm_base, s.arm_lvl],
      mr: [s.mr_base, s.mr_lvl],
      hp5: [s.hp5_base ?? 0, s.hp5_lvl ?? 0],
      mp5: [s.mp5_base ?? 0, s.mp5_lvl ?? 0],
      ad: [s.dam_base, s.dam_lvl],
      as: [s.as_base, s.as_lvl ?? 0],
      asRatio: s.as_ratio ?? s.as_base,
      range: s.range,
      ms: s.ms,
      attackCastTime: s.attack_cast_time ?? null,
      attackTotalTime: s.attack_total_time ?? null,
      /** Windup = 0.3 + offset (as a fraction of the attack time), for champions without cast/total times. */
      attackDelayOffset: s.attack_delay_offset ?? null,
      /** How much the windup shrinks with attack speed (1 = in proportion; Senna 0.6). */
      windupModifier: s.windup_modifier ?? null,
      /** Basic attack projectile speed (ranged champions). */
      missileSpeed: s.missile_speed ?? null,
    },
  };
}
write('champions.json', champions);

// -------------------------------------------------------------------- items
const itemLua = parseLua(await get(`${WIKI}/Module:ItemData/data?action=raw`));
const ddItems = (await get(`${DD}/cdn/${version}/data/en_US/item.json`, 'json')).data;

// The wiki writes "=>Other Item" to mean "same value as Other Item" (used for
// upgraded boots and support quest items). Resolve these recursively.
const deref = (value, field, statKey, depth = 0) => {
  if (typeof value !== 'string' || !value.startsWith('=>') || depth > 10) return value;
  const ref = itemLua[value.slice(2)];
  if (!ref) return 0;
  const next = statKey ? ref.stats?.[statKey] : ref[field];
  return deref(next ?? 0, field, statKey, depth + 1);
};

const items = {};
for (const [name, it] of Object.entries(itemLua)) {
  // "=>Other Item" can stand for any field (Manamune's type, Muramana's modes), not just stats.
  const modes = deref(it.modes, 'modes');
  if (!modes?.['classic sr 5v5']) continue;
  const type = deref(it.type, 'type');
  const types = Array.isArray(type) ? type : type ? [type] : [];
  const itemLimit = deref(it.itemlimit, 'itemlimit');
  const effects = [];
  for (const [slot, e] of Object.entries(it.effects ?? {})) {
    if (!e || typeof e !== 'object') continue;
    effects.push({
      slot,
      name: e.name ?? '',
      unique: !!e.unique,
      text: wikiToText(e.description ?? ''),
      cooldown: e.cd != null ? wikiToText(String(e.cd)) : undefined,
    });
  }
  items[it.id] = {
    id: it.id,
    name,
    tier: deref(it.tier, 'tier') ?? 0,
    types,
    cost: deref(it.buy ?? 0, 'buy'),
    stats: Object.fromEntries(Object.entries(it.stats ?? {}).map(([k, v]) => [k, deref(v, 'stats', k)])),
    effects,
    recipe: it.recipe ?? [],
    limit: it.limit ? wikiToText(it.limit) : undefined,
    /** One-per-build groups (wiki `itemlimit`: Annul, Blight, Stasis, Quicksilver...). */
    itemLimit: Array.isArray(itemLimit) ? itemLimit : itemLimit ? [itemLimit] : [],
    /** Shop categories (tank, mage, marksman, …), used for search. */
    categories: Object.keys(it.menu ?? {}),
    nicknames: Array.isArray(it.nickname) ? it.nickname : it.nickname ? [it.nickname] : [],
    hasIcon: !!ddItems[String(it.id)],
  };
}
write('items.json', items);

// -------------------------------------------------------------------- runes
const runeTrees = await get(`${DD}/cdn/${version}/data/en_US/runesReforged.json`, 'json');
const runes = runeTrees.map((tree) => ({
  id: tree.id,
  key: tree.key,
  name: tree.name,
  icon: tree.icon,
  slots: tree.slots.map((slot) =>
    slot.runes.map((r) => ({
      id: r.id,
      key: r.key,
      name: r.name,
      icon: r.icon,
      shortDesc: r.shortDesc.replace(/<[^>]+>/g, ''),
    })),
  ),
}));
write('runes.json', runes);

// ------------------------------------------------------- ability icons
// Every champion (kit modules look their ability art up here).
const KIT_CHAMPIONS = Object.values(ddChamps).map((c) => c.id);
const kits = {};
for (const key of KIT_CHAMPIONS) {
  const c = (await get(`${DD}/cdn/${version}/data/en_US/champion/${key}.json`, 'json')).data[key];
  kits[key] = {
    passive: { name: c.passive.name, icon: `passive/${c.passive.image.full}` },
    spells: c.spells.map((s, i) => ({ slot: 'QWER'[i], name: s.name, icon: `spell/${s.image.full}` })),
  };
}
write('kit-icons.json', kits);

write('meta.json', { ddragonVersion: version, syncedAt: new Date().toISOString().slice(0, 10) });
