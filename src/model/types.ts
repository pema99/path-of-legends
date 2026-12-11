import type { EhpSettings } from '../engine/ehp';
import type { AbilitySlot, ActionId, OptionValue } from '../engine/types';

export interface RunePage {
  primaryTree: number;
  keystone: number;
  /** One rune per non-keystone row of the primary tree (3). */
  primary: number[];
  secondaryTree: number;
  /** Two runes from different rows of the secondary tree. */
  secondary: number[];
  /** Three stat shard ids, one per row. */
  shards: string[];
}

export interface EnemyConfig {
  champion: string;
  level: number;
  bonusArmor: number;
  bonusMr: number;
  bonusHealth: number;
  /** Starting health in percent. */
  startHealthPct: number;
}

export interface Scenario {
  combo: ActionId[];
  /** DPS rotation: cast the first ready action, in this order. */
  priority: ActionId[];
  ehp: EhpSettings;
  /** Allies' items acting on you or your target (ids from ALLY_ITEMS). */
  allyItems?: number[];
  /** Allied champions' buffs on you (ids from ALLY_BUFFS, 'Champion:Slot'). */
  allyBuffs?: string[];
}

/** Everything needed to evaluate one build. Serializable (sent to workers). */
export interface CalcInput {
  champion: string;
  level: number;
  ranks: Record<AbilitySlot, number>;
  items: number[];
  runes: RunePage;
  enemy: EnemyConfig;
  scenario: Scenario;
  /** effectId → optionId → value (missing = option default). */
  options: Record<string, Record<string, OptionValue>>;
  /** Global settings / assumptions. */
  settings: Record<string, OptionValue>;
}
