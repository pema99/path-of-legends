import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { zilean } from './zilean';

/** Level 18 Zilean, max ranks, Needlessly Large Rod (65 AP), no runes or shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Zilean';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Zilean': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Zilean kit', () => {
  it('Time Bomb rank 5 with 65 AP explodes once after its fuse', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Time Bomb')!.raw).toBeCloseTo(300 + 0.9 * 65, 6);
    expect(ev.combo!.duration).toBeGreaterThan(3);
  });

  it('Q, Rewind, Q: the second bomb detonates both at once', () => {
    const ev = run(input(['Q', 'W', 'Q']));
    expect(row(ev, 'Q · Time Bomb')!.raw).toBeCloseTo(2 * (300 + 0.9 * 65), 6);
  });

  it('Chronoshift on himself adds its revive heal as eHP', () => {
    const off = evaluate(input([]), { ehp: true });
    const on = evaluate(input([], { chronoshiftSelf: true }), { ehp: true });
    expect(on.ehp!.ehp).toBeGreaterThan(off.ehp!.ehp);
    // 1100 + 200% of 65 AP
    expect(zilean.abilities.R.describe!(3, off.sheet, off.target)[0]).toBe('Revive heal: 1,230');
  });
});
