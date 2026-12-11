import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Vayne, max ranks, no items/runes (no crit). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Vayne';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.options = { 'kit:Vayne': opts as never };
  i.scenario.combo = combo as never;
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Vayne kit', () => {
  it('Tumble rank 5: next attack deals +125% AD', () => {
    const ev = run(input(['Q', 'AA']));
    expect(row(ev, 'Q · Tumble')!.raw).toBeCloseTo(2.25 * ev.sheet.total.ad, 6);
    expect(row(ev, 'Basic Attack')).toBeUndefined();
  });

  it('Silver Bolts rank 5: every third hit deals 10% max health true damage (Condemn counts)', () => {
    const ev = run(input(['AA', 'AA', 'AA', 'AA', 'AA', 'E']));
    const w = row(ev, 'W · Silver Bolts')!;
    expect(w.count).toBe(2);
    expect(w.raw).toBeCloseTo(2 * 0.1 * ev.target.maxHealth, 6);
  });

  it('Condemn rank 5: 190 (+50% bonus AD), ×1.5 into terrain', () => {
    const ev = run(input(['E']));
    const b = bonus(ev.sheet, 'ad');
    expect(row(ev, 'E · Condemn')!.raw).toBeCloseTo(190 + 0.5 * b, 6);
    expect(row(run(input(['E'], { eWall: true })), 'E · Condemn')!.raw).toBeCloseTo(1.5 * (190 + 0.5 * b), 6);
  });

  it('Final Hour rank 3: +65 AD and Tumble cooldown halved', () => {
    const ev = run(input(['R', 'Q', 'AA', 'Q', 'AA']));
    const qs = ev.combo!.timeline.filter((x) => x.action === 'Q').map((x) => x.t);
    expect(qs[1] - qs[0]).toBeCloseTo(1, 6);
    const plain = run(input(['Q', 'AA']));
    // Both empowered attacks during Final Hour: 225% of (AD + 65).
    expect(row(ev, 'Q · Tumble')!.raw).toBeCloseTo(2 * 2.25 * (plain.sheet.total.ad + 65), 6);
  });
});
