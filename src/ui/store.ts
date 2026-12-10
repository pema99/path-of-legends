import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { kits } from '../content/champions';
import { defaultPool } from '../content/items';
import type { EhpSettings } from '../engine/ehp';
import type { AbilitySlot, OptionValue } from '../engine/types';
import { defaultInput } from '../model/defaults';
import type { MetricId } from '../model/metrics';
import type { OptimizeResponse } from '../model/optimizer';
import { autoRanks } from '../model/ranks';
import type { CalcInput, EnemyConfig, RunePage, Scenario } from '../model/types';
import type { LevelResult } from '../model/workerPool';

export type Tab = 'build' | 'optimizer' | 'levels' | 'settings';

export interface OptimizerConfig {
  pool: number[];
  locked: number[];
  slots: number;
  metric: MetricId;
  perGold: boolean;
  topK: number;
}

interface State {
  input: CalcInput;
  maxOrder: AbilitySlot[];
  autoRanks: boolean;
  optimizer: OptimizerConfig;
  sweep: { enemyFollows: boolean; from: number; to: number };
  tab: Tab;

  // transient (not persisted)
  optResult: (OptimizeResponse & { config: OptimizerConfig; ms: number }) | null;
  sweepResult: { levels: LevelResult[]; metric: MetricId; perGold: boolean } | null;
  running: null | { kind: 'optimize' | 'sweep'; progress: number };

  setTab(tab: Tab): void;
  setInput(patch: Partial<CalcInput>): void;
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
  set(patch: Partial<Pick<State, 'optResult' | 'sweepResult' | 'running'>>): void;
  reset(): void;
}

const initialOptimizer = (): OptimizerConfig => ({
  pool: [...defaultPool],
  locked: [3047],
  slots: 6,
  metric: 'combo',
  perGold: false,
  topK: 25,
});

export const useStore = create<State>()(
  persist(
    (set, get) => ({
      input: defaultInput(),
      maxOrder: [...kits.TahmKench.defaultMaxOrder],
      autoRanks: true,
      optimizer: initialOptimizer(),
      sweep: { enemyFollows: true, from: 1, to: 18 },
      tab: 'build',
      optResult: null,
      sweepResult: null,
      running: null,

      setTab: (tab) => set({ tab }),
      setInput: (patch) => set({ input: { ...get().input, ...patch } }),
      setLevel: (level) => {
        const { input, autoRanks: auto, maxOrder } = get();
        set({
          input: {
            ...input,
            level,
            ranks: auto ? autoRanks(level, maxOrder) : input.ranks,
          },
        });
      },
      setRank: (slot, rank) => {
        const { input } = get();
        set({ autoRanks: false, input: { ...input, ranks: { ...input.ranks, [slot]: rank } } });
      },
      setAutoRanks: (on) => {
        const { input, maxOrder } = get();
        set({ autoRanks: on, input: on ? { ...input, ranks: autoRanks(input.level, maxOrder) } : input });
      },
      setMaxOrder: (order) => {
        const { input, autoRanks: auto } = get();
        set({ maxOrder: order, input: auto ? { ...input, ranks: autoRanks(input.level, order) } : input });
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
      reset: () =>
        set({
          input: defaultInput(),
          maxOrder: [...kits.TahmKench.defaultMaxOrder],
          autoRanks: true,
          optimizer: initialOptimizer(),
          optResult: null,
          sweepResult: null,
        }),
    }),
    {
      name: 'path-of-legends',
      version: 1,
      partialize: (s) => ({
        input: s.input,
        maxOrder: s.maxOrder,
        autoRanks: s.autoRanks,
        optimizer: s.optimizer,
        sweep: s.sweep,
        tab: s.tab,
      }),
    },
  ),
);
