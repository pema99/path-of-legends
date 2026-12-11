import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Lucian, max ranks, no items/runes/shards: no bonus AD, no crit. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Lucian';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Lucian': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Lucian kit', () => {
  it('Piercing Light 250 and Ardent Blaze 215 at rank 5 (0 bonus AD, 0 AP)', () => {
    const ev = run(input(['Q', 'W']));
    expect(ev.sheet.total.ad - ev.sheet.base.ad).toBeCloseTo(0, 6);
    expect(row(ev, 'Q · Piercing Light')!.raw).toBeCloseTo(250, 6);
    expect(row(ev, 'W · Ardent Blaze')!.raw).toBeCloseTo(215, 6);
  });

  it('Lightslinger: an attack after an ability fires a 60% AD second shot at level 18', () => {
    const ev = run(input(['Q', 'AA']));
    const shot = row(ev, 'P · Lightslinger')!;
    expect(shot.count).toBe(1);
    expect(shot.raw).toBeCloseTo(0.6 * ev.sheet.total.ad, 6);
    expect(row(run(input(['AA'])), 'P · Lightslinger')).toBeUndefined();
  });

  it('The Culling: 22 shots of 45 (+25% AD) at rank 3', () => {
    const ev = run(input(['R']));
    const r = row(ev, 'R · The Culling')!;
    expect(r.count).toBe(22);
    expect(r.raw).toBeCloseTo(22 * (45 + 0.25 * ev.sheet.total.ad), 6);
  });

  it('Vigilance empowers the next two shots with 5 (+15% AD) magic damage', () => {
    const ev = run(input(['AA', 'AA', 'AA']));
    const v = row(ev, 'P · Vigilance')!;
    expect(v.count).toBe(2);
    expect(v.raw).toBeCloseTo(2 * (5 + 0.15 * ev.sheet.total.ad), 6);
    expect(row(run(input(['AA'], { vigilanceStart: false })), 'P · Vigilance')).toBeUndefined();
  });
});
