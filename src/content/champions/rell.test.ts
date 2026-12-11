import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Rell, max ranks, no items/runes/shards (no AP). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Rell';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Rell': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Rell kit', () => {
  it('rank 5 / 3 numbers: Shattering Strike 220, Crash Down 180, Magnet Storm 350 (no AP)', () => {
    expect(row(run(input(['Q'])), 'Q · Shattering Strike')!.raw).toBeCloseTo(220, 6);
    expect(row(run(input(['W'])), 'W · Crash Down')!.raw).toBeCloseTo(180, 6);
    const r = row(run(input(['R', 'AA', 'AA', 'AA', 'AA'])), 'R · Magnet Storm')!;
    expect(r.raw / r.count).toBeCloseTo(350 / 8, 6);
  });

  it('Full Tilt rank 5: the next Shattering Strike explodes for 7% max health', () => {
    const ev = run(input(['E', 'Q']));
    expect(row(ev, 'E · Full Tilt')!.raw).toBeCloseTo(0.07 * ev.target.maxHealth, 6);
    expect(row(ev, 'E · Full Tilt')!.count).toBe(1);
  });

  it('Break the Mold: 5% armor + 5% MR on-hit, and stacks shred the target', () => {
    const ev = run(input(['AA']));
    const p = row(ev, 'Passive · Break the Mold')!;
    expect(p.raw).toBeCloseTo(0.05 * (ev.sheet.total.armor + ev.sheet.total.mr), 6);
    // Each later attack deals more after mitigation as the stacks reduce armor.
    const one = row(run(input(['AA'])), 'Basic Attack')!.total;
    const five = row(run(input(['AA', 'AA', 'AA', 'AA', 'AA', 'AA'])), 'Basic Attack')!.total / 6;
    expect(five).toBeGreaterThan(one * 1.03);
  });

  it('Mount Up empowers the next attack (70 magic at rank 5)', () => {
    const ev = run(input(['W', 'W', 'AA']));
    expect(row(ev, 'W · Mount Up attack')!.raw).toBeCloseTo(70, 6);
  });

  it('Crash Down shield and Dismounted resists add eHP', () => {
    const off = run(input([], { stealStacks: 0, dismountedEhp: false, crashShield: false })).ehp!;
    const on = run(input([])).ehp!;
    expect(on.ehp).toBeGreaterThan(off.ehp);
  });
});
