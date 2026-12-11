import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { trampleProc } from './alistar';

/** Level 18 Alistar, max ranks, no items/runes/shards (0 AP). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Alistar';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Alistar': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Alistar kit', () => {
  it('Pulverize 220 and Headbutt 275 magic damage at rank 5 with 0 AP', () => {
    const ev = run(input(['W', 'Q']));
    expect(ev.sheet.total.ap).toBe(0);
    expect(row(ev, 'Q · Pulverize')!.raw).toBeCloseTo(220, 6);
    expect(row(ev, 'W · Headbutt')!.raw).toBeCloseTo(275, 6);
  });

  it('Trample: 200 over 10 ticks, then a 275 (level 18) empowered attack after 5 hits', () => {
    expect(trampleProc(1)).toBe(20);
    expect(trampleProc(18)).toBe(275);
    const ev = run(input(['E', 'AA', 'AA', 'AA']));
    const e = row(ev, 'E · Trample')!;
    expect(e.count).toBe(10);
    expect(e.raw).toBeCloseTo(200, 6);
    expect(row(ev, 'E · Trample (empowered attack)')!.raw).toBeCloseTo(275, 6);
    // Fewer than 5 ticks on the target: no empowered attack.
    const few = run(input(['E', 'AA', 'AA', 'AA'], { eTicks: 4 }));
    expect(row(few, 'E · Trample (empowered attack)')).toBeUndefined();
    expect(row(few, 'E · Trample')!.raw).toBeCloseTo(80, 6);
  });

  it('Unbreakable Will reduces physical and magic damage by 75% at rank 3 in eHP', () => {
    const off = run(input([], { rActive: false })).ehp!;
    const on = run(input([], { rActive: true })).ehp!;
    expect(on.ehp).toBeCloseTo(off.ehp / (1 - 0.75), 3);
  });
});
