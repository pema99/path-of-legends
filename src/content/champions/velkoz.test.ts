import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Vel'Koz, max ranks, no items/runes (0 AP). */
function input(combo: string[]): CalcInput {
  const i = defaultInput();
  i.champion = 'Velkoz';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe("Vel'Koz kit", () => {
  it('Plasma Fission rank 5: 240 magic; Void Rift rank 5: 110 + 165', () => {
    const ev = run(input(['Q', 'W']));
    expect(ev.sheet.total.ap).toBe(0);
    expect(row(ev, 'Q · Plasma Fission')!.raw).toBeCloseTo(240, 6);
    expect(row(ev, 'W · Void Rift')!.raw).toBeCloseTo(110, 6);
    expect(row(ev, 'W · Void Rift (collapse)')!.raw).toBeCloseTo(165, 6);
  });

  it('Organic Deconstruction: the third ability hit deals 205 true damage at level 18', () => {
    const ev = run(input(['Q', 'W']));
    const p = row(ev, 'Passive · Organic Deconstruction')!;
    expect(p.count).toBe(1);
    expect(p.raw).toBeCloseTo(205, 6);
  });

  it('Disintegration Ray rank 3: 950 over 10 ticks; true damage once Researched', () => {
    const plain = run(input(['R']));
    const r = row(plain, 'R · Disintegration Ray')!;
    expect(r.count).toBe(10);
    expect(r.raw).toBeCloseTo(950, 6);
    // E and the first Void Rift hit make 2 stacks; the ray's first stack (after its first tick)
    // researches the target, so the other 9 ticks are true damage.
    const researched = run(input(['E', 'W', 'R']));
    const rr = row(researched, 'R · Disintegration Ray')!;
    // Alone, the ray's own third stack (at 1.4 s) researches the target: 6 magic ticks, then 4 true.
    const magicTick = (r.total - 4 * 95) / 6;
    expect(magicTick).toBeLessThan(95);
    expect(rr.total).toBeCloseTo(9 * 95 + magicTick, 6);
    expect(rr.total).toBeGreaterThan(r.total);
  });

  it('Void Rift: two charges, then the 14 s recharge', () => {
    const ev = run(input(['W', 'W', 'W']));
    const ts = ev.combo!.timeline.filter((x) => x.action === 'W').map((x) => x.t);
    expect(ts[1]).toBeCloseTo(1.5, 6);
    expect(ts[2]).toBeCloseTo(14, 6);
  });
});
