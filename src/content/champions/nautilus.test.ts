import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { staggeringBlow } from './nautilus';

/** Level 18 Nautilus, max ranks, no items/runes: AP is 0. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Nautilus';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Nautilus': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Nautilus kit', () => {
  it('Staggering Blow: 14 at level 1, 116 at 18, once per target every 6 s', () => {
    expect(staggeringBlow(1)).toBe(14);
    expect(staggeringBlow(18)).toBe(116);
    const p = row(run(input(['AA', 'AA', 'AA'])), 'Passive · Staggering Blow')!;
    expect(p.count).toBe(1);
    expect(p.raw).toBeCloseTo(116, 6);
  });

  it('Titan’s Wrath rank 5: attacks deal 70 (+40% AP) in two halves; shield 90 + 12% max health', () => {
    const ev = run(input(['W', 'AA']));
    const w = row(ev, 'W · Pain of Wrath')!;
    expect(w.count).toBe(2);
    expect(w.raw).toBeCloseTo(70 + 0.4 * ev.sheet.total.ap, 6);
    expect(ev.ehp!.shield).toBeCloseTo(90 + 0.12 * ev.sheet.total.health, 6);
  });

  it('Riptide rank 5: 195 (+50% AP), later waves 50%', () => {
    const ev = run(input(['E']));
    const d = 195 + 0.5 * ev.sheet.total.ap;
    expect(row(ev, 'E · Riptide')!.raw).toBeCloseTo(2 * d, 6);
    expect(row(run(input(['E'], { eWaves: 1 })), 'E · Riptide')!.raw).toBeCloseTo(d, 6);
  });

  it('Depth Charge rank 3: 400 (+80% AP)', () => {
    const ev = run(input(['R']));
    expect(row(ev, 'R · Depth Charge')!.raw).toBeCloseTo(400 + 0.8 * ev.sheet.total.ap, 6);
  });
});
