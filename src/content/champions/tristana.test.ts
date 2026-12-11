import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Tristana, max ranks, no items/runes/shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Tristana';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Tristana': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');
const at = (ev: ReturnType<typeof run>, action: string, n = 0) => ev.combo!.timeline.filter((x) => x.action === action)[n]?.t;

describe('Tristana kit', () => {
  it('Buster Shot rank 3: 325 magic; Rocket Jump rank 5: 210 magic (no bonus AD/AP)', () => {
    expect(row(run(input(['R'])), 'R · Buster Shot')!.raw).toBeCloseTo(325, 6);
    expect(row(run(input(['W'])), 'W · Rocket Jump')!.raw).toBeCloseTo(210, 6);
  });

  it('Explosive Charge rank 5: 160 alone, doubled at 4 stacks (3 attacks + Buster Shot)', () => {
    expect(row(run(input(['E'])), 'E · Explosive Charge')!.raw).toBeCloseTo(160, 6);
    expect(row(run(input(['E', 'AA', 'AA', 'AA', 'R'])), 'E · Explosive Charge')!.raw).toBeCloseTo(320, 6);
  });

  it('a full-stack detonation resets Rocket Jump; Rapid Fire speeds up attacks', () => {
    const ev = run(input(['W', 'E', 'AA', 'AA', 'AA', 'AA', 'W']));
    expect(at(ev, 'W', 1)!).toBeLessThan(10);
    const plain = run(input(['AA', 'AA']));
    const fast = run(input(['Q', 'AA', 'AA']));
    expect(at(fast, 'AA', 1)! - at(fast, 'AA', 0)!).toBeLessThan(at(plain, 'AA', 1)! - at(plain, 'AA', 0)!);
  });
});
