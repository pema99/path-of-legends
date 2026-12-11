import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Cassiopeia, max ranks, no items/runes/shards: 0 AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Cassiopeia';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Cassiopeia': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Cassiopeia kit', () => {
  it('Noxious Blast rank 5: 205 magic over 7 ticks; Petrifying Gaze rank 3: 325', () => {
    const q = row(run(input(['Q'])), 'Q · Noxious Blast')!;
    expect(q.count).toBe(7);
    expect(q.raw).toBeCloseTo(205, 6);
    expect(row(run(input(['R'])), 'R · Petrifying Gaze')!.raw).toBeCloseTo(325, 6);
  });

  it('Twin Fang at level 18: 120, plus 120 against poisoned targets', () => {
    expect(row(run(input(['E'])), 'E · Twin Fang')!.raw).toBeCloseTo(120, 6);
    // The first Twin Fang lands before the blast (0.65 s); the second hits the poisoned target.
    const e = row(run(input(['Q', 'E', 'E'])), 'E · Twin Fang')!;
    expect(e.count).toBe(2);
    expect(e.raw).toBeCloseTo(120 + 240, 6);
  });

  it('Miasma rank 5: 40 per second, 19 ticks over the full 5 s cloud', () => {
    const full = row(run(input(['W'], { wSeconds: 5 })), 'W · Miasma')!;
    expect(full.count).toBe(19);
    expect(full.raw).toBeCloseTo(190, 6);
    expect(row(run(input(['W'])), 'W · Miasma')!.count).toBe(7); // default 2 s
  });
});
