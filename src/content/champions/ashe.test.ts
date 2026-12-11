import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { frostShotMultiplier } from './ashe';

/** Level 18 Ashe, max ranks, no runes. */
function input(combo: string[], items: number[] = [], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Ashe';
  i.level = 18;
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Ashe': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Ashe kit', () => {
  it('Volley rank 5: 200 + 100% bonus AD; Crystal Arrow rank 3: 600 + 120% AP', () => {
    const ev = run(input(['W', 'R'], [3031]));
    expect(row(ev, 'W · Volley')!.raw).toBeCloseTo(200 + bonus(ev.sheet, 'ad'), 6);
    expect(row(ev, 'R · Enchanted Crystal Arrow')!.raw).toBeCloseTo(600 + 1.2 * ev.sheet.total.ap, 6);
  });

  it('Frost Shot: crits deal no extra damage, attacks gain crit chance × (100% + bonus crit damage)', () => {
    const ev = run(input(['AA'], [3031])); // Infinity Edge: 25% crit, +30% crit damage
    const s = ev.sheet.total;
    expect(frostShotMultiplier(ev.sheet)).toBeCloseTo(1 + (s.critChance / 100) * 1.3, 9);
    expect(row(ev, 'Basic Attack')!.raw).toBeCloseTo(s.ad * (1 + (s.critChance / 100) * 1.3), 6);
  });

  it('Ranger’s Focus: first flurry 130% × 1.2 AD, then 130% AD; needs 4 Focus', () => {
    const ev = run(input(['Q', 'AA', 'AA']));
    const ad = ev.sheet.total.ad;
    const flurry = row(ev, 'Q · Ranger’s Focus flurry')!;
    expect(flurry.count).toBe(2);
    expect(flurry.raw).toBeCloseTo(ad * 1.3 * 1.2 + ad * 1.3, 6);
    // Without Focus, Q can't be cast until 4 attacks have landed.
    const empty = run(input(['Q', 'AA'], [], { focusStart: 0 }));
    expect(row(empty, 'Q · Ranger’s Focus flurry')).toBeUndefined();
    const built = run(input(['AA', 'AA', 'AA', 'AA', 'Q', 'AA'], [], { focusStart: 0 }));
    expect(row(built, 'Q · Ranger’s Focus flurry')!.count).toBe(1);
  });
});
