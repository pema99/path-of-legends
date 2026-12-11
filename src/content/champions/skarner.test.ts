import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { quakePct } from './skarner';

/** Level 18 Skarner, max ranks, no runes or shards: no bonus AD or health without items. */
function input(combo: string[], items: number[] = [], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Skarner';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Skarner': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Skarner kit', () => {
  it('Shattered Earth rank 5: three attacks of 50 (+90% bonus AD) (+3% bonus health), the third +11% max health', () => {
    const ev = run(input(['Q', 'AA', 'AA', 'AA', 'AA'], [1036, 1028]));
    const q = row(ev, 'Q · Shattered Earth')!;
    expect(q.count).toBe(3);
    expect(q.raw).toBeCloseTo(3 * (50 + 0.9 * 10 + 0.03 * 150) + 0.11 * ev.target.maxHealth, 6);
  });

  it('Upheaval throws the boulder only with the option on', () => {
    const on = run(input(['Q', 'Q'], [], { qThrow: true }));
    expect(row(on, 'Q · Upheaval')!.raw).toBeCloseTo(50 + 0.11 * on.target.maxHealth, 6);
    expect(row(run(input(['Q', 'Q'])), 'Q · Upheaval')).toBeUndefined();
    // Impale throws a held boulder first.
    expect(row(run(input(['Q', 'R'])), 'Q · Upheaval')).toBeDefined();
  });

  it('Quaking: at 3 stacks, 9% max health (level 18) over 4 s in 0.5 s ticks', () => {
    expect(quakePct(18)).toBeCloseTo(0.09, 9);
    expect(quakePct(1)).toBeCloseTo(0.05, 9);
    const ev = run(input(['AA', 'AA', 'AA']));
    const p = row(ev, 'P · Quaking')!;
    expect(p.raw / p.count).toBeCloseTo((0.09 / 8) * ev.target.maxHealth, 6);
    expect(row(run(input(['AA', 'AA'])), 'P · Quaking')).toBeUndefined();
  });

  it("Ixtal's Impact wall pin: 150 + 6% of Skarner's max health; W shield 8% max health in eHP", () => {
    const ev = run(input(['E']));
    expect(row(ev, 'E · Ixtal’s Impact')!.raw).toBeCloseTo(150 + 0.06 * ev.sheet.total.health, 6);
    expect(row(run(input(['E'], [], { ePin: false })), 'E · Ixtal’s Impact')).toBeUndefined();
    expect(ev.ehp!.shield).toBeCloseTo(0.08 * ev.sheet.total.health, 6);
  });
});
