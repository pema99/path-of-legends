import { kits } from '../content/champions';
import { itemCost, itemEffect } from '../content/items';
import { runeEffect, SHARDS } from '../content/runes';
import { champions, getItem } from '../data';
import { computeEhp, type EhpResult } from '../engine/ehp';
import { Simulator, type SimResult } from '../engine/sim';
import { baseSheet, resolveSheet, statAtLevel, statsToBlock } from '../engine/stats';
import type {
  ChampionKit,
  DefenseContribution,
  Effect,
  EffectContext,
  Modifier,
  OptionValue,
  StatSheet,
  TargetProfile,
} from '../engine/types';
import { settingDefault } from './settings';
import type { CalcInput, RunePage } from './types';

export interface Evaluation {
  sheet: StatSheet;
  kit: ChampionKit;
  effects: Effect[];
  target: TargetProfile;
  cost: number;
  combo?: SimResult;
  sustained?: SimResult;
  ehp?: EhpResult;
}

export interface Want {
  combo?: boolean;
  sustained?: boolean;
  ehp?: boolean;
}

export const runeIds = (page: RunePage) => [page.keystone, ...page.primary, ...page.secondary].filter(Boolean);

export function targetProfile(input: CalcInput): TargetProfile {
  const e = input.enemy;
  const c = champions[e.champion];
  const armor = statAtLevel(c.stats.armor, e.level);
  const mr = statAtLevel(c.stats.mr, e.level);
  return {
    champion: e.champion,
    level: e.level,
    maxHealth: statAtLevel(c.stats.hp, e.level) + e.bonusHealth,
    armor: armor + e.bonusArmor,
    mr: mr + e.bonusMr,
    bonusArmor: e.bonusArmor,
    bonusMr: e.bonusMr,
    startHealthPct: e.startHealthPct / 100,
  };
}

export function collectEffects(input: CalcInput, kit: ChampionKit): Effect[] {
  return [
    kit.effect,
    ...input.items.map(itemEffect),
    ...runeIds(input.runes).map(runeEffect),
    ...input.runes.shards.map((s) => SHARDS[s]?.effect).filter((e): e is Effect => !!e),
  ];
}

export function optionValue(input: CalcInput, effect: Effect, optionId: string): OptionValue {
  const v = input.options[effect.id]?.[optionId];
  if (v !== undefined) return v;
  return effect.options?.find((o) => o.id === optionId)?.default ?? 0;
}

export const settingValue = (input: CalcInput, id: string): OptionValue => input.settings[id] ?? settingDefault(id);

const statKeyCache = new Map<number, string[]>();
const statKeysOf = (id: number) => {
  let keys = statKeyCache.get(id);
  if (!keys) statKeyCache.set(id, (keys = Object.keys(statsToBlock(getItem(id)?.stats ?? {}))));
  return keys;
};

export function evaluate(input: CalcInput, want: Want): Evaluation {
  const champ = champions[input.champion];
  const kit = kits[input.champion];
  if (!champ || !kit) throw new Error(`No kit for ${input.champion}`);
  const isMelee = champ.rangeType === 'Melee';
  const effects = collectEffects(input, kit);
  const byId = new Map(effects.map((e) => [e.id, e]));

  const itemStatKeys = new Set<string>();
  for (const id of input.items) for (const k of statKeysOf(id)) itemStatKeys.add(k);

  const setting = <T extends OptionValue>(id: string) => settingValue(input, id) as T;
  const ctxFor = (e: Effect): EffectContext => ({
    level: input.level,
    isMelee,
    gameMinute: setting<number>('gameMinute'),
    selfHealthPct: setting<number>('selfHealthPct'),
    itemIds: input.items,
    itemStatKeys,
    opt: <T extends OptionValue>(id: string) => optionValue(input, e, id) as T,
    setting,
  });

  const start = baseSheet(champ.stats, input.level, champ.adaptiveType === 'Physical' ? 'ad' : 'ap');
  const mods: Modifier[] = [];
  for (const e of effects) if (e.modifiers) mods.push(...e.modifiers(ctxFor(e)));
  const sheet = resolveSheet(start, mods);
  const target = targetProfile(input);
  const cost = input.items.reduce((s, id) => s + itemCost(id), 0);

  const out: Evaluation = { sheet, kit, effects, target, cost };

  const simConfig = () => ({
    startSheet: start,
    staticMods: mods,
    sheet,
    kit,
    ranks: input.ranks,
    effects,
    target,
    isMelee,
    windupFraction:
      champ.stats.attackCastTime && champ.stats.attackTotalTime
        ? champ.stats.attackCastTime / champ.stats.attackTotalTime
        : 0.25,
    opt: (effectId: string, optionId: string) => {
      const e = byId.get(effectId);
      return e ? optionValue(input, e, optionId) : 0;
    },
    setting: (id: string) => settingValue(input, id),
  });

  if (want.combo) {
    out.combo = new Simulator(simConfig()).runCombo(input.scenario.combo, {
      dotTail: !!settingValue(input, 'dotTail'),
    });
  }
  if (want.sustained) {
    out.sustained = new Simulator(simConfig()).runSustained(input.scenario.priority, input.scenario.duration);
  }
  if (want.ehp) {
    const contributions: DefenseContribution[] = [];
    for (const e of effects) {
      if (!e.defense) continue;
      const c = e.defense({
        sheet,
        isMelee,
        opt: <T extends OptionValue>(id: string) => optionValue(input, e, id) as T,
        setting,
        rank: (slot) => input.ranks[slot as keyof typeof input.ranks] ?? 0,
      });
      if (c) contributions.push(c);
    }
    out.ehp = computeEhp(sheet, contributions, input.scenario.ehp);
  }
  return out;
}
