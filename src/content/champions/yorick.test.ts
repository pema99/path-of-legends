import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Yorick, max ranks, no items/runes: no bonus AD, no AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Yorick';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Yorick': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Yorick kit', () => {
  it('Last Rites rank 5 adds 110 (+50% AD) to the next attack', () => {
    const ev = run(input(['Q', 'AA'], { graves: 0 }));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'Q · Last Rites')!.raw).toBeCloseTo(1.5 * ad + 110, 6);
    expect(row(ev, 'Passive · Mist Walkers')).toBeUndefined();
  });

  it('Last Rites with 2 graves makes a third: Awakening raises 3 Mist Walkers (100 AD at 18)', () => {
    const ev = run(input(['Q', 'AA'], { graves: 2, walkerUptime: 5 }));
    const w = row(ev, 'Passive · Mist Walkers')!;
    expect(w.raw / w.count).toBeCloseTo(100, 6);
    expect(w.count % 3).toBe(0);
  });

  it('Mourning Mist rank 5: 8% max health magic, then −25% armor', () => {
    const ev = run(input(['E']));
    expect(row(ev, 'E · Mourning Mist')!.raw).toBeCloseTo(0.08 * ev.target.maxHealth, 6);
    const after = row(run(input(['E', 'AA', 'AA', 'AA'])), 'Basic Attack')!.total; // the first attack lands before the mist
    const plain = row(run(input(['AA', 'AA', 'AA'])), 'Basic Attack')!.total;
    expect(after).toBeGreaterThan(plain * 1.03);
  });

  it('Maiden rank 3: 100 magic per attack, and the next attack consumes 3% max health', () => {
    const ev = run(input(['R', 'AA', 'AA', 'AA'], { maidenUptime: 2 }));
    const m = row(ev, 'R · Maiden of the Mist')!;
    expect(m.raw / m.count).toBeCloseTo(100, 6);
    const t = row(ev, 'R · Touch of the Maiden')!;
    expect(t.raw / t.count).toBeCloseTo(0.03 * ev.target.maxHealth, 6);
  });
});
