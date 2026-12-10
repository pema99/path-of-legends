import type { OptionDef, OptionValue } from '../engine/types';

/**
 * Global settings and assumptions. Effect-specific assumptions live on the
 * effect as options; these apply across effects.
 */
export const GLOBAL_SETTINGS: OptionDef[] = [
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
    help: 'Drives Last Stand and Absolute Focus.',
  },
  {
    id: 'dotTail',
    label: 'Count damage-over-time that finishes after the combo',
    type: 'boolean',
    default: true,
    affects: ['damage'],
    help: "Liandry's burns, Scorch etc. that are still ticking when the last action resolves.",
  },
];

export const settingDefault = (id: string): OptionValue => GLOBAL_SETTINGS.find((s) => s.id === id)?.default ?? 0;

