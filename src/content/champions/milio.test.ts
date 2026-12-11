import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Milio, max ranks, no items/runes/shards: 0 AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Milio';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Milio': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Milio kit', () => {
  it('Ultra Mega Fire Kick rank 5: 320 magic', () => {
    expect(row(run(input(['Q'])), 'Q · Ultra Mega Fire Kick')!.raw).toBeCloseTo(320, 6);
  });

  it('Fired Up! from Cozy Campfire at level 18: 15% AD burst + 50 magic burn on the next attack', () => {
    const ev = run(input(['W', 'AA', 'AA', 'AA']));
    const p = row(ev, 'P · Fired Up!')!;
    expect(p.count).toBe(1);
    expect(p.raw).toBeCloseTo(0.15 * ev.sheet.total.ad, 6);
    expect(row(ev, 'P · Fired Up! burn')!.raw).toBeCloseTo(50, 6);
    // Without the campfire on Milio nothing is enchanted.
    expect(row(run(input(['W', 'AA'], { wInZone: false })), 'P · Fired Up!')).toBeUndefined();
    // An ability hit consumes it too.
    expect(row(run(input(['W', 'Q'])), 'P · Fired Up!')!.count).toBe(1);
  });

  it('Cozy Campfire rank 5 heals 150 over 6 s: the ally, and Milio while he stands in it', () => {
    const heals = (o: Record<string, unknown>) => run(input(['W'], o)).combo!.breakdown.filter((b) => b.type === 'heal' && b.source === 'W · Cozy Campfire');
    const both = heals({});
    expect(both.find((b) => b.ally)!.total).toBeCloseTo(150, 6);
    expect(both.find((b) => !b.ally)!.total).toBeCloseTo(150, 6);
    expect(heals({ wInZone: false }).map((b) => !!b.ally)).toEqual([true]);
  });

  it('Warm Hugs only matters when self-cast: shield 165 in eHP, 2 charges', () => {
    expect(run(input([])).ehp!.shield).toBeCloseTo(0, 6);
    expect(run(input([], { eSelf: true })).ehp!.shield).toBeCloseTo(165, 6);
    const ev = run(input(['E', 'E', 'E'], { eSelf: true }));
    const es = ev.combo!.timeline.filter((x) => x.action === 'E').map((x) => x.t);
    expect(es[1] - es[0]).toBeCloseTo(0.5, 6);
    if (es.length > 2) expect(es[2] - es[0]).toBeCloseTo(13, 6);
  });
});
