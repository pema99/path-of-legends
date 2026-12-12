import type { OptionDef, OptionValue } from '../engine/types';

/**
 * Global settings and assumptions. Effect-specific assumptions live on the
 * effect as options; these apply across effects.
 */
export const GLOBAL_SETTINGS: OptionDef[] = [
  {
    id: 'fightLength',
    label: 'Fight length (s)',
    type: 'number',
    default: 10,
    min: 1,
    max: 60,
    step: 1,
    help: 'eHP+ (with sustain) counts your own healing and shielding over this long.',
  },
  {
    id: 'nearbyEnemies',
    label: 'Nearby enemies hit by area damage',
    type: 'number',
    default: 0,
    min: 0,
    max: 4,
    step: 1,
    affects: ['damage'],
  },
  {
    id: 'gameMinute',
    label: 'Game time (minutes)',
    type: 'number',
    default: 25,
    min: 0,
    max: 60,
    step: 1,
    help: 'Drives time-based runes: Gathering Storm, Conditioning, Biscuit Delivery.',
  },
  {
    id: 'selfHealthPct',
    label: 'My current health (%)',
    type: 'number',
    default: 100,
    min: 1,
    max: 100,
    step: 1,
    help: 'Drives Last Stand, Absolute Focus, Revitalize, Overlord’s Bloodmail and missing-health passives (Dr. Mundo, Olaf, Tryndamere, Poppy).',
  },
  {
    id: 'dotTail',
    label: 'Count damage-over-time that finishes after the combo',
    type: 'boolean',
    default: true,
    affects: ['damage'],
    help: "Liandry's burns, Scorch etc. that are still ticking when the last action resolves.",
  },
  {
    id: 'dpsWindow',
    label: 'DPS simulation length (s)',
    type: 'number',
    default: 240,
    min: 60,
    max: 600,
    step: 30,
    affects: ['damage'],
  },
  {
    id: 'dpsTargetHealth',
    label: 'Enemy health in DPS',
    type: 'select',
    default: 'respawn',
    choices: [
      { value: 'respawn', label: 'Respawn at full when killed' },
      { value: 'frozen', label: 'Frozen at starting HP %' },
    ],
    affects: ['damage'],
    help: 'Drives health-dependent effects (Coup de Grace, Kraken, BotRK…) in long-run DPS. Combos always deplete health.',
  },
  {
    id: 'itemActives',
    label: 'Item actives in the DPS rotation',
    type: 'select',
    default: 'auto',
    choices: [
      { value: 'auto', label: 'Use on cooldown' },
      { value: 'off', label: 'Ignore' },
    ],
    affects: ['damage'],
    help: 'In combos, item actives are explicit actions you add yourself.',
  },
  {
    id: 'movement',
    label: 'During fights',
    type: 'select',
    default: 'still',
    choices: [
      { value: 'still', label: 'Standing still' },
      { value: 'moving', label: 'Moving' },
    ],
    affects: ['damage'],
    help: 'Movement charges Energized items (Statikk Shiv, Rapid Firecannon…). Combos always start charged.',
  },
];

export const settingDefault = (id: string): OptionValue => GLOBAL_SETTINGS.find((s) => s.id === id)?.default ?? 0;

