import { kits, isMeleeAt } from '../content/champions';
import { itemCost, itemEffect } from '../content/items';
import { runeEffect, SHARDS } from '../content/runes';
import { allyBuffEffects, allyEffects, allyItemStacksWithOwn } from '../content/allies';
import { champions, DUMMY_STATS, getItem, TARGET_DUMMY } from '../data';
import { computeEhp, type EhpResult } from '../engine/ehp';
import { Simulator, type SheetMemo, type SimConfig, type SimResult } from '../engine/sim';
import { baseSheet, SheetResolver, statAtLevel, statsToBlock } from '../engine/stats';
import type {
  AbilitySlot,
  ActionId,
  ChampionKit,
  DefenseContribution,
  Effect,
  EffectContext,
  Modifier,
  OptionValue,
  StatSheet,
  TargetProfile,
} from '../engine/types';
import costsJson from '../data/generated/costs.json';
import { analyticEvaluate, analyticOom, analyticReady } from '../engine/analytic';
import { expressionCombo, expressionDps } from './expression';
import { settingDefault } from './settings';
import type { CalcInput, RunePage } from './types';

export interface Evaluation {
  sheet: StatSheet;
  kit: ChampionKit;
  effects: Effect[];
  target: TargetProfile;
  cost: number;
  /** Seconds of healing and shielding that count toward eHP+ (setting). */
  fightLength: number;
  combo?: SimResult;
  /** Long-run DPS of the priority rotation. */
  dps?: SimResult;
  ehp?: EhpResult;
  /** The priority rotation from full mana until out of mana (or 180 s). */
  oom?: SimResult & { outOfMana: boolean };
}

export interface Want {
  combo?: boolean;
  /** true, or steady-state window options (for verification). */
  dps?: boolean | { warmup?: number; minWindow?: number; maxHorizon?: number };
  ehp?: boolean;
  /** The rotation until out of mana. */
  oom?: boolean;
  /**
   * How damage metrics are computed: simulate the rotation/combo (default), or closed-form
   * formulas (engine/analytic.ts; the measured model of expression.ts for content without them).
   * eHP is always a closed-form expression.
   */
  mode?: EvalMode;
}

export type EvalMode = 'sim' | 'expr';

export const runeIds = (page: RunePage) => [page.keystone, ...page.primary, ...page.secondary].filter(Boolean);

export function targetProfile(input: CalcInput): TargetProfile {
  const e = input.enemy;
  if (e.champion === TARGET_DUMMY)
    return {
      champion: e.champion,
      level: e.level,
      maxHealth: DUMMY_STATS.health + e.bonusHealth,
      armor: DUMMY_STATS.armor + e.bonusArmor,
      mr: DUMMY_STATS.mr + e.bonusMr,
      bonusArmor: e.bonusArmor,
      bonusMr: e.bonusMr,
      startHealthPct: e.startHealthPct / 100,
      undying: true,
    };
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

/**
 * Precomputes everything that doesn't depend on the item set, so the optimizer
 * can evaluate many builds for the same input cheaply.
 */
export function makeEvaluator(input: CalcInput) {
  const champ = champions[input.champion];
  const kit = kits[input.champion];
  if (!champ || !kit) throw new Error(`No kit for ${input.champion}`);
  const isMelee = isMeleeAt(input.champion, input.level);
  const start = baseSheet(champ.stats, input.level, champ.adaptiveType === 'Physical' ? 'ad' : 'ap');
  const target = targetProfile(input);
  // Attack windup as a fraction of the attack: cast/total time where the wiki has them, else
  // 0.3 + attack delay offset (the game's formula), else 25%.
  const st = champ.stats;
  const windupFraction =
    st.attackCastTime && st.attackTotalTime
      ? st.attackCastTime / st.attackTotalTime
      : st.attackDelayOffset != null
        ? 0.3 + st.attackDelayOffset
        : 0.25;

  // Settings and per-effect options, resolved once.
  const settings = new Map<string, OptionValue>();
  const setting = <T extends OptionValue>(id: string) => {
    let v = settings.get(id);
    if (v === undefined && !settings.has(id)) settings.set(id, (v = settingValue(input, id)));
    return v as T;
  };
  const settingOf = (id: string) => setting(id);
  const optionCache = new Map<string, Map<string, OptionValue>>();
  const optOf = (e: Effect) => {
    let m = optionCache.get(e.id);
    if (!m) {
      m = new Map();
      for (const o of e.options ?? []) m.set(o.id, input.options[e.id]?.[o.id] ?? o.default);
      optionCache.set(e.id, m);
    }
    return m;
  };
  const byId = new Map<string, Effect>();
  const opt = (effectId: string, optionId: string) => {
    const e = byId.get(effectId);
    return e ? (optOf(e).get(optionId) ?? 0) : 0;
  };

  const ctxFor = (e: Effect, items: number[], itemStatKeys: Set<string>): EffectContext => ({
    level: input.level,
    isMelee,
    gameMinute: setting<number>('gameMinute'),
    selfHealthPct: setting<number>('selfHealthPct'),
    itemIds: items,
    itemStatKeys,
    rank: (slot) => input.ranks[slot],
    opt: <T extends OptionValue>(id: string) => (optOf(e).get(id) ?? 0) as T,
    setting,
  });

  const shardEffects = input.runes.shards.map((sh) => SHARDS[sh]?.effect).filter((e): e is Effect => !!e);
  const runeEffects = runeIds(input.runes).map(runeEffect);
  const allyBuffFx = allyBuffEffects(input.scenario.allyBuffs);
  // Allies' items, with their item ids: most add nothing when you own the item too.
  const allyItemFx = allyEffects(input.scenario.allyItems).map((e) => ({ e, item: Number(e.id.slice('ally:'.length)) }));
  for (const e of [kit.effect, ...runeEffects, ...shardEffects, ...allyBuffFx, ...allyItemFx.map((a) => a.e)]) byId.set(e.id, e);

  // Modifiers that never depend on the item set.
  const noItems = new Set<string>();
  const fixedMods: Modifier[] = [];
  for (const e of [kit.effect, ...shardEffects, ...allyBuffFx]) if (e.modifiers) fixedMods.push(...e.modifiers(ctxFor(e, [], noItems)));
  const allyItemMods = allyItemFx.map(({ e }) => (e.modifiers ? e.modifiers(ctxFor(e, [], noItems)) : []));
  // Item modifiers depend only on the item's own options and level: cache per item.
  const itemModCache = new Map<number, Modifier[]>();
  const itemMods = (id: number) => {
    let m = itemModCache.get(id);
    if (!m) {
      const e = itemEffect(id);
      m = e.modifiers ? e.modifiers(ctxFor(e, [], noItems)) : [];
      itemModCache.set(id, m);
    }
    return m;
  };

  // Rune modifiers may depend on the items (Jack of All Trades). Those that never read the items
  // (and have no function values, which could read them later) are kept from the first build.
  const runeModCache = new Map<Effect, Modifier[]>();
  const runeMods = (e: Effect, items: number[], statKeys: () => Set<string>) => {
    const cached = runeModCache.get(e);
    if (cached) return cached;
    const itemStatKeys = statKeys();
    let readsItems = false;
    const ctx: EffectContext = {
      ...ctxFor(e, items, itemStatKeys),
      get itemIds() {
        readsItems = true;
        return items;
      },
      get itemStatKeys() {
        readsItems = true;
        return itemStatKeys;
      },
    };
    const mods = e.modifiers!(ctx);
    if (!readsItems && mods.every((m) => typeof m.value !== 'function')) runeModCache.set(e, mods);
    return mods;
  };

  /** `extraMods`: modifiers added on top of the build (stat values: "+1000 gold of AP"). */
  // DPS window (setting): the default 240 s stretches to several cycles of the longest cooldown
  // (up to 600 s); shorter is a fixed window (faster, less precise), longer a longer minimum.
  const windowSetting = Number(setting('dpsWindow')) || 240;
  const nearbyEnemies = Math.max(0, Math.round(Number(setting('nearbyEnemies')) || 0));
  const dpsWindow = windowSetting < 240 ? { minWindow: windowSetting, maxHorizon: windowSetting } : { minWindow: windowSetting };

  function evaluateItems(items: number[], want: Want, extraMods?: Modifier[]): Evaluation {
    const itemEffects = items.map(itemEffect);
    for (const e of itemEffects) byId.set(e.id, e);
    const allyFx = [...allyBuffFx];
    const mods: Modifier[] = [...fixedMods];
    allyItemFx.forEach((a, i) => {
      if (items.includes(a.item) && !allyItemStacksWithOwn(a.item)) return;
      allyFx.push(a.e);
      mods.push(...allyItemMods[i]);
    });
    const effects = [kit.effect, ...itemEffects, ...runeEffects, ...shardEffects, ...allyFx];

    // The stat keys of the items, made only if a rune's modifiers are computed for this build.
    let itemStatKeys: Set<string> | undefined;
    const statKeys = () => {
      if (!itemStatKeys) {
        itemStatKeys = new Set<string>();
        for (const id of items) for (const k of statKeysOf(id)) itemStatKeys.add(k);
      }
      return itemStatKeys;
    };

    for (const id of items) mods.push(...itemMods(id));
    for (const e of runeEffects) if (e.modifiers) mods.push(...runeMods(e, items, statKeys));
    if (extraMods) mods.push(...extraMods);
    const resolver = new SheetResolver(start, mods);
    const sheet = resolver.resolve([]);
    let cost = 0;
    for (const id of items) cost += itemCost(id);
    const out: Evaluation = { sheet, kit, effects, target, cost, fightLength: setting<number>('fightLength') };

    const sheetMemo: SheetMemo = [];
    const simConfig = (): SimConfig => ({
      startSheet: start,
      staticMods: mods,
      sheetMemo,
      resolver,
      sheet,
      kit,
      ranks: input.ranks,
      effects,
      target,
      isMelee,
      windupFraction,
      windupModifier: st.windupModifier ?? undefined,
      baseWindup: st.windupModifier != null ? windupFraction / st.as[0] : undefined,
      attackTravel: st.range && st.missileSpeed ? st.range / st.missileSpeed : 0,
      opt,
      setting: settingOf,
      nearbyEnemies,
    });

    const expr = want.mode === 'expr';
    // Analytical: the closed-form model when every ability and effect in play has a formula;
    // otherwise the measured model.
    const closedForm = (actions: ActionId[]) => analyticReady(simConfig(), actions);
    if (want.combo)
      out.combo = expr
        ? closedForm(input.scenario.combo)
          ? analyticEvaluate(simConfig(), { combo: input.scenario.combo })
          : expressionCombo(simConfig(), input.scenario.combo, { dotTail: !!setting('dotTail') })
        : new Simulator(simConfig()).runCombo(input.scenario.combo, { dotTail: !!setting('dotTail') });
    if (want.dps)
      out.dps = expr
        ? closedForm(input.scenario.priority)
          ? analyticEvaluate(simConfig(), { dps: input.scenario.priority })
          : expressionDps(simConfig(), input.scenario.priority)
        : new Simulator(simConfig()).runSteadyState(input.scenario.priority, want.dps === true ? dpsWindow : want.dps);
    if (want.oom) {
      // Mana: the pool, base regeneration (per 5 s, scaled by bonus regeneration) per second, ability costs.
      const champ = champions[input.champion];
      const costs = (costsJson as Record<string, Partial<Record<AbilitySlot, number[]>>>)[input.champion] ?? {};
      const mp5 = champ?.stats.mp5 ? statAtLevel(champ.stats.mp5, input.level) : 0;
      const mana = { max: sheet.total.mana, regen: (mp5 * (1 + sheet.total.manaRegen / 100)) / 5, costs };
      out.oom =
        expr && closedForm(input.scenario.priority)
          ? analyticOom(simConfig(), input.scenario.priority, mana)
          : new Simulator({ ...simConfig(), mana }).runUntilOom(input.scenario.priority);
    }
    if (want.ehp) {
      const contributions: DefenseContribution[] = [];
      for (const e of effects) {
        if (!e.defense) continue;
        const c = e.defense({
          sheet,
          isMelee,
          opt: <T extends OptionValue>(id: string) => (optOf(e).get(id) ?? 0) as T,
          setting,
          rank: (slot) => input.ranks[slot as keyof typeof input.ranks] ?? 0,
        });
        if (c) contributions.push(c);
      }
      out.ehp = computeEhp(sheet, contributions, input.scenario.ehp);
    }
    return out;
  }

  return Object.assign(evaluateItems, {
    /** Behavior modifiers for an item under this input's options (cached). */
    itemModifiers: itemMods,
    runeIds: runeEffects.map((e) => e.id),
  });
}

export const evaluate = (input: CalcInput, want: Want): Evaluation => makeEvaluator(input)(input.items, want);
