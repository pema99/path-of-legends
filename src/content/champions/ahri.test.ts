import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Ahri, max ranks, no items/runes/shards: 0 AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Ahri';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Ahri': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Ahri kit', () => {
  it('Orb of Deception rank 5: 135 magic out, 135 true back', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Orb of Deception')!.raw).toBeCloseTo(135, 6);
    const back = row(ev, 'Q · Orb of Deception (return)')!;
    expect(back.raw).toBeCloseTo(135, 6);
    expect(back.total).toBeCloseTo(135, 6); // true damage ignores MR
    expect(row(run(input(['Q'], { qReturn: false })), 'Q · Orb of Deception (return)')).toBeUndefined();
  });

  it('Fox-Fire rank 5: 120 + 2 × 40% = 216 on one target with three flames', () => {
    expect(row(run(input(['W'])), 'W · Fox-Fire')!.raw).toBeCloseTo(216, 6);
    expect(row(run(input(['W'], { wFlames: 1 })), 'W · Fox-Fire')!.raw).toBeCloseTo(120, 6);
  });

  it('Charm rank 5 deals 240 and Spirit Rush rank 3 dashes three times for 175 each', () => {
    expect(row(run(input(['E'])), 'E · Charm')!.raw).toBeCloseTo(240, 6);
    const r = row(run(input(['R', 'R'])), 'R · Spirit Rush')!;
    expect(r.count).toBe(3);
    expect(r.raw).toBeCloseTo(525, 6);
    expect(row(run(input(['R', 'R'], { rDashes: 2 })), 'R · Spirit Rush')!.count).toBe(2);
  });
});
