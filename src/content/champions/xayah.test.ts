import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { featherFactor } from './xayah';

/** Level 18 Xayah, max ranks, no items/runes/shards (0 AP, 0 bonus AD/health). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Xayah';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Xayah': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Xayah kit', () => {
  it('Double Daggers rank 5: 2 × 105 physical, planting 2 Feathers for Bladecaller', () => {
    const ev = run(input(['Q', 'E']));
    const q = row(ev, 'Q · Double Daggers')!;
    expect(q.count).toBe(2);
    expect(q.raw).toBeCloseTo(210, 6);
    expect(row(ev, 'E · Bladecaller')!.raw).toBeCloseTo(110 * 1.95, 6);
    // Half of 2 feathers pass through the target.
    expect(row(run(input(['Q', 'E'], { featherHitPct: 50 })), 'E · Bladecaller')!.raw).toBeCloseTo(110, 6);
  });

  it('Feather falloff: −5% per previous feather, at least 10%', () => {
    expect(featherFactor(3)).toBeCloseTo(2.85, 9);
    expect(featherFactor(19)).toBeCloseTo(19 - 0.05 * 9 * 19, 9);
    expect(featherFactor(21) - featherFactor(20)).toBeCloseTo(0.1, 9);
  });

  it('Deadly Plumage: empowered attacks plant Feathers and deal +25% of the attack', () => {
    const ev = run(input(['W', 'AA', 'AA', 'AA', 'E']));
    const w = row(ev, 'W · Deadly Plumage')!;
    expect(w.count).toBe(3);
    expect(w.raw).toBeCloseTo(3 * 0.25 * ev.sheet.total.ad, 6);
    expect(row(ev, 'E · Bladecaller')!.raw).toBeCloseTo(110 * 2.85, 6);
  });

  it('Featherstorm rank 3: 400 physical and 5 Feathers; Bladecaller needs a Feather', () => {
    const ev = run(input(['R', 'E']));
    expect(row(ev, 'R · Featherstorm')!.raw).toBeCloseTo(400, 6);
    expect(row(ev, 'E · Bladecaller')!.raw).toBeCloseTo(110 * featherFactor(5), 6);
    expect(row(run(input(['E'])), 'E · Bladecaller')).toBeUndefined();
  });
});
