import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Fiora, max ranks, no items/runes: bonus AD 0, no crit. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Fiora';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Fiora': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Fiora kit', () => {
  it('Lunge rank 5: 110 physical and strikes the Vital up at fight start (3% max health true)', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Lunge')!.raw).toBeCloseTo(110, 6);
    expect(row(ev, 'Passive · Vital')!.total).toBeCloseTo(0.03 * ev.target.maxHealth, 6);
    expect(row(run(input(['Q'], { vitals: false })), 'Passive · Vital')).toBeUndefined();
  });

  it('Bladework rank 5: first attack plain, second crits for 200% AD', () => {
    const ev = run(input(['E', 'AA', 'AA']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'E · Bladework (1st)')!.raw).toBeCloseTo(ad, 6);
    expect(row(ev, 'E · Bladework (2nd, crit)')!.raw).toBeCloseTo(2 * ad, 6);
  });

  it('Grand Challenge reveals 4 Vitals struck by later hits; passive Vitals respect the gap', () => {
    const ev = run(input(['R', 'AA', 'AA', 'AA', 'AA', 'AA', 'AA']));
    const r = row(ev, 'R · Grand Challenge Vital')!;
    expect(r.count).toBe(4);
    expect(r.total).toBeCloseTo(4 * 0.03 * ev.target.maxHealth, 6);
    expect(row(run(input(['AA', 'AA', 'AA'], { vitalGap: 15 })), 'Passive · Vital')!.count).toBe(1);
  });
});
