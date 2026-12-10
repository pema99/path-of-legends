/**
 * Rune and stat shard effects. Values from the wiki's Template:Rune_data_* pages.
 * Rune ids match Data Dragon's runesReforged.json.
 */
import { icons, runesById } from '../../data';
import type { Effect } from '../../engine/types';
import { domination } from './domination';
import { inspiration } from './inspiration';
import { precision } from './precision';
import { resolve } from './resolve';
import { rid, type RuneBehavior } from './shared';
import { sorcery } from './sorcery';

const behaviors: Record<number, RuneBehavior> = { ...precision, ...domination, ...sorcery, ...resolve, ...inspiration };

const effectCache = new Map<number, Effect>();

export const isRuneModeled = (id: number) => id in behaviors;

export function runeEffect(id: number): Effect {
  const cached = effectCache.get(id);
  if (cached) return cached;
  const data = runesById[id];
  const b = behaviors[id] ?? {};
  const e: Effect = {
    id: rid(id),
    name: data?.name ?? `Rune ${id}`,
    kind: 'rune',
    icon: data ? icons.rune(data.icon) : undefined,
    ...b,
    modifiers: b.modifiers ? (ctx) => b.modifiers!(ctx).map((m) => ({ kind: 'rune' as const, ...m })) : undefined,
  };
  effectCache.set(id, e);
  return e;
}

// ------------------------------------------------------------- stat shards

export interface ShardDef {
  id: string;
  name: string;
  icon: string;
  describe: (level: number) => string;
  effect: Effect;
}

const shard = (
  id: string,
  name: string,
  iconFile: string,
  describe: (level: number) => string,
  mods: Effect['modifiers'],
): ShardDef => ({
  id,
  name,
  icon: icons.shard(iconFile),
  describe,
  effect: { id: `shard:${id}`, name, kind: 'shard', modifiers: mods },
});

export const SHARDS: Record<string, ShardDef> = {
  adaptive: shard('adaptive', 'Adaptive Force', 'statmodsadaptiveforceicon.png', () => '+9 Adaptive Force', () => [
    { stat: 'adaptiveForce', op: 'add', value: 9, kind: 'shard' },
  ]),
  attackSpeed: shard('attackSpeed', 'Attack Speed', 'statmodsattackspeedicon.png', () => '+10% Attack Speed', () => [
    { stat: 'attackSpeed', op: 'add', value: 10, kind: 'shard' },
  ]),
  abilityHaste: shard('abilityHaste', 'Ability Haste', 'statmodscdrscalingicon.png', () => '+8 Ability Haste', () => [
    { stat: 'abilityHaste', op: 'add', value: 8, kind: 'shard' },
  ]),
  moveSpeed: shard('moveSpeed', 'Move Speed', 'statmodsmovementspeedicon.png', () => '+2.5% Move Speed', () => [
    { stat: 'moveSpeedPct', op: 'add', value: 2.5, kind: 'shard' },
  ]),
  healthScaling: shard('healthScaling', 'Health Scaling', 'statmodshealthscalingicon.png', (l) => `+${10 * l} Health (10–180)`, (ctx) => [
    { stat: 'health', op: 'add', value: 10 * ctx.level, kind: 'shard' },
  ]),
  health: shard('health', 'Health', 'statmodshealthplusicon.png', () => '+65 Health', () => [
    { stat: 'health', op: 'add', value: 65, kind: 'shard' },
  ]),
  tenacity: shard('tenacity', 'Tenacity and Slow Resist', 'statmodstenacityicon.png', () => '+15% Tenacity and Slow Resist', () => [
    { stat: 'tenacity', op: 'add', value: 15, kind: 'shard' },
  ]),
};

export const SHARD_ROWS: string[][] = [
  ['adaptive', 'attackSpeed', 'abilityHaste'],
  ['adaptive', 'moveSpeed', 'healthScaling'],
  ['health', 'tenacity', 'healthScaling'],
];
