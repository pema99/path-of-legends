import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Rek'Sai, max ranks, no items/runes/shards (bonus AD 0, no AP, nothing crits). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'RekSai';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:RekSai': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe("Rek'Sai kit", () => {
  it('Burrowed opener: Prey Seeker 170 magic, Unburrow 130 magic (rank 5, no AP)', () => {
    const ev = run(input(['Q', 'W']));
    expect(bonus(ev.sheet, 'ad')).toBe(0);
    expect(row(ev, 'Q · Prey Seeker')!.raw).toBeCloseTo(170, 6);
    expect(row(ev, 'W · Unburrow')!.raw).toBeCloseTo(130, 6);
  });

  it("Queen's Wrath rank 5: 3 empowered attacks of +50% AD, then normal attacks", () => {
    const ev = run(input(['Q', 'AA', 'AA', 'AA', 'AA'], { startBurrowed: false }));
    const q = row(ev, "Q · Queen's Wrath")!;
    expect(q.count).toBe(3);
    expect(q.raw).toBeCloseTo(3 * 0.5 * ev.sheet.total.ad, 6);
    expect(row(ev, 'Basic Attack')!.count).toBe(4);
  });

  it('Furious Bite rank 5: 170 physical, 204 true at max Fury (4 attacks)', () => {
    expect(row(run(input(['E'], { startBurrowed: false })), 'E · Furious Bite')!.raw).toBeCloseTo(170, 6);
    const full = run(input(['AA', 'AA', 'AA', 'AA', 'E'], { startBurrowed: false }));
    const e = row(full, 'E · Furious Bite (max Fury)')!;
    expect(e.type).toBe('true');
    expect(e.total).toBeCloseTo(204, 6);
  });

  it('Void Rush needs a mark and deals 350 + 25% max health', () => {
    expect(row(run(input(['R'], { startBurrowed: false })), 'R · Void Rush')).toBeUndefined();
    const ev = run(input(['AA', 'R'], { startBurrowed: false }));
    expect(row(ev, 'R · Void Rush')!.raw).toBeCloseTo(350 + 0.25 * ev.target.maxHealth, 6);
  });

  it('An attack while Burrowed triggers Unburrow; the knock-up target is immune for 6 s', () => {
    const ev = run(input(['AA', 'AA']));
    expect(row(ev, 'W · Unburrow')!.count).toBe(1);
    const again = run(input(['W', 'W', 'W'], { reburrow: true }));
    expect(row(again, 'W · Unburrow')!.count).toBe(1);
  });

  it("Burrow's 4 s cooldown starts when Rek'Sai surfaces (wiki)", () => {
    const ev = run(input(['W', 'W'], { reburrow: true }));
    const ws = ev.combo!.timeline.filter((x) => x.action === 'W').map((x) => x.t);
    expect(ws).toHaveLength(2);
    expect(ws[1] - ws[0]).toBeCloseTo(4, 6);
  });
});
