import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { leveragePct } from './renata';

/** Renata at the given level, max ranks, no items/runes/shards (no AP). */
function input(combo: string[], level = 18, opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Renata';
  i.level = level;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Renata': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Renata kit', () => {
  it('rank 5 numbers: Handshake 260, Loyalty Program 185 magic (no AP)', () => {
    expect(row(run(input(['Q'])), 'Q · Handshake')!.raw).toBeCloseTo(260, 6);
    expect(row(run(input(['E'])), 'E · Loyalty Program')!.raw).toBeCloseTo(185, 6);
  });

  it('Leverage: 1% max health at level 1, 2% from level 9', () => {
    expect(leveragePct(1)).toBeCloseTo(0.01, 9);
    expect(leveragePct(5)).toBeCloseTo(0.0148, 9);
    expect(leveragePct(9)).toBeCloseTo(0.02, 9);
    expect(leveragePct(18)).toBeCloseTo(0.02, 9);
  });

  it('Leverage procs only on an unmarked target', () => {
    const ev = run(input(['AA', 'AA', 'AA']));
    const p = row(ev, 'Passive · Leverage')!;
    expect(p.count).toBe(1);
    expect(p.raw).toBeCloseTo(0.02 * ev.target.maxHealth, 6);
  });

  it('Loyalty Program shield (110 at rank 5) adds eHP', () => {
    const on = run(input([])).ehp!;
    const off = run(input([], 18, { eShield: false })).ehp!;
    expect(on.shield - off.shield).toBeCloseTo(110, 6);
  });
});
