import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Draven, max ranks, no items/runes/shards: no bonus AD, no crit. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Draven';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Draven': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Draven kit', () => {
  it('Spinning Axe rank 5 adds 60 (+115% bonus AD) to the attack', () => {
    const ev = run(input(['Q', 'AA']));
    expect(ev.sheet.total.ad - ev.sheet.base.ad).toBeCloseTo(0, 6);
    expect(row(ev, 'Q · Spinning Axe')!.raw).toBeCloseTo(ev.sheet.total.ad + 60, 6);
    expect(row(ev, 'Basic Attack')).toBeUndefined();
  });

  it('caught axes keep attacks empowered; dropped axes empower one attack', () => {
    const combo = ['Q', 'AA', 'AA', 'AA', 'AA'];
    const caught = row(run(input(combo)), 'Q · Spinning Axe')!.count;
    const dropped = row(run(input(combo, { catchAxes: false })), 'Q · Spinning Axe')!.count;
    expect(dropped).toBe(1);
    expect(caught).toBeGreaterThanOrEqual(2); // one axe juggled at ~1 attack per second
  });

  it('Stand Aside 215 and Whirling Death 2 × 400 at max rank (0 bonus AD)', () => {
    expect(row(run(input(['E'])), 'E · Stand Aside')!.raw).toBeCloseTo(215, 6);
    const r = row(run(input(['R'])), 'R · Whirling Death')!;
    expect(r.count).toBe(2);
    expect(r.raw).toBeCloseTo(800, 6);
    expect(row(run(input(['R'], { rReturn: false })), 'R · Whirling Death')!.count).toBe(1);
  });

  it('Whirling Death executes at or below the Adoration threshold', () => {
    const i = input(['R'], { adoration: 1000 });
    i.enemy = { ...i.enemy, startHealthPct: 30 };
    const ev = run(i);
    expect(row(ev, 'R · Execute')).toBeDefined();
    expect(row(run(input(['R'], { adoration: 0 })), 'R · Execute')).toBeUndefined();
  });
});
