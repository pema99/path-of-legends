import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { contemptPct } from './zed';

/** Level 18 Zed, max ranks, no items/runes/shards: no bonus AD, nothing crits. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Zed';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Zed': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Zed kit', () => {
  it('Razor Shuriken rank 5: 240 (+100% bonus AD) per shuriken, one more per active shadow', () => {
    expect(row(run(input(['Q'])), 'Q · Razor Shuriken')!.raw).toBeCloseTo(240, 6);
    expect(row(run(input(['Q'])), 'Q · Razor Shuriken (shadow)')).toBeUndefined();
    expect(row(run(input(['W', 'Q'])), 'Q · Razor Shuriken (shadow)')!.raw).toBeCloseTo(240, 6);
    const both = row(run(input(['R', 'W', 'Q'])), 'Q · Razor Shuriken (shadow)')!;
    expect(both.count).toBe(2);
    expect(row(run(input(['R', 'W', 'Q'], { shadowQ: 'w' })), 'Q · Razor Shuriken (shadow)')!.count).toBe(1);
    expect(row(run(input(['R', 'W', 'Q'], { shadowQ: 'none' })), 'Q · Razor Shuriken (shadow)')).toBeUndefined();
  });

  it('Shadow Slash rank 5 deals 160 once per cast, however many shadows', () => {
    const e = row(run(input(['W', 'E'])), 'E · Shadow Slash')!;
    expect(e.raw).toBeCloseTo(160, 6);
    expect(e.count).toBe(1);
  });

  it('Death Mark rank 3: 100% AD + 55% of the pre-mitigation damage stored', () => {
    const ev = run(input(['R', 'Q']));
    const stored = row(ev, 'Q · Razor Shuriken')!.raw + row(ev, 'Q · Razor Shuriken (shadow)')!.raw;
    expect(stored).toBeCloseTo(480, 6);
    expect(row(ev, 'R · Death Mark')!.raw).toBeCloseTo(ev.sheet.total.ad + 0.55 * stored, 6);
  });

  it('Contempt for the Weak: 10% max health at 18 below half health, once per 10 s', () => {
    expect(contemptPct(1)).toBe(0.05);
    expect(contemptPct(7)).toBe(0.075);
    const i = input(['AA', 'AA']);
    i.enemy = { ...i.enemy, startHealthPct: 40 };
    const ev = run(i);
    const p = row(ev, 'Passive · Contempt for the Weak')!;
    expect(p.count).toBe(1);
    expect(p.raw).toBeCloseTo(0.1 * ev.target.maxHealth, 6);
    expect(row(run(input(['AA'])), 'Passive · Contempt for the Weak')).toBeUndefined();
  });
});
