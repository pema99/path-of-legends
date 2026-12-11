import { champions as championData } from '../../data';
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

/**
 * Melee at this level? A kit can override the champion data by level (Kayle is ranged from 6);
 * evaluation, item buyability and pools all use this.
 */
export function isMeleeAt(champion: string, level: number): boolean {
  return kits[champion]?.isMelee?.(level) ?? championData[champion]?.rangeType === 'Melee';
}
