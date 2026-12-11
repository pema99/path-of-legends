import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Azir, max ranks, no runes. */
function input(combo: string[], items: number[] = [], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Azir';
  i.level = 18;
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Azir': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Azir kit', () => {
  it('Soldier attack at level 18, W rank 5: 110 + 72 + 65% AP magic; a second soldier adds 25%', () => {
    const one = run(input(['W', 'AA'], [3089], { soldiersInRange: 1 }));
    const ap = one.sheet.total.ap;
    const s = row(one, 'W · Sand Soldier')!;
    expect(s.type).toBe('magic');
    expect(s.raw).toBeCloseTo(110 + 72 + 0.65 * ap, 6);
    const two = run(input(['W', 'W', 'AA'], [3089]));
    expect(row(two, 'W · Sand Soldier')!.raw).toBeCloseTo(1.25 * (110 + 72 + 0.65 * ap), 6);
    // No soldier: Azir's own physical attack.
    expect(row(run(input(['AA'])), 'Basic Attack')!.type).toBe('physical');
  });

  it('Conquering Sands 155 + 55% AP needs a soldier; Emperor’s Divide 600 + 75% AP', () => {
    expect(row(run(input(['Q'])), 'Q · Conquering Sands')).toBeUndefined();
    const ev = run(input(['W', 'Q', 'R'], [3089]));
    const ap = ev.sheet.total.ap;
    expect(row(ev, 'Q · Conquering Sands')!.raw).toBeCloseTo(155 + 0.55 * ap, 6);
    expect(row(ev, 'R · Emperor’s Divide')!.raw).toBeCloseTo(600 + 0.75 * ap, 6);
  });

  it('Soldier attacks apply on-hit effects at 67%', () => {
    const own = run(input(['AA'], [3115]));
    const soldier = run(input(['W', 'AA'], [3115]));
    const nashor = (ev: ReturnType<typeof run>) => ev.combo!.breakdown.find((b) => b.effectId === 'item:3115')!;
    expect(nashor(soldier).raw).toBeCloseTo(nashor(own).raw, 6);
    expect(nashor(soldier).total / nashor(own).total).toBeCloseTo(0.67, 6);
  });

  it('Arise! has 2 charges; Shifting Sands hitting a champion readies a third soldier', () => {
    const two = run(input(['W', 'W', 'W', 'AA'], [], { soldiersInRange: 3 }));
    const three = run(input(['W', 'W', 'E', 'W', 'AA'], [], { soldiersInRange: 3 }));
    // Both have three soldiers up (10 s each), but E's soldier saves waiting for a recharge.
    expect(row(three, 'W · Sand Soldier')!.raw).toBeCloseTo(row(two, 'W · Sand Soldier')!.raw, 6);
    expect(row(three, 'W · Sand Soldier')!.raw).toBeCloseTo(1.5 * (110 + 72 + 0.65 * three.sheet.total.ap), 6);
    expect(three.combo!.duration).toBeLessThan(two.combo!.duration - 1);
  });
});
