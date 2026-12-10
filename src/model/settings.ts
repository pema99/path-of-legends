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

/** Fixed simplifications that are not (yet) settings, shown in the Assumptions tab. */
export const GLOBAL_SIMPLIFICATIONS = [
  'Single target: AoE effects only hit the selected enemy.',
  'The target is always in range of auras and immolates, and never moves or dodges.',
  'Mana is not a constraint.',
  'Critical strikes use expected value (no RNG).',
  'Abilities can be cast during the attack timer after windup (perfect animation cancelling).',
  'Sustained mode drops damage scheduled after the fight window.',
  'Enemy items are represented only as bonus armor/MR/health; enemy passives are not modeled.',
  'Level sweep keeps the item count fixed for every level rather than following a gold curve.',
];
