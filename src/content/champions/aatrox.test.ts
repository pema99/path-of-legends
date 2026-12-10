import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Aatrox, max ranks, no items/runes/shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Aatrox';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Aatrox': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const raw = (ev: ReturnType<typeof run>, source: string) =>
  ev.combo!.breakdown.filter((b) => b.source.startsWith(source)).reduce((a, b) => a + b.raw, 0);

describe('Aatrox kit', () => {
  it('The Darkin Blade rank 5: 70 + 90% AD, ×1 / 1.25 / 1.5 per cast, ×1.75 on sweet spots', () => {
    const ev = run(input(['Q', 'Q']));
    const d = 70 + 0.9 * ev.sheet.total.ad;
    expect(raw(ev, 'Q · The Darkin Blade (1)')).toBeCloseTo(d, 6);
    expect(raw(ev, 'Q · The Darkin Blade (2)')).toBeCloseTo(1.25 * d, 6);
    expect(raw(ev, 'Q · The Darkin Blade (3)')).toBeCloseTo(1.5 * d, 6);
    const sweet = run(input(['Q', 'Q'], { qSweetSpot: 'all' }));
    expect(raw(sweet, 'Q · ')).toBeCloseTo(3.75 * 1.75 * d, 6);
  });

  it('Infernal Chains rank 5: 70 + 40% AD, twice when the pull lands', () => {
    const ev = run(input(['W']));
    const d = 70 + 0.4 * ev.sheet.total.ad;
    expect(raw(ev, 'W · ')).toBeCloseTo(2 * d, 6);
    expect(raw(run(input(['W'], { wPull: false })), 'W · ')).toBeCloseTo(d, 6);
  });

  it('Deathbringer Stance: 10% max health at level 18 on the first attack, then on cooldown', () => {
    const ev = run(input(['AA', 'AA']));
    const p = ev.combo!.breakdown.find((b) => b.source === 'P · Deathbringer Stance')!;
    expect(p.count).toBe(1);
    expect(p.raw).toBeCloseTo(0.1 * ev.target.maxHealth, 6);
    expect(raw(run(input(['AA'], { passiveReady: false })), 'P · ')).toBe(0);
  });

  it('World Ender rank 3 grants 40% AD', () => {
    const plain = raw(run(input(['AA'])), 'Basic Attack');
    expect(raw(run(input(['R', 'AA'])), 'Basic Attack')).toBeCloseTo(1.4 * plain, 6);
  });
});
