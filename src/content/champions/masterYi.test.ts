import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Master Yi, max ranks, no items/runes/shards: 0 bonus AD, no crit. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'MasterYi';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:MasterYi': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Master Yi kit', () => {
  it('Alpha Strike rank 5 on one target: (100 + 60% AD) × (1 + 3 × 25%)', () => {
    const ev = run(input(['Q']));
    const q = row(ev, 'Q · Alpha Strike')!;
    expect(q.count).toBe(4);
    expect(q.raw).toBeCloseTo((100 + 0.6 * ev.sheet.total.ad) * 1.75, 6);
  });

  it('Double Strike: the 4th attack strikes again for 50% AD', () => {
    expect(row(run(input(['AA', 'AA', 'AA'])), 'P · Double Strike')).toBeUndefined();
    const ev = run(input(['AA', 'AA', 'AA', 'AA']));
    const p = row(ev, 'P · Double Strike')!;
    expect(p.count).toBe(1);
    expect(p.raw).toBeCloseTo(0.5 * ev.sheet.total.ad, 6);
  });

  it('Wuju Style rank 5: 40 true on-hit, also on the Double Strike hit and on Alpha Strike at 75% / 18.75%', () => {
    const e = row(run(input(['E', 'AA'])), 'E · Wuju Style')!;
    expect(e.total).toBeCloseTo(40, 6);
    expect(row(run(input(['E', 'AA', 'AA', 'AA', 'AA'])), 'E · Wuju Style')!.count).toBe(5);
    expect(row(run(input(['E', 'Q'])), 'E · Wuju Style')!.total).toBeCloseTo(40 * 0.75 + 3 * 40 * 0.1875, 6);
  });

  it('attacks take 1 s off Alpha Strike; Highlander adds 65% attack speed', () => {
    const ev = run(input(['Q', 'AA', 'AA', 'AA', 'Q']));
    const qs = ev.combo!.timeline.filter((x) => x.action === 'Q').map((x) => x.t);
    expect(qs[1] - qs[0]).toBeCloseTo(18 - 3, 6);
    const plain = run(input(['AA', 'AA']));
    const ult = run(input(['R', 'AA', 'AA']));
    const gap = (e: typeof plain) => {
      const t = e.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
      return t[1] - t[0];
    };
    const as = (bonusAs: number) => plain.sheet.baseAttackSpeed + plain.sheet.attackSpeedRatio * (bonusAs / 100);
    expect(gap(plain)).toBeCloseTo(1 / as(plain.sheet.total.attackSpeed), 6);
    expect(gap(ult)).toBeCloseTo(1 / as(plain.sheet.total.attackSpeed + 65), 6);
  });
});
