import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Brand, max ranks, Needlessly Large Rod (65 AP), no runes or shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Brand';
  i.level = 18;
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Brand': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield')!;

describe('Brand kit', () => {
  it('Sear rank 5 is 190 + 65% AP; Pillar of Flame on an ablaze target deals 25% more', () => {
    const ev = run(input(['Q', 'W']));
    expect(ev.sheet.total.ap).toBe(65);
    expect(row(ev, 'Q · Sear').raw).toBeCloseTo(190 + 0.65 * 65, 6);
    expect(row(ev, 'W · Pillar of Flame').raw).toBeCloseTo((255 + 0.7 * 65) * 1.25, 6);
  });

  it('one Blaze stack burns 2% max health over 4 s', () => {
    const ev = run(input(['E']));
    expect(row(ev, 'P · Blaze').raw).toBeCloseTo(0.02 * ev.target.maxHealth, 6);
  });

  it('three stacks detonate for 12% (level 18) + 2% per 100 AP of max health', () => {
    const ev = run(input(['E', 'Q', 'W']));
    const det = row(ev, 'P · Blaze detonation');
    expect(det.count).toBe(1);
    expect(det.raw).toBeCloseTo(((12 + 0.02 * 65) / 100) * ev.target.maxHealth, 6);
  });

  it('Pyroclasm hits a lone target 3 times for 250 + 30% AP each (option lowers it)', () => {
    expect(row(run(input(['R'])), 'R · Pyroclasm').raw).toBeCloseTo(3 * (250 + 0.3 * 65), 6);
    expect(row(run(input(['R'], { rHits: 1 })), 'R · Pyroclasm').count).toBe(1);
  });
});
