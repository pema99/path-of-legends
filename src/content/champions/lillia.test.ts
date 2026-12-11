import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

const ID = 'kit:Lillia';

/** Level 18 Lillia, max ranks, a Needlessly Large Rod, no runes. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Lillia';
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

describe('Lillia kit', () => {
  it('Blooming Blows rank 5: 75 + 35% AP magic, + the same as true damage on the outer edge', () => {
    const ev = run(input(['Q']));
    const d = 75 + 0.35 * ev.sheet.total.ap;
    expect(row(ev, 'Q · Blooming Blows')!.raw).toBeCloseTo(d, 6);
    expect(row(ev, 'Q · Blooming Blows (outer edge)')!.total).toBeCloseTo(d, 6);
    expect(row(run(input(['Q'], { qOuter: false })), 'Q · Blooming Blows (outer edge)')).toBeUndefined();
  });

  it('Dream Dust: 5% (+1.25% per 100 AP) max health over 6 ticks in 3 s, refreshed not stacked', () => {
    const ev = run(input(['E']));
    const dust = row(ev, 'Passive · Dream Dust')!;
    expect(dust.count).toBe(6);
    expect(dust.raw).toBeCloseTo((0.05 + 0.000125 * ev.sheet.total.ap) * ev.target.maxHealth, 6);
    // E then Q 0.35 s later: the dust is refreshed, ticking until 3 s after Q.
    const two = row(run(input(['E', 'Q'])), 'Passive · Dream Dust')!;
    expect(two.count).toBe(6);
  });

  it('Watch Out! Eep! rank 5: 160 + 35% AP, triple in the center', () => {
    const ev = run(input(['W']));
    const d = 160 + 0.35 * ev.sheet.total.ap;
    expect(row(ev, 'W · Watch Out! Eep!')!.raw).toBeCloseTo(d, 6);
    expect(row(run(input(['W'], { wCenter: true })), 'W · Watch Out! Eep! (center)')!.raw).toBeCloseTo(3 * d, 6);
  });

  it('Lilting Lullaby rank 3: a hit on the sleeping target adds 200 + 40% AP, once', () => {
    const ev = run(input(['E', 'Q', 'R', 'Q', 'AA', 'AA']));
    const ap = ev.sheet.total.ap;
    const r = row(ev, 'R · Lilting Lullaby')!;
    expect(r.count).toBe(1);
    expect(r.raw).toBeCloseTo(200 + 0.4 * ap, 6);
    // Without a follow-up it is still counted (when the sleep ends).
    expect(row(run(input(['E', 'R'])), 'R · Lilting Lullaby')!.count).toBe(1);
  });
});
