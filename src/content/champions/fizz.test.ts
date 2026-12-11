import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Fizz, max ranks, no items/runes/shards: 0 AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Fizz';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Fizz': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Fizz kit', () => {
  it('Urchin Strike rank 5: 70 magic + 100% AD physical (applies on-hit: bleed)', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Urchin Strike')!.raw).toBeCloseTo(70, 6);
    expect(row(ev, 'Q · Urchin Strike (physical)')!.raw).toBeCloseTo(ev.sheet.total.ad, 6);
    expect(row(ev, 'W · Seastone Trident (bleed)')!.raw).toBeCloseTo(90, 6);
  });

  it('Seastone Trident rank 5: bleed 90 over 3 s (6 ticks), active +150, then +40 on-hit', () => {
    const bleed = row(run(input(['AA'])), 'W · Seastone Trident (bleed)')!;
    expect(bleed.count).toBe(6);
    expect(bleed.raw).toBeCloseTo(90, 6);
    const ev = run(input(['W', 'AA', 'AA']));
    expect(row(ev, 'W · Seastone Trident')!.raw).toBeCloseTo(150, 6);
    expect(row(ev, 'W · Seastone Trident (on-hit)')!.raw).toBeCloseTo(40, 6);
    // Two attacks 1 s or less apart refresh the bleed instead of stacking it.
    expect(row(ev, 'W · Seastone Trident (bleed)')!.count).toBeLessThan(12);
  });

  it('Playful rank 5: 280 magic', () => {
    expect(row(run(input(['E'])), 'E · Playful')!.raw).toBeCloseTo(280, 6);
  });

  it('Chum the Waters rank 3: 420 base, ×1.25 Chomper, ×1.5 Gigalodon', () => {
    expect(row(run(input(['R'], { shark: 'guppy' })), 'R · Chum the Waters')!.raw).toBeCloseTo(420, 6);
    expect(row(run(input(['R'])), 'R · Chum the Waters')!.raw).toBeCloseTo(525, 6);
    expect(row(run(input(['R'], { shark: 'gigalodon' })), 'R · Chum the Waters')!.raw).toBeCloseTo(630, 6);
  });
});
