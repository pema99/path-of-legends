import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { warpathRatio } from './hecarim';

/** Level 18 Hecarim, max ranks, no items/runes/shards: no bonus AD or move speed. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Hecarim';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Hecarim': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Hecarim kit', () => {
  it('Warpath: 12% → 24% of bonus move speed by level', () => {
    expect(warpathRatio(1)).toBeCloseTo(0.12, 9);
    expect(warpathRatio(3)).toBeCloseTo(0.14, 9);
    expect(warpathRatio(18)).toBeCloseTo(0.24, 9);
  });

  it('Rampage rank 5: 180 physical, +3% per stack, cooldown 4 s −0.75 s per stack', () => {
    const ev = run(input(['Q', 'Q', 'Q', 'Q']));
    const q = row(ev, 'Q · Rampage')!;
    expect(q.count).toBe(4);
    expect(q.raw).toBeCloseTo(180 * (1 + 1.03 + 1.06 + 1.09), 6);
    const times = ev.combo!.timeline.filter((x) => x.action === 'Q').map((x) => x.t);
    expect(times[1] - times[0]).toBeCloseTo(4, 6);
    expect(times[2] - times[1]).toBeCloseTo(3.25, 6);
    expect(times[3] - times[2]).toBeCloseTo(2.5, 6);
  });

  it('Spirit of Dread rank 5: 240 magic over 4 s', () => {
    expect(row(run(input(['W'])), 'W · Spirit of Dread')!.raw).toBeCloseTo(240, 6);
  });

  it('Spirit of Dread heals 25% of damage dealt, uncapped against champions', () => {
    const i = input(['W', 'E', 'AA', 'Q', 'AA', 'Q', 'AA']);
    i.items = [3031, 3036, 3072, 3153];
    const ev = run(i);
    const dealt = ev.combo!.breakdown.filter((b) => b.type !== 'heal' && b.type !== 'shield').reduce((s, b) => s + b.total, 0);
    const healed = ev.combo!.breakdown.find((b) => b.type === 'heal' && b.source === 'W · Spirit of Dread')!.total;
    expect(healed).toBeGreaterThan(240);
    expect(healed).toBeLessThanOrEqual(0.25 * dealt + 1e-6);
  });

  it('Devastating Charge at full distance: ×2 bonus damage, Warpath AD from 65% move speed (soft-capped)', () => {
    const ev = run(input(['E', 'AA']));
    const ad = ev.sheet.total.ad;
    const ms = 345 * 1.65;
    const capped = 415 + 0.8 * 75 + 0.5 * (ms - 490);
    const w = 0.24 * (capped - 345);
    expect(row(ev, 'E · Devastating Charge')!.raw).toBeCloseTo(ad + w + 2 * (90 + 0.5 * w), 6);
    const min = run(input(['E', 'AA'], { eCharge: 'min' }));
    const w2 = 0.24 * (415 + 0.8 * (345 * 1.25 - 415) - 345);
    expect(row(min, 'E · Devastating Charge')!.raw).toBeCloseTo(ad + w2 + 90 + 0.5 * w2, 6);
  });

  it('Onslaught of Shadows rank 3: 350 magic', () => {
    expect(row(run(input(['R'])), 'R · Onslaught of Shadows')!.raw).toBeCloseTo(350, 6);
  });
});
