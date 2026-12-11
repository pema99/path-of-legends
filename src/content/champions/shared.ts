/**
 * Helpers shared by champion kit modules. See docs/KITS.md for how to write a kit.
 */
import { kitIcons } from '../../data';
import type { DamageInstance, DamageTag, DamageType, RestoreOpts, SimApi } from '../../engine/types';

/**
 * A spell icon from the game files (CommunityDragon), by file stem, for second-form spells that
 * Data Dragon has no icon for (Jayce's cannon, Nidalee's cougar...). Stems are listed as `icon`
 * on each spell in reference/kits/<Key>.json, e.g. formIcon('Jayce', 'JayceQ_Ranged').
 */
export function formIcon(champion: string, stem: string): string {
  return `https://raw.communitydragon.org/latest/game/assets/characters/${champion.toLowerCase()}/hud/icons2d/${stem.toLowerCase()}.png`;
}

/** Ability art for a champion: 'P' for the passive, else Q/W/E/R. */
export function kitIcon(key: string, slot: 'P' | 'Q' | 'W' | 'E' | 'R'): string {
  const k = kitIcons[key];
  if (!k) throw new Error(`No ability icons for ${key}: run npm run sync-data`);
  return slot === 'P' ? k.passive.icon : k.spells.find((s) => s.slot === slot)!.icon;
}

/**
 * Shorthand for an ability damage instance:
 *   sim.deal(hit(ID, 'Q', 'Q · Mystic Shot', 'physical', raw))
 * Tags default to ['ability']; add 'aoe' / 'dot' / 'onHit' as appropriate.
 */
export function hit(
  effectId: string,
  slot: string,
  source: string,
  type: DamageType,
  raw: number,
  tags: DamageTag[] = ['ability'],
): DamageInstance {
  return { source, effectId, type, raw, tags, slot };
}

/**
 * Damage over time: `ticks` instances of `perTick` raw damage, every `interval` seconds,
 * the first after `interval` (or `first`). Always tagged 'dot' (added to `tags` if missing).
 */
export function dot(
  sim: SimApi,
  inst: Omit<DamageInstance, 'tags'> & { tags?: DamageTag[] },
  ticks: number,
  interval: number,
  first = interval,
) {
  // Always tagged 'dot' (hit() gives ['ability'], so dot(sim, hit(...)) used to lose it).
  const base = inst.tags ?? ['ability'];
  const tags: DamageTag[] = base.includes('dot') ? base : [...base, 'dot'];
  for (let i = 0; i < ticks; i++) sim.schedule(first + i * interval, () => sim.deal({ ...inst, tags }), 'dot');
}

// ----------------------------------------------------------------- healing and shielding

/** Your missing health, from the "My current health" setting (your health isn't simulated). */
export const missingHealth = (sim: SimApi) => Math.max(0, 1 - sim.setting<number>('selfHealthPct') / 100) * sim.sheet.total.health;

/**
 * Heal yourself (or an ally with `ally`). Abilities that can target yourself or an ally count
 * on the ally (that's what they're for); area heals count you and one ally (call twice).
 */
export function heal(sim: SimApi, champion: string, slot: string, source: string, amount: number, opts: Omit<RestoreOpts, 'source' | 'effectId' | 'slot'> = {}) {
  sim.heal(amount, { source, effectId: `kit:${champion}`, slot, ...opts });
}

/** Shield yourself or an ally (see `heal`). `inEhp`: also counted in eHP by the kit's defense. */
export function shield(sim: SimApi, champion: string, slot: string, source: string, amount: number, opts: Omit<RestoreOpts, 'source' | 'effectId' | 'slot'> = {}) {
  sim.shield(amount, { source, effectId: `kit:${champion}`, slot, ...opts });
}
