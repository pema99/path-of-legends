import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

const ID = 'kit:Leblanc';

/** Level 18 LeBlanc, max ranks, a Needlessly Large Rod, no runes. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Leblanc';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { [ID]: opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Leblanc kit', () => {
  it('Sigil of Malice rank 5: 165 + 35% AP, detonated by the next ability for the same again', () => {
    const alone = run(input(['Q']));
    const ap = alone.sheet.total.ap;
    expect(row(alone, 'Q · Sigil of Malice')!.raw).toBeCloseTo(165 + 0.35 * ap, 6);
    expect(row(alone, 'Q · Sigil of Malice (mark)')).toBeUndefined();
    const ev = run(input(['Q', 'W']));
    expect(row(ev, 'Q · Sigil of Malice (mark)')!.raw).toBeCloseTo(165 + 0.35 * ap, 6);
    expect(row(ev, 'W · Distortion')!.raw).toBeCloseTo(235 + 0.9 * ap, 6);
    // Basic attacks don't detonate it.
    expect(row(run(input(['Q', 'AA'])), 'Q · Sigil of Malice (mark)')).toBeUndefined();
  });

  it('Mimic copies the last basic ability: Q → R(Q) → W pops both marks', () => {
    const ev = run(input(['Q', 'R', 'W']));
    const ap = ev.sheet.total.ap;
    expect(row(ev, 'R · Mimic: Sigil of Malice')!.raw).toBeCloseTo(230 + 0.4 * ap, 6);
    expect(row(ev, 'Q · Sigil of Malice (mark)')!.count).toBe(1);
    expect(row(ev, 'R · Mimic: Sigil of Malice (mark)')!.raw).toBeCloseTo(460 + 0.8 * ap, 6);
    const w = run(input(['W', 'R']));
    expect(row(w, 'R · Mimic: Distortion')!.raw).toBeCloseTo(480 + 0.9 * ap, 6);
  });

  it('Ethereal Chains rank 5: 130 + 40% AP, then 240 + 85% AP if the tether holds', () => {
    const ev = run(input(['E']));
    const ap = ev.sheet.total.ap;
    expect(row(ev, 'E · Ethereal Chains')!.raw).toBeCloseTo(130 + 0.4 * ap, 6);
    expect(row(ev, 'E · Ethereal Chains (root)')!.raw).toBeCloseTo(240 + 0.85 * ap, 6);
    expect(row(run(input(['E'], { eTether: false })), 'E · Ethereal Chains (root)')).toBeUndefined();
  });
});
