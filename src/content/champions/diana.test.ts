import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { cleaveBase } from './diana';

/** Level 18 Diana, max ranks, no items/runes/shards (0 AP). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Diana';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Diana': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Diana kit', () => {
  it('Crescent Strike 210, Pale Cascade 3 × 68, Moonfall 400 (+85 per extra champion) at max rank, 0 AP', () => {
    expect(run(input(['Q'])).sheet.total.ap).toBe(0);
    expect(row(run(input(['Q'])), 'Q · Crescent Strike')!.raw).toBeCloseTo(210, 6);
    const w = row(run(input(['W'])), 'W · Pale Cascade')!;
    expect(w.count).toBe(3);
    expect(w.raw).toBeCloseTo(3 * 68, 6);
    expect(row(run(input(['R'])), 'R · Moonfall')!.raw).toBeCloseTo(400, 6);
    expect(row(run(input(['R'], { rExtraChamps: 2 })), 'R · Moonfall')!.raw).toBeCloseTo(400 + 2 * 85, 6);
  });

  it('Moonsilver Blade cleaves every third attack: 220 at level 18; level table matches the wiki', () => {
    expect([1, 6, 7, 11, 12, 16, 17, 18].map(cleaveBase)).toEqual([20, 45, 55, 95, 110, 170, 195, 220]);
    const ev = run(input(['AA', 'AA', 'AA', 'AA']));
    const c = row(ev, 'Passive · Moonsilver Blade')!;
    expect(c.count).toBe(1);
    expect(c.raw).toBeCloseTo(220, 6);
  });

  it('Lunar Rush on a Moonlit target resets to 0.25 s; without Moonlight it goes on cooldown', () => {
    const ev = run(input(['Q', 'E', 'E']));
    expect(row(ev, 'E · Lunar Rush')!.count).toBe(2);
    const t = ev.combo!.timeline.filter((x) => x.action === 'E').map((x) => x.t);
    expect(t[1] - t[0]).toBeLessThan(1);
    // Without Q, the second E waits for the full cooldown.
    const noQ = run(input(['E', 'E']));
    const t2 = noQ.combo!.timeline.filter((x) => x.action === 'E').map((x) => x.t);
    expect(t2.length < 2 || t2[1] - t2[0] > 10).toBe(true);
  });

  it('Pale Cascade shield is reapplied in eHP when all orbs hit', () => {
    const one = run(input([], { wOrbs: 2 })).ehp!;
    const two = run(input([], { wOrbs: 3 })).ehp!;
    expect(one.shield).toBeCloseTo(105, 6);
    expect(two.shield).toBeCloseTo(210, 6);
  });
});
