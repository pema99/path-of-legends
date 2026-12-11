import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Renekton, max ranks, no items/runes/shards (bonus AD 0, nothing crits). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Renekton';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Renekton': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Renekton kit', () => {
  it('Cull the Meek rank 5: 180 (+100% bonus AD), 270 (+140% bonus AD) with 50 Fury', () => {
    const plain = run(input(['Q'], { startFury: 0 }));
    expect(bonus(plain.sheet, 'ad')).toBe(0);
    expect(row(plain, 'Q · Cull the Meek')!.raw).toBeCloseTo(180, 6);
    expect(row(run(input(['Q'], { startFury: 50 })), 'Q · Cull the Meek (Fury)')!.raw).toBeCloseTo(270, 6);
  });

  it('Ruthless Predator rank 5: 2 strikes of 65 + 75% AD, 3 with Fury', () => {
    const ev = run(input(['W'], { startFury: 0 }));
    const per = 65 + 0.75 * ev.sheet.total.ad;
    const w = row(ev, 'W · Ruthless Predator')!;
    expect(w.count).toBe(2);
    expect(w.raw).toBeCloseTo(2 * per, 6);
    const emp = row(run(input(['W'], { startFury: 50 })), 'W · Ruthless Predator (Fury)')!;
    expect(emp.count).toBe(3);
    expect(emp.raw).toBeCloseTo(3 * per, 6);
  });

  it('Slice and Dice: Fury goes to Dice (250, armor shred), Slice is never empowered', () => {
    const ev = run(input(['E', 'E', 'AA'], { startFury: 50 }));
    expect(row(ev, 'E · Slice')!.raw).toBeCloseTo(160, 6);
    expect(row(ev, 'E · Dice (Fury)')!.raw).toBeCloseTo(250, 6);
    const shredded = row(ev, 'Basic Attack')!.total;
    const plain = row(run(input(['E', 'E', 'AA'], { startFury: 0 })), 'Basic Attack')!.total;
    expect(shredded).toBeGreaterThan(plain * 1.05);
  });

  it('Fury builds from attacks and abilities: Q, 8 attacks, then W is empowered', () => {
    const ev = run(input(['Q', 'AA', 'AA', 'AA', 'AA', 'AA', 'AA', 'AA', 'AA', 'W'], { startFury: 0 }));
    // 10 (Q) + 8 × 5 = 50 Fury.
    expect(row(ev, 'W · Ruthless Predator (Fury)')).toBeDefined();
  });

  it('Dominus rank 3: 240 magic per second for 15 s, +700 health in eHP', () => {
    const ev = run(input(['R', 'AA', 'AA', 'AA']));
    const r = row(ev, 'R · Dominus');
    expect(r!.count).toBeGreaterThan(0);
    expect(r!.raw / r!.count).toBeCloseTo(120, 6);
    const on = run(input([])).ehp!;
    const off = run(input([], { dominusEhp: false })).ehp!;
    expect(on.ehp).toBeGreaterThan(off.ehp);
  });

  it('Ruthless Predator resets the attack timer (wiki)', () => {
    const ev = run(input(['AA', 'W', 'AA']));
    const tl = ev.combo!.timeline;
    const w = tl.find((x) => x.action === 'W')!.t;
    const aa2 = tl.filter((x) => x.action === 'AA')[1].t;
    expect(aa2 - w).toBeCloseTo(0.2, 6); // right after its 0.2 s cast
  });
});
