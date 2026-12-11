#!/usr/bin/env node
/**
 * Snapshot of what players actually play on every champion: item build rates
 * (the optimizer's "Recommended" item pool) and the most-played rune page per role (the
 * default rune page). Source: Lolalytics (ranked solo, Emerald+, all
 * regions, current patch). Writes src/data/generated/popular-items.json.
 *
 * Run occasionally (e.g. each patch): npm run sync-popular
 * It makes a handful of small requests per champion, one at a time. The app itself never
 * contacts Lolalytics.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'src', 'data', 'generated', 'popular-items.json');
const meta = JSON.parse(readFileSync(join(root, 'src', 'data', 'generated', 'meta.json'), 'utf8'));

/** Every champion (Data Dragon keys); pass keys as arguments to refresh only those. */
const ALL = Object.keys(JSON.parse(readFileSync(join(root, 'src', 'data', 'generated', 'champions.json'), 'utf8')));
const CHAMPIONS = process.argv.slice(2).length ? process.argv.slice(2) : ALL;
/** Lolalytics champion slugs that aren't the lowercased Data Dragon key. */
const SLUGS = { MonkeyKing: 'wukong' };
/** Build shares below this (%) are dropped to keep the snapshot small; the pool threshold is 2%. */
const MIN_STORED_SHARE = 1;
const TIER = 'emerald_plus';
/** Every role is fetched; the app decides how to weigh small-sample roles. */
const LANES = ['top', 'jungle', 'middle', 'bottom', 'support'];

const patch = meta.ddragonVersion.split('.').slice(0, 2).join('.');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchBuild(champion, lane) {
  const url =
    'https://a1.lolalytics.com/mega/?ep=build-full&v=1' +
    `&patch=${patch}&c=${SLUGS[champion] ?? champion.toLowerCase()}&lane=${lane}&tier=${TIER}&queue=ranked&region=all`;
  const res = await fetch(url, { headers: { 'User-Agent': 'path-of-legends-data-sync/0.1' } });
  if (!res.ok) throw new Error(`${res.status} fetching ${url}`);
  const j = await res.json();
  if (!j.header) throw new Error(`Unexpected response for ${champion} ${lane}`);
  return j;
}

/** % of games in which each item was built as one of the first 5 completed items or as boots. */
function buildShares(data) {
  const games = data.n || 1;
  const share = new Map();
  const addAll = (rows) => {
    for (const [id, , , n] of rows ?? []) share.set(id, (share.get(id) ?? 0) + (n / games) * 100);
  };
  for (const slot of ['item1', 'item2', 'item3', 'item4', 'item5']) addAll(data[slot]);
  addAll(data.boots);
  return share;
}

const previous = (() => {
  try {
    return JSON.parse(readFileSync(out, 'utf8')).champions ?? {};
  } catch {
    return {};
  }
})();
const result = { source: 'lolalytics', patch, tier: TIER, syncedAt: new Date().toISOString().slice(0, 10), champions: previous };
const failed = [];

for (const champion of CHAMPIONS) try {
  /** Games analysed per role. */
  const lanes = {};
  /** Item id -> role -> % of that role's games in which it was built. */
  const items = {};
  /** Most-played rune page per role: keystone + 3 primary, 2 secondary, 3 shard perk ids. */
  const runes = {};
  /** Roles that failed to load, with the reason. */
  const laneErrors = [];
  for (const lane of LANES) {
    // A role nobody plays can come back empty: skip that role, keep the champion.
    const data = await fetchBuild(champion, lane).catch((e) => (laneErrors.push(`${lane} (${e.message})`), null));
    if (!data) {
      lanes[lane] = 0;
      await sleep(500);
      continue;
    }
    lanes[lane] = data.n ?? 0;
    for (const [id, pct] of buildShares(data)) if (pct >= MIN_STORED_SHARE) (items[id] ??= {})[lane] = Math.round(pct * 10) / 10;
    const page = data.summary?.pick?.runes;
    if (page?.set) runes[lane] = { primary: page.set.pri, secondary: page.set.sec, shards: page.set.mod, games: page.n };
    await sleep(500);
  }
  // Every role failed (network error, rate limit, renamed slug): keep the previous snapshot
  // instead of overwriting it with zeros.
  if (laneErrors.length === LANES.length) throw new Error(`every role failed, kept previous data: ${laneErrors[0]}`);
  if (laneErrors.length) console.log(`  ${champion}: no data for ${laneErrors.join(', ')}`);
  result.champions[champion] = { games: lanes, items, runes };
  console.log(`${champion}: ${Object.entries(lanes).map(([l, n]) => `${l} ${n}`).join(', ')} games; ${Object.keys(items).length} items`);
} catch (e) {
  failed.push(`${champion}: ${e.message}`);
}

// One champion per line: small, and diffs stay readable.
const lines = Object.keys(result.champions)
  .sort()
  .map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(result.champions[k])}`);
const { champions: _, ...header } = result;
writeFileSync(out, JSON.stringify(header).slice(0, -1) + ',\n "champions": {\n' + lines.join(',\n') + '\n }\n}\n');
if (failed.length) console.log('failed:\n  ' + failed.join('\n  '));
console.log(`wrote ${out}`);
