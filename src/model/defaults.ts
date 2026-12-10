import { kits } from '../content/champions';
import { autoRanks } from './ranks';
import type { CalcInput } from './types';

export const DEFAULT_CHAMPION = 'TahmKench';

export function defaultInput(): CalcInput {
  const kit = kits[DEFAULT_CHAMPION];
  const level = 11;
  return {
    champion: DEFAULT_CHAMPION,
    level,
    ranks: autoRanks(level, kit.defaultMaxOrder),
    items: [3047, 3084, 3068],
    runes: {
      primaryTree: 8400,
      keystone: 8437,
      primary: [8446, 8429, 8451],
      secondaryTree: 8300,
      secondary: [8345, 8347],
      shards: ['adaptive', 'healthScaling', 'healthScaling'],
    },
    enemy: { champion: 'Darius', level, bonusArmor: 0, bonusMr: 0, bonusHealth: 0, startHealthPct: 100 },
    scenario: {
      combo: [...kit.defaultCombo],
      priority: [...kit.defaultPriority],
      duration: 10,
      ehp: {
        physicalPct: 50,
        magicPct: 50,
        truePct: 0,
        enemyLethality: 0,
        enemyArmorPenPct: 0,
        enemyMagicPenFlat: 0,
        enemyMagicPenPct: 0,
      },
    },
    options: {},
    settings: {},
  };
}
