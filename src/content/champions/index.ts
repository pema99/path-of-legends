import type { ChampionKit } from '../../engine/types';

/**
 * Every kit module in this folder (one file per champion, see docs/KITS.md) is picked up
 * automatically: any export that looks like a ChampionKit is registered under its key.
 */
const modules = import.meta.glob<Record<string, unknown>>(['./*.ts', '!./*.test.ts', '!./index.ts', '!./shared.ts'], {
  eager: true,
});

const isKit = (v: unknown): v is ChampionKit =>
  typeof v === 'object' && v !== null && 'key' in v && 'abilities' in v && 'effect' in v;

/** Champions with a full kit module (selectable as "my champion"), by champion key. */
export const kits: Record<string, ChampionKit> = {};
for (const m of Object.values(modules)) for (const v of Object.values(m)) if (isKit(v)) kits[v.key] = v;
