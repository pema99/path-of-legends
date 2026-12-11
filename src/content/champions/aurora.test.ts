import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { q2Multiplier } from './aurora';

/** Level 18 Aurora, max ranks, no runes. */
function input(combo: string[], items: number[] = []): CalcInput {
  const i = defaultInput();
  i.champion = 'Aurora';
  i.level = 18;
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Aurora kit', () => {
  it('Twofold Hex 145 + 40% AP, The Weirding 240 + 70% AP, Between Worlds 375 + 70% AP', () => {
    const ev = run(input(['Q', 'E', 'R'], [3089]));
    const ap = ev.sheet.total.ap;
    expect(row(ev, 'Q · Twofold Hex')!.raw).toBeCloseTo(145 + 0.4 * ap, 6);
    expect(row(ev, 'E · The Weirding')!.raw).toBeCloseTo(240 + 0.7 * ap, 6);
    expect(row(ev, 'R · Between Worlds')!.raw).toBeCloseTo(375 + 0.7 * ap, 6);
  });

  it('Recast: +0.5% per 1% missing health; returns on its own when the mark ends', () => {
    expect(q2Multiplier(100, 100)).toBe(1);
    expect(q2Multiplier(50, 100)).toBeCloseTo(1.25, 9);
    expect(q2Multiplier(0, 100)).toBeCloseTo(1.5, 9);
    const ev = run(input(['Q', 'Q'], [3089]));
    const base = 145 + 0.4 * ev.sheet.total.ap;
    const ret = row(ev, 'Q · Twofold Hex (return)')!;
    expect(ret.raw).toBeGreaterThan(base);
    expect(ret.raw).toBeLessThan(1.5 * base);
    // Not recast: the bolt still returns when the 3.5 s mark ends (scheduled hits resolve).
    expect(row(run(input(['Q'])), 'Q · Twofold Hex (return)')!.count).toBe(1);
  });

  it('Spirit Abjuration: third hit deals 1% (+2.7% per 100 AP) max health', () => {
    const ev = run(input(['AA', 'AA', 'AA'], [3089]));
    const p = row(ev, 'Passive · Spirit Abjuration')!;
    expect(p.count).toBe(1);
    expect(p.raw).toBeCloseTo((0.01 + 0.00027 * ev.sheet.total.ap) * ev.target.maxHealth, 6);
    // Abilities stack it too: Q + E + R detonates once.
    expect(row(run(input(['Q', 'E', 'R'])), 'Passive · Spirit Abjuration')!.count).toBe(1);
  });
});
