import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { legAdRatio, legCooldown, legHpRatio } from './urgot';

/** Level 18 Urgot, max ranks, no items/runes. */
function input(combo: string[], opts: Record<string, unknown> = {}, ranks = { Q: 5, W: 5, E: 5, R: 3 }): CalcInput {
  const i = defaultInput();
  i.champion = 'Urgot';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = ranks;
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.options = { 'kit:Urgot': opts as never };
  i.scenario.combo = combo as never;
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Urgot kit', () => {
  it('Corrosive Charge rank 5: 205 (+70% AD); Disdain rank 5: 210 (+100% bonus AD)', () => {
    const ev = run(input(['Q', 'E']));
    expect(row(ev, 'Q · Corrosive Charge')!.raw).toBeCloseTo(205 + 0.7 * ev.sheet.total.ad, 6);
    expect(row(ev, 'E · Disdain')!.raw).toBeCloseTo(210 + bonus(ev.sheet, 'ad'), 6);
  });

  it('Echoing Flames scales by level breakpoints; one leg fires once per reload', () => {
    expect([legAdRatio(1), legAdRatio(6), legAdRatio(18)].map((x) => +x.toFixed(2))).toEqual([0.4, 0.52, 1]);
    expect([legHpRatio(1), legHpRatio(18)].map((x) => +x.toFixed(2))).toEqual([0.02, 0.06]);
    expect([legCooldown(1), legCooldown(9), legCooldown(13)]).toEqual([30, 10, 2.5]);
    const ev = run(input(['AA', 'AA'], { legs: 1 }));
    const p = row(ev, 'Passive · Echoing Flames')!;
    expect(p.count).toBe(1);
    expect(p.raw).toBeCloseTo(ev.sheet.total.ad + 0.06 * ev.target.maxHealth, 6);
    expect(row(run(input(['AA', 'AA'], { legs: 2 })), 'Passive · Echoing Flames')!.count).toBe(2);
  });

  it('Purge rank 4: 13 shots of 12 (+30.5% AD) over 4 s, no attacks meanwhile', () => {
    const ev = run(input(['W', 'AA'], { legs: 1 }, { Q: 5, W: 4, E: 5, R: 3 }));
    const w = row(ev, 'W · Purge')!;
    expect(w.count).toBe(13);
    expect(w.raw).toBeCloseTo(13 * (12 + 0.305 * ev.sheet.total.ad), 6);
    const aa = ev.combo!.timeline.find((x) => x.action === 'AA')!;
    expect(aa.t).toBeGreaterThanOrEqual(4 - 1e-6);
  });

  it('Fear Beyond Death executes only below 25% health', () => {
    const low = input(['R', 'R']);
    low.enemy = { ...low.enemy, startHealthPct: 30 };
    const ev = run(low);
    expect(row(ev, 'R · Fear Beyond Death')!.raw).toBeCloseTo(350 + 0.5 * bonus(ev.sheet, 'ad'), 6);
    expect(row(ev, 'R · Execute')).toBeDefined();
    const full = run(input(['R', 'R']));
    expect(row(full, 'R · Execute')).toBeUndefined();
  });
});
