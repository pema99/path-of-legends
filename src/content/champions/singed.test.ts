import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Singed, max ranks, no items/runes/shards: no AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Singed';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Singed': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Singed kit', () => {
  it('Fling rank 5: 90 + 8% max health (+55% AP) magic', () => {
    const ev = run(input(['E']));
    expect(row(ev, 'E · Fling')!.raw).toBeCloseTo(90 + 0.08 * ev.target.maxHealth, 6);
  });

  it('Poison Trail rank 5: 60 per second in 0.25 s ticks, scaled by uptime', () => {
    const q = row(run(input(['AA', 'AA', 'AA'])), 'Q · Poison Trail')!;
    expect(q.raw / q.count).toBeCloseTo(15, 6);
    const half = row(run(input(['AA', 'AA', 'AA'], { poisonUptime: 50 })), 'Q · Poison Trail')!;
    expect(half.raw / half.count).toBeCloseTo(7.5, 6);
  });

  it('Insanity Potion rank 3: +85 AP (Fling gains 55% of it) and +85 armor/MR in eHP', () => {
    const ev = run(input(['R', 'E']));
    expect(row(ev, 'E · Fling')!.raw).toBeCloseTo(90 + 0.08 * ev.target.maxHealth + 0.55 * 85, 6);
    const on = run(input([])).ehp!.ehp;
    const off = run(input([], { rInEhp: false })).ehp!.ehp;
    expect(on).toBeGreaterThan(off * 1.3);
  });
});
