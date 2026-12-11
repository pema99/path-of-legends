import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { surpriseAs } from './teemo';

/** Level 18 Teemo, max ranks, no items/runes/shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Teemo';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Teemo': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');


describe('Teemo kit', () => {
  it('Analytical DPS casts mushrooms at their recharge rate, not every 0.25 s', () => {
    const i = input([]);
    const sim = evaluate(i, { dps: true }).dps!;
    const expr = evaluate(i, { dps: true, mode: 'expr' }).dps!;
    const trap = (r: typeof sim) => r.breakdown.find((b) => b.source === 'R · Noxious Trap')!.total / r.duration;
    expect(trap(expr)).toBeLessThan(2 * trap(sim));
  });

  it('Blinding Dart rank 5: 260 magic; Noxious Trap rank 3: 450 over 4 s', () => {
    expect(row(run(input(['Q'])), 'Q · Blinding Dart')!.raw).toBeCloseTo(260, 6);
    const r = row(run(input(['R'])), 'R · Noxious Trap')!;
    expect(r.raw).toBeCloseTo(450, 6);
    expect(r.count).toBe(16);
    expect(row(run(input(['R'], { rHits: false })), 'R · Noxious Trap')).toBeUndefined();
  });

  it('Toxic Shot rank 5: 65 on-hit + 30 per second for 4 s', () => {
    const ev = run(input(['AA']));
    expect(row(ev, 'E · Toxic Shot')!.raw).toBeCloseTo(65, 6);
    const p = row(ev, 'E · Toxic Shot (poison)')!;
    expect(p.count).toBe(4);
    expect(p.raw).toBeCloseTo(120, 6);
  });

  it('Element of Surprise: 20–80% attack speed by level; mushrooms do not stack', () => {
    expect([1, 5, 10, 15, 18].map(surpriseAs)).toEqual([20, 40, 60, 80, 80]);
    expect(row(run(input(['R', 'R'])), 'R · Noxious Trap')!.raw).toBeLessThan(1.2 * 450);
  });
});
