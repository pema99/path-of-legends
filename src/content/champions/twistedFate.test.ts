import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Twisted Fate, max ranks, no items/runes/shards: no AP, no bonus AD, no crit. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'TwistedFate';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:TwistedFate': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Twisted Fate kit', () => {
  it('Wild Cards rank 5: 240 magic (no AP or bonus AD)', () => {
    expect(row(run(input(['Q'])), 'Q · Wild Cards')!.raw).toBeCloseTo(240, 6);
  });

  it('Pick a Card rank 5 replaces the attack: Blue 120 + 100% AD, Gold 45 + 100% AD, magic', () => {
    const blue = run(input(['W', 'AA'], { card: 'blue' }));
    const ad = blue.sheet.total.ad;
    const b = row(blue, 'W · Blue Card')!;
    expect(b.raw).toBeCloseTo(120 + ad, 6);
    expect(b.type).toBe('magic');
    expect(row(blue, 'Basic Attack')).toBeUndefined();
    expect(row(run(input(['W'], { card: 'gold' })), 'W · Gold Card')!.raw).toBeCloseTo(45 + ad, 6);
  });

  it('Stacked Deck rank 5: +55% attack speed, 165 magic on every 4th attack', () => {
    const ev = run(input(['AA', 'AA', 'AA', 'AA', 'AA', 'AA', 'AA', 'AA']));
    const e = row(ev, 'E · Stacked Deck')!;
    expect(e.count).toBe(2);
    expect(e.raw).toBeCloseTo(2 * 165, 6);
    expect(row(run(input(['AA'], { deckStacks: 3 })), 'E · Stacked Deck')!.count).toBe(1);
    const noE = input([]);
    noE.ranks = { Q: 5, W: 5, E: 0, R: 3 };
    expect(run(input([])).sheet.total.attackSpeed - run(noE).sheet.total.attackSpeed).toBeCloseTo(55, 6);
  });
});
