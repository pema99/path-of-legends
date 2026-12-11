import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Zac, max ranks, no items/runes/shards: no AP, no bonus health. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Zac';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Zac': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Zac kit', () => {
  it('Unstable Matter rank 5: 80 + 8% of the target max health', () => {
    const ev = run(input(['W']));
    expect(row(ev, 'W · Unstable Matter')!.raw).toBeCloseTo(80 + 0.08 * ev.target.maxHealth, 6);
  });

  it('Stretching Strikes rank 5: 180 per strike, the second one optional', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Stretching Strikes')!.raw).toBeCloseTo(180, 6);
    expect(row(ev, 'Q · Stretching Strikes (second)')!.raw).toBeCloseTo(180, 6);
    expect(row(run(input(['Q'], { qSecond: false })), 'Q · Stretching Strikes (second)')).toBeUndefined();
  });

  it('Let’s Bounce! rank 3: 260 first bounce, 50% after (650 for 4 bounces)', () => {
    const r = row(run(input(['R'])), 'R · Let’s Bounce!')!;
    expect(r.count).toBe(4);
    expect(r.raw).toBeCloseTo(260 * 2.5, 6);
    expect(row(run(input(['R'], { rBounces: 1 })), 'R · Let’s Bounce!')!.raw).toBeCloseTo(260, 6);
  });

  it('Elastic Slingshot rank 5 deals 240; no attacks or Q during Let’s Bounce!', () => {
    expect(row(run(input(['E'])), 'E · Elastic Slingshot')!.raw).toBeCloseTo(240, 6);
    const ev = run(input(['R', 'AA']));
    const t = ev.combo!.timeline.find((x) => x.action === 'AA')!.t;
    expect(t).toBeGreaterThanOrEqual(3.3 - 1e-9);
  });
});
