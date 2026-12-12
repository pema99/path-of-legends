/**
 * Contract every champion kit must satisfy. Runs over all kits in the registry, so each new
 * kit is checked automatically: numbers are finite, damaging abilities deal damage, tooltips
 * render, and the default combo / rotation / eHP work at several levels.
 */
import { describe, expect, it } from 'vitest';
import { champions } from '../../data';
import type { AbilitySlot } from '../../engine/types';
import { defaultInput, recommendedRunes } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { autoRanks, rankIssues } from '../../model/ranks';
import type { CalcInput } from '../../model/types';
import { kits } from './index';

const SLOTS: AbilitySlot[] = ['Q', 'W', 'E', 'R'];
const finite = (n: number) => Number.isFinite(n) && !Number.isNaN(n);

function setup(key: string, level: number, items: number[]): CalcInput {
  const kit = kits[key];
  const input = defaultInput();
  return {
    ...input,
    champion: key,
    level,
    ranks: autoRanks(level, kit.defaultMaxOrder, kit),
    items,
    runes: recommendedRunes(key) ?? input.runes,
    scenario: { ...input.scenario, combo: [...kit.defaultCombo], priority: [...kit.defaultPriority] },
  };
}

// A cheap mixed build every champion can use (boots + generic stats).
const BUILD = [3047, 3071, 3157];

describe.each(Object.keys(kits))('%s kit', (key) => {
  const kit = kits[key];

  it('has data, icons and consistent metadata', () => {
    expect(champions[key]).toBeDefined();
    expect(kit.key).toBe(key);
    expect(kit.effect.id).toBe(`kit:${key}`);
    expect(kit.passive.icon).toBeTruthy();
    for (const s of SLOTS) {
      const a = kit.abilities[s];
      expect(a.slot).toBe(s);
      expect(a.icon, `${s} icon`).toBeTruthy();
      expect(a.maxRank).toBeGreaterThan(0);
      for (let r = 1; r <= a.maxRank; r++) {
        expect(finite(a.cooldown(r)) && a.cooldown(r) >= 0, `${s}${r} cooldown`).toBe(true);
        expect(finite(a.lockout(r)) && a.lockout(r) >= 0, `${s}${r} lockout`).toBe(true);
      }
    }
    // R joins the max order only when it levels like a basic ability (Udyr).
    expect(new Set(kit.defaultMaxOrder)).toEqual(new Set(kit.ranks?.ultIsBasic ? ['Q', 'W', 'E', 'R'] : ['Q', 'W', 'E']));
    for (const l of [1, 6, 11, 18]) expect(rankIssues(l, autoRanks(l, kit.defaultMaxOrder, kit), kit)).toEqual([]);
  });

  for (const level of [1, 6, 11, 18])
    it(`evaluates at level ${level}`, () => {
      const ev = evaluate(setup(key, level, level >= 11 ? BUILD : []), { combo: true, dps: true, ehp: true });
      expect(finite(ev.combo!.total) && ev.combo!.total > 0, 'combo damage').toBe(true);
      expect(finite(ev.dps!.dps) && ev.dps!.dps > 0, 'DPS').toBe(true);
      expect(finite(ev.ehp!.ehp) && ev.ehp!.ehp > 0, 'eHP').toBe(true);
      for (const row of [...ev.combo!.breakdown, ...ev.dps!.breakdown])
        expect(finite(row.total) && row.total >= 0, `${row.source} damage`).toBe(true);
    });

  it('tooltips render without NaN', () => {
    const ev = evaluate(setup(key, 18, BUILD), {});
    const lines = [...(kit.passive.describe?.(ev.sheet, 18) ?? [])];
    for (const s of SLOTS)
      for (let r = 1; r <= kit.abilities[s].maxRank; r++) lines.push(...(kit.abilities[s].describe?.(r, ev.sheet, ev.target) ?? []));
    for (const l of lines) expect(l, l).not.toMatch(/NaN|undefined|Infinity/);
  });

  for (const slot of SLOTS)
    it(`${slot} deals damage on its own if it targets enemies`, () => {
      if (!kit.abilities[slot].targetsEnemy) return;
      const input = setup(key, 18, BUILD);
      // Recast abilities: one use is both presses.
      input.scenario.combo = kit.abilities[slot].recast ? [slot, slot] : [slot];
      // Bushwhack's trap only deals damage when it is set to hit.
      if (key === 'Nidalee') input.options = { 'kit:Nidalee': { trapHits: true } };
      // Analytical mode runs it ignoring cast conditions (stacks, forms...).
      const r = evaluate(input, { combo: true, mode: 'expr' }).combo!;
      const own = r.breakdown.filter((b) => b.slot === slot).reduce((a, b) => a + b.total, 0);
      expect(own, `${slot} damage`).toBeGreaterThan(0);
    });
});
