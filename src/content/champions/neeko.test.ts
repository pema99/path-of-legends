import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Neeko, max ranks, no items/runes: AP is 0. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Neeko';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Neeko': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Neeko kit', () => {
  it('Blooming Burst rank 5: 260 (+60% AP), then 135 (+25% AP) per extra bloom', () => {
    const ev = run(input(['Q']));
    const ap = ev.sheet.total.ap;
    expect(row(ev, 'Q · Blooming Burst')!.raw).toBeCloseTo(260 + 0.6 * ap + 135 + 0.25 * ap, 6);
    const three = row(run(input(['Q'], { qBlooms: 3 })), 'Q · Blooming Burst')!;
    expect(three.count).toBe(3);
    expect(three.raw).toBeCloseTo(530 + 1.1 * ap, 6);
  });

  it('Shapesplitter: every third attack deals 170 (+60% AP) (+30% bonus AD)', () => {
    const ev = run(input(['AA', 'AA', 'AA', 'AA']));
    const w = row(ev, 'W · Shapesplitter')!;
    expect(w.count).toBe(1);
    expect(w.raw).toBeCloseTo(170 + 0.6 * ev.sheet.total.ap + 0.3 * bonus(ev.sheet, 'ad'), 6);
  });

  it('Tangle-Barbs 220 (+65% AP); Pop Blossom 550 (+120% AP) after its wind-up', () => {
    const ev = run(input(['E', 'R']));
    const ap = ev.sheet.total.ap;
    expect(row(ev, 'E · Tangle-Barbs')!.raw).toBeCloseTo(220 + 0.65 * ap, 6);
    expect(row(ev, 'R · Pop Blossom')!.raw).toBeCloseTo(550 + 1.2 * ap, 6);
    // Shield: 125 + 80 (one champion hit) at 0 AP.
    expect(ev.ehp!.shield).toBeCloseTo(205, 6);
  });

  it('R · Pop Blossom shields as much as its eHP shield, marked inEhp', () => {
    const ev = run(input(['R']));
    const sh = ev.combo!.breakdown.find((b) => b.type === 'shield' && b.source === 'R · Pop Blossom')!;
    expect(sh.total).toBeCloseTo(ev.ehp!.shield, 6);
    expect(sh.inEhp).toBe(true);
  });
});
