import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Dr. Mundo, max ranks, no items/runes/shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'DrMundo';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:DrMundo': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Dr. Mundo kit', () => {
  it('Blunt Force Trauma passive: +3.2% max health as bonus AD at rank 5', () => {
    const ev = run(input([]));
    const i = input([]);
    i.ranks = { Q: 5, W: 5, E: 0, R: 3 };
    const without = run(i);
    expect(ev.sheet.total.ad - without.sheet.total.ad).toBeCloseTo(0.032 * ev.sheet.total.health, 6);
  });

  it('Infected Bonesaw rank 5: 30% current health, at least 280', () => {
    const full = run(input(['Q']));
    expect(row(full, 'Q · Infected Bonesaw')!.raw).toBeCloseTo(Math.max(280, 0.3 * full.target.maxHealth), 6);
    const i = input(['Q']);
    i.enemy = { ...i.enemy, startHealthPct: 20 };
    expect(row(run(i), 'Q · Infected Bonesaw')!.raw).toBeCloseTo(280, 6);
  });

  it('Heart Zapper rank 5: 12 ticks of 20, then an 80 (+7% bonus health) burst; early recast cuts the ticks', () => {
    const ev = run(input(['W']));
    const ticks = row(ev, 'W · Heart Zapper')!;
    expect(ticks.count).toBe(12);
    expect(ticks.raw).toBeCloseTo(240, 6);
    expect(row(ev, 'W · Heart Zapper (burst)')!.raw).toBeCloseTo(80, 6); // no bonus health
    const early = run(input(['W', 'W'], { wRecast: 'early' }));
    expect(row(early, 'W · Heart Zapper')!.count).toBe(2);
    expect(row(early, 'W · Heart Zapper (burst)')!.count).toBe(1);
  });

  it('Blunt Force Trauma rank 5: +45 on the next attack, up to ×1.4 at 70% missing health', () => {
    const ev = run(input(['E', 'AA']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'E · Blunt Force Trauma')!.raw).toBeCloseTo(ad + 45, 6);
    const low = input(['E', 'AA']);
    low.settings = { ...low.settings, selfHealthPct: 30 };
    expect(row(run(low), 'E · Blunt Force Trauma')!.raw).toBeCloseTo(ad + 45 * 1.4, 6);
  });
});
