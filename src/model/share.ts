/**
 * Shareable links: the whole setup (champion, level, ranks, items, runes, enemy, combo,
 * options, settings) compressed into the URL hash, so a link reproduces the build exactly.
 *
 * Format: `#b=<payload>`, payload = 'z' + base64url(deflate-raw(JSON)), or 'j' + base64url(JSON)
 * where CompressionStream is unavailable.
 */
import { ALLY_BUFFS, ALLY_ITEMS } from '../content/allies';
import { kits } from '../content/champions';
import { itemInfo } from '../content/items';
import { SHARDS } from '../content/runes';
import { champions, runesById, TARGET_DUMMY } from '../data';
import type { AbilitySlot } from '../engine/types';
import type { EvalMode } from './evaluate';
import { metricDef, type MetricId } from './metrics';
import type { CalcInput } from './types';

export interface SharedSetup {
  input: CalcInput;
  maxOrder: AbilitySlot[];
  autoRanks: boolean;
  mode: EvalMode;
  metric: MetricId;
}

const VERSION = 1;
export const SHARE_KEY = 'b';

const toBase64Url = (bytes: Uint8Array) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> => {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

async function pipe(bytes: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

export async function encodeSetup(setup: SharedSetup): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify({ v: VERSION, ...setup }));
  if (typeof CompressionStream === 'undefined') return 'j' + toBase64Url(json);
  return 'z' + toBase64Url(await pipe(json, new CompressionStream('deflate-raw')));
}

/** The setup in a payload, checked and filled from `fallback`; null if it can't be read. */
export async function decodeSetup(payload: string, fallback: SharedSetup): Promise<SharedSetup | null> {
  try {
    const kind = payload[0];
    let bytes = fromBase64Url(payload.slice(1));
    if (kind === 'z') bytes = await pipe(bytes, new DecompressionStream('deflate-raw'));
    else if (kind !== 'j') return null;
    const raw = JSON.parse(new TextDecoder().decode(bytes));
    return sanitize(raw, fallback);
  } catch {
    return null;
  }
}

/** Keep what is valid in this version of the app; anything else comes from `fallback`. */
function sanitize(raw: Partial<SharedSetup> & { v?: number }, fallback: SharedSetup): SharedSetup | null {
  const r = raw.input;
  if (!r || typeof r !== 'object' || !kits[r.champion]) return null;
  const f = fallback.input;
  const kit = kits[r.champion];
  const num = (v: unknown, d: number, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d);
  const slots: AbilitySlot[] = ['Q', 'W', 'E', 'R'];
  const actions = (list: unknown, d: string[]) =>
    Array.isArray(list) ? list.filter((a) => typeof a === 'string' && (a === 'AA' || slots.includes(a as AbilitySlot) || a.startsWith('item:'))) : d;

  const runes = r.runes;
  const validRunes =
    runes &&
    [runes.keystone, ...(runes.primary ?? []), ...(runes.secondary ?? [])].every((id) => runesById[id]) &&
    runes.primary?.length === 3 &&
    runes.secondary?.length === 2 &&
    runes.shards?.length === 3 &&
    runes.shards.every((s: string) => SHARDS[s]);
  const enemy = { ...f.enemy, ...(r.enemy ?? {}) };
  // Incoming damage: shares in 0–100, the type split summing to 100 (the split bars need it).
  const e = { ...f.scenario.ehp, ...(r.scenario?.ehp ?? {}) };
  for (const k of Object.keys(f.scenario.ehp) as (keyof typeof e)[]) e[k] = num(e[k], f.scenario.ehp[k], 0, k.endsWith('Pct') ? 100 : 1000);
  const split = e.physicalPct + e.magicPct + e.truePct;
  if (Math.abs(split - 100) > 1e-9) {
    const p = split > 0 ? Math.round((e.physicalPct / split) * 100) : f.scenario.ehp.physicalPct;
    const m = split > 0 ? Math.min(100 - p, Math.round((e.magicPct / split) * 100)) : f.scenario.ehp.magicPct;
    Object.assign(e, { physicalPct: p, magicPct: m, truePct: 100 - p - m });
  }
  if (enemy.champion !== TARGET_DUMMY && !champions[enemy.champion]) enemy.champion = f.enemy.champion;

  const input: CalcInput = {
    champion: r.champion,
    level: Math.round(num(r.level, f.level, 1, 18)),
    ranks: Object.fromEntries(slots.map((s) => [s, num(r.ranks?.[s], 0, 0, kit.abilities[s].maxRank)])) as Record<AbilitySlot, number>,
    items: Array.isArray(r.items) ? r.items.filter((id) => itemInfo.has(id)).slice(0, 6) : f.items,
    runes: validRunes ? runes : f.runes,
    enemy,
    scenario: {
      combo: actions(r.scenario?.combo, kit.defaultCombo) as CalcInput['scenario']['combo'],
      priority: actions(r.scenario?.priority, kit.defaultPriority) as CalcInput['scenario']['priority'],
      ehp: e,
      allyBuffs: Array.isArray(r.scenario?.allyBuffs) ? r.scenario.allyBuffs.filter((id: string) => ALLY_BUFFS.some((b) => b.id === id)) : [],
      allyItems: Array.isArray(r.scenario?.allyItems) ? r.scenario.allyItems.filter((id: number) => ALLY_ITEMS.some((a) => a.id === id)) : [],
    },
    options: r.options && typeof r.options === 'object' ? r.options : {},
    settings: r.settings && typeof r.settings === 'object' ? r.settings : {},
  };
  return {
    input,
    maxOrder: Array.isArray(raw.maxOrder) && raw.maxOrder.every((s) => slots.includes(s)) ? raw.maxOrder : [...kit.defaultMaxOrder],
    autoRanks: typeof raw.autoRanks === 'boolean' ? raw.autoRanks : fallback.autoRanks,
    mode: raw.mode === 'expr' ? 'expr' : 'sim',
    metric: typeof raw.metric === 'string' && !metricDef(raw.metric).error ? raw.metric : fallback.metric,
  };
}

/** The setup in the current URL, if any (`#b=...`). */
export const sharedPayload = (hash: string) => new URLSearchParams(hash.replace(/^#/, '')).get(SHARE_KEY);
