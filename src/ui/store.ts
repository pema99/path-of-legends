import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { ALLY_BUFFS, ALLY_ITEMS } from '../content/allies';
import { kits, isMeleeAt } from '../content/champions';
import { ANY_BOOTS, buyableBy, itemInfo, pseudoItem, recommendedPool } from '../content/items';
import type { EhpSettings } from '../engine/ehp';
import type { AbilitySlot, OptionValue } from '../engine/types';
import { DEFAULT_CHAMPION, initialInput, recommendedRunes } from '../model/defaults';
import type { EvalMode } from '../model/evaluate';
import { LEGACY_METRICS, type MetricId } from '../model/metrics';
import type { OptimizeResponse } from '../model/optimizer';
import { autoRanks } from '../model/ranks';
import { noRuneLocks, type RuneLocks, type RuneSearchResponse } from '../model/runeSearch';
import type { CalcInput, EnemyConfig, RunePage, Scenario } from '../model/types';
import type { CountResult, ItemsAndRunesResponse, LevelResult } from '../model/workerPool';

export type Tab = 'simulate' | 'optimize' | 'settings';
export type OptimizeMode = 'builds' | 'levels' | 'order';
/** What the optimizer chooses: items, the rune page (for the current items), or both. */
export type OptimizeTarget = 'items' | 'runes' | 'both';

export interface OptimizerConfig {
  pool: number[];
  locked: number[];
  slots: number;
  metric: MetricId;
  perGold: boolean;
  topK: number;
  /** Simulate, or evaluate damage as isolated-action expressions (faster). */
  mode: EvalMode;
  target: OptimizeTarget;
  /** Parts of the current rune page the rune search keeps. */
  runeLocks: RuneLocks;
}

interface State {
  input: CalcInput;
  maxOrder: AbilitySlot[];
  autoRanks: boolean;
  optimizer: OptimizerConfig;
  sweep: { enemyFollows: boolean; from: number; to: number };
  tab: Tab;
  optimizeMode: OptimizeMode;

  // transient (not persisted)
  /** `key` identifies the settings a result was computed from (stale if it differs). */
  optResult: (OptimizeResponse & { config: OptimizerConfig; ms: number; key: string }) | null;
  sweepResult: { levels: LevelResult[]; metric: MetricId; perGold: boolean; key: string } | null;
  orderResult: { counts: CountResult[]; metric: MetricId; perGold: boolean; key: string } | null;
  runeResult: (RuneSearchResponse & { metric: MetricId; perGold: boolean; ms: number; key: string }) | null;
  bothResult: (ItemsAndRunesResponse & { config: OptimizerConfig; ms: number; key: string }) | null;
  running: null | { kind: 'optimize' | 'sweep' | 'order' | 'runes' | 'both'; progress: number };

  setTab(tab: Tab): void;
  setOptimizeMode(mode: OptimizeMode): void;
  setInput(patch: Partial<CalcInput>): void;
  /** Switch "my champion": ranks, combo, rotation, runes and item pool reset to its defaults. */
  setChampion(champion: string): void;
  setLevel(level: number): void;
  setRank(slot: AbilitySlot, rank: number): void;
  setAutoRanks(on: boolean): void;
  setMaxOrder(order: AbilitySlot[]): void;
  setItems(items: number[]): void;
  setEnemy(patch: Partial<EnemyConfig>): void;
  setRunes(patch: Partial<RunePage>): void;
  setScenario(patch: Partial<Scenario>): void;
  setEhp(patch: Partial<EhpSettings>): void;
  setOption(effectId: string, optionId: string, value: OptionValue): void;
  setSetting(id: string, value: OptionValue): void;
  setOptimizer(patch: Partial<OptimizerConfig>): void;
  setSweep(patch: Partial<State['sweep']>): void;
  set(patch: Partial<Pick<State, 'optResult' | 'sweepResult' | 'orderResult' | 'runeResult' | 'bothResult' | 'running'>>): void;
  /** Apply a shared setup (from a link). */
  loadShared(setup: { input: CalcInput; maxOrder: AbilitySlot[]; autoRanks: boolean; mode: EvalMode; metric: MetricId }): void;
  reset(): void;
}

const initialOptimizer = (): OptimizerConfig => ({
  pool: recommendedPool(DEFAULT_CHAMPION, isMeleeAt(DEFAULT_CHAMPION, initialInput().level)),
  locked: [ANY_BOOTS],
  slots: 6,
  metric: 'combo',
  perGold: false,
  // Results kept per search; the table shows them progressively (infinite scroll).
  topK: 500,
  mode: 'sim',
  target: 'items',
  runeLocks: noRuneLocks(),
});

const NO_RESULTS = { optResult: null, sweepResult: null, orderResult: null, runeResult: null, bothResult: null };

/**
 * Saved state from another build of the app, on every load (not only when the version changes):
 * a champion without a kit falls back to the default setup, items and ally picks that no longer
 * exist are dropped (evaluating an unknown item throws).
 */
export function sanitizePersisted(s: Partial<State>): Partial<State> {
  // A champion whose kit no longer exists falls back to the default setup, including the item
  // pool (the old one was that champion's Recommended items).
  if (s.input && !kits[s.input.champion]) {
    s.input = initialInput();
    s.maxOrder = [...kits[DEFAULT_CHAMPION].defaultMaxOrder];
    if (s.optimizer)
      s.optimizer = { ...s.optimizer, pool: recommendedPool(DEFAULT_CHAMPION, isMeleeAt(DEFAULT_CHAMPION, s.input.level)), locked: [] };
  }
  const known = (id: number) => itemInfo.has(id);
  if (s.input) {
    const sc = s.input.scenario ?? initialInput().scenario;
    s.input = {
      ...s.input,
      items: (s.input.items ?? []).filter(known),
      scenario: {
        ...sc,
        allyItems: (sc.allyItems ?? []).filter((id) => ALLY_ITEMS.some((a) => a.id === id)),
        allyBuffs: (sc.allyBuffs ?? []).filter((id) => ALLY_BUFFS.some((b) => b.id === id)),
      },
    };
  }
  if (s.optimizer)
    s.optimizer = {
      ...s.optimizer,
      pool: (s.optimizer.pool ?? []).filter(known),
      locked: (s.optimizer.locked ?? []).filter((id) => known(id) || !!pseudoItem(id)),
    };
  return s;
}

export const useStore = create<State>()(
  persist(
    (set, get) => ({
      input: initialInput(),
      maxOrder: [...kits[DEFAULT_CHAMPION].defaultMaxOrder],
      autoRanks: true,
      optimizer: initialOptimizer(),
      sweep: { enemyFollows: true, from: 1, to: 18 },
      tab: 'simulate',
      optimizeMode: 'builds',
      optResult: null,
      sweepResult: null,
      orderResult: null,
      runeResult: null,
      bothResult: null,
      running: null,

      setTab: (tab) => set({ tab }),
      setOptimizeMode: (optimizeMode) => set({ optimizeMode }),
      setInput: (patch) => set({ input: { ...get().input, ...patch } }),
      setChampion: (champion) => {
        const kit = kits[champion];
        if (!kit) return;
        const { input, optimizer } = get();
        const melee = isMeleeAt(champion, input.level);
        const maxOrder = [...kit.defaultMaxOrder];
        set({
          maxOrder,
          autoRanks: true,
          input: {
            ...input,
            champion,
            ranks: autoRanks(input.level, maxOrder, kit),
            items: input.items.filter((id) => buyableBy(id, melee, champion)),
            runes: recommendedRunes(champion) ?? input.runes,
            scenario: { ...input.scenario, combo: [...kit.defaultCombo], priority: [...kit.defaultPriority] },
          },
          optimizer: {
            ...optimizer,
            pool: recommendedPool(champion, melee),
            locked: optimizer.locked.filter((id) => buyableBy(id, melee, champion)),
            runeLocks: noRuneLocks(),
          },
          ...NO_RESULTS,
        });
      },
      setLevel: (level) => {
        const { input, autoRanks: auto, maxOrder } = get();
        set({
          input: {
            ...input,
            level,
            ranks: auto ? autoRanks(level, maxOrder, kits[input.champion]) : input.ranks,
          },
        });
      },
      setRank: (slot, rank) => {
        const { input } = get();
        set({ autoRanks: false, input: { ...input, ranks: { ...input.ranks, [slot]: rank } } });
      },
      setAutoRanks: (on) => {
        const { input, maxOrder } = get();
        set({ autoRanks: on, input: on ? { ...input, ranks: autoRanks(input.level, maxOrder, kits[input.champion]) } : input });
      },
      setMaxOrder: (order) => {
        const { input, autoRanks: auto } = get();
        set({ maxOrder: order, input: auto ? { ...input, ranks: autoRanks(input.level, order, kits[input.champion]) } : input });
      },
      setItems: (items) => set({ input: { ...get().input, items } }),
      setEnemy: (patch) => set({ input: { ...get().input, enemy: { ...get().input.enemy, ...patch } } }),
      setRunes: (patch) => set({ input: { ...get().input, runes: { ...get().input.runes, ...patch } } }),
      setScenario: (patch) => set({ input: { ...get().input, scenario: { ...get().input.scenario, ...patch } } }),
      setEhp: (patch) => {
        const sc = get().input.scenario;
        set({ input: { ...get().input, scenario: { ...sc, ehp: { ...sc.ehp, ...patch } } } });
      },
      setOption: (effectId, optionId, value) => {
        const input = get().input;
        set({
          input: {
            ...input,
            options: { ...input.options, [effectId]: { ...input.options[effectId], [optionId]: value } },
          },
        });
      },
      setSetting: (id, value) => set({ input: { ...get().input, settings: { ...get().input.settings, [id]: value } } }),
      setOptimizer: (patch) => set({ optimizer: { ...get().optimizer, ...patch } }),
      setSweep: (patch) => set({ sweep: { ...get().sweep, ...patch } }),
      set: (patch) => set(patch),
      loadShared: ({ input, maxOrder, autoRanks: auto, mode, metric }) => {
        const { optimizer } = get();
        const melee = isMeleeAt(input.champion, input.level);
        const sameChampion = get().input.champion === input.champion;
        set({
          input,
          maxOrder,
          autoRanks: auto,
          optimizer: {
            ...optimizer,
            mode,
            metric,
            // Another champion: its Recommended pool, as when picking it.
            pool: sameChampion ? optimizer.pool : recommendedPool(input.champion, melee),
            locked: optimizer.locked.filter((id) => buyableBy(id, melee, input.champion)),
            runeLocks: noRuneLocks(),
          },
          tab: 'simulate',
          ...NO_RESULTS,
        });
      },
      reset: () =>
        set({
          input: initialInput(),
          maxOrder: [...kits[DEFAULT_CHAMPION].defaultMaxOrder],
          autoRanks: true,
          optimizer: initialOptimizer(),
          ...NO_RESULTS,
        }),
    }),
    {
      name: 'path-of-legends',
      version: 12,
      migrate: (persisted, version) => {
        const s = persisted as Partial<State>;
        if (version < 2) {
          const old = (persisted as { tab?: string }).tab;
          s.tab = old === 'settings' ? 'settings' : old === 'optimizer' || old === 'levels' ? 'optimize' : 'simulate';
          if (s.optimizer && !(['combo', 'dps', 'ehp'] as string[]).includes(s.optimizer.metric)) s.optimizer.metric = 'combo';
        }
        if (version < 4 && s.optimizer) s.optimizer.mode ??= 'sim';
        // v5: the default pool became the champion's Recommended items.
        if (version < 5 && s.optimizer && s.input)
          s.optimizer.pool = recommendedPool(s.input.champion, isMeleeAt(s.input.champion, s.input.level));
        // v6: un-upgraded Boots (1001) were briefly part of the Recommended default.
        if (version < 6 && s.optimizer) s.optimizer.pool = s.optimizer.pool.filter((id) => id !== 1001);
        // v8: more results kept per run.
        if (version < 8 && s.optimizer) s.optimizer.topK = 500;
        // v10: metrics are expressions (old ids for products map to theirs).
        if (version < 10 && s.optimizer) s.optimizer = { ...s.optimizer, metric: LEGACY_METRICS[s.optimizer.metric] ?? s.optimizer.metric };
        // v9: rune optimization.
        if (version < 9 && s.optimizer) s.optimizer = { ...s.optimizer, target: 'items', runeLocks: noRuneLocks() };
        // v7: drop items that are no longer buildable (un-upgraded Boots were removed entirely).
        if (version < 7) {
          const known = (id: number) => itemInfo.has(id);
          if (s.input) s.input = { ...s.input, items: s.input.items.filter(known) };
          if (s.optimizer) s.optimizer = { ...s.optimizer, pool: (s.optimizer.pool ?? []).filter(known), locked: (s.optimizer.locked ?? []).filter(known) };
        }
        // v12: "any boots" is locked unless real boots are.
        if (version < 12 && s.optimizer && !(s.optimizer.locked ?? []).some((id) => id === ANY_BOOTS || itemInfo.get(id)?.isBoots))
          s.optimizer = { ...s.optimizer, locked: [...(s.optimizer.locked ?? []), ANY_BOOTS] };
        // v11: incoming physical damage has basic-attack and crit shares.
        if (version < 11 && s.input?.scenario?.ehp) s.input.scenario.ehp = { ...{ basicPct: 50, critPct: 50 }, ...(s.input.scenario.ehp as Partial<typeof s.input.scenario.ehp>) } as typeof s.input.scenario.ehp;
        if (version < 3 && s.input?.scenario) delete (s.input.scenario as { duration?: number }).duration;
        return s as State;
      },
      // Runs on every load, after any migration.
      merge: (persisted, current) => ({ ...current, ...sanitizePersisted((persisted ?? {}) as Partial<State>) }),
      partialize: (s) => ({
        input: s.input,
        maxOrder: s.maxOrder,
        autoRanks: s.autoRanks,
        optimizer: s.optimizer,
        sweep: s.sweep,
        tab: s.tab,
        optimizeMode: s.optimizeMode,
      }),
    },
  ),
);
