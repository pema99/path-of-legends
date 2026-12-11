import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Kalista, max ranks, no items/runes/shards (0 AP, base AD only). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Kalista';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Kalista': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Kalista kit', () => {
  it('Pierce rank 5: 270 + 105% AD physical', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Pierce')!.raw).toBeCloseTo(270 + 1.05 * ev.sheet.total.ad, 6);
  });

  it('Rend rank 5 with 4 spears (3 attacks + Pierce): 45 + 70% AD, +35 + 50% AD per extra spear', () => {
    const ev = run(input(['AA', 'Q', 'AA', 'AA', 'E']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'E · Rend')!.raw).toBeCloseTo(45 + 0.7 * ad + 3 * (35 + 0.5 * ad), 6);
    // Spears are consumed: a second Rend needs new spears.
    const twice = run(input(['AA', 'E', 'E']));
    expect(row(twice, 'E · Rend')!.count).toBe(1);
  });

  it('Rend can’t be cast without spears', () => {
    expect(row(run(input(['E'])), 'E · Rend')).toBeUndefined();
  });

  it('Soul-Mark (option): 18% max health magic once per 10 s', () => {
    expect(row(run(input(['AA', 'AA'])), 'W · Soul-Mark')).toBeUndefined();
    const ev = run(input(['AA', 'AA', 'AA'], { oathsworn: true }));
    const r = row(ev, 'W · Soul-Mark')!;
    expect(r.count).toBe(1);
    expect(r.raw).toBeCloseTo(0.18 * ev.target.maxHealth, 6);
  });
});
