import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { thrallDamage } from './lissandra';

/** Level 18 Lissandra, max ranks, Needlessly Large Rod (65 AP), no runes or shards. */
function input(combo: string[]): CalcInput {
  const i = defaultInput();
  i.champion = 'Lissandra';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Lissandra kit', () => {
  it('max-rank damage with 65 AP', () => {
    const ev = run(input(['Q', 'W', 'E', 'R']));
    expect(ev.sheet.total.ap).toBe(65);
    expect(row(ev, 'Q · Ice Shard')!.raw).toBeCloseTo(220 + 0.75 * 65, 6);
    expect(row(ev, 'W · Ring of Frost')!.raw).toBeCloseTo(210 + 0.7 * 65, 6);
    expect(row(ev, 'E · Glacial Path')!.raw).toBeCloseTo(210 + 0.6 * 65, 6);
    expect(row(ev, 'R · Frozen Tomb')!.raw).toBeCloseTo(350 + 0.75 * 65, 6);
  });

  it('Glacial Path recast blinks without hitting again', () => {
    const r = row(run(input(['E', 'E'])), 'E · Glacial Path')!;
    expect(r.count).toBe(1);
  });

  it('Frozen Thrall: 120 at level 1, 340 at 12, 520 at 18 (+50% AP)', () => {
    const sheet = run(input(['Q'])).sheet;
    expect(thrallDamage({ ...sheet, level: 1 })).toBeCloseTo(120 + 32.5, 6);
    expect(thrallDamage({ ...sheet, level: 12 })).toBeCloseTo(340 + 32.5, 6);
    expect(thrallDamage(sheet)).toBeCloseTo(520 + 32.5, 6);
  });
});
