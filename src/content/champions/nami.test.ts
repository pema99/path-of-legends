import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Nami, max ranks, no items/runes: AP is 0. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Nami';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Nami': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Nami kit', () => {
  it('Aqua Prison rank 5: 310 (+50% AP); Tidal Wave rank 3: 350 (+60% AP)', () => {
    const ev = run(input(['Q', 'R']));
    const ap = ev.sheet.total.ap;
    expect(row(ev, 'Q · Aqua Prison')!.raw).toBeCloseTo(310 + 0.5 * ap, 6);
    expect(row(ev, 'R · Tidal Wave')!.raw).toBeCloseTo(350 + 0.6 * ap, 6);
  });

  it('Ebb and Flow rank 5: 200 (+50% AP) on a direct hit', () => {
    const ev = run(input(['W']));
    expect(row(ev, 'W · Ebb and Flow')!.raw).toBeCloseTo(200 + 0.5 * ev.sheet.total.ap, 6);
  });

  it('Self-cast Blessing empowers the next 3 attacks or abilities for 80 (+20% AP) each', () => {
    const ev = run(input(['E', 'Q', 'AA', 'W', 'AA']));
    const e = row(ev, 'E · Tidecaller’s Blessing')!;
    expect(e.count).toBe(3);
    expect(e.raw).toBeCloseTo(3 * (80 + 0.2 * ev.sheet.total.ap), 6);
    expect(row(run(input(['E', 'Q', 'AA'], { eSelf: false })), 'E · Tidecaller’s Blessing')).toBeUndefined();
  });
});
