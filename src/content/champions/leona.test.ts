import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { sunlightDamage } from './leona';

const ID = 'kit:Leona';

/** Level 18 Leona, max ranks, a Needlessly Large Rod, no runes. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Leona';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { [ID]: opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Leona kit', () => {
  it('Shield of Daybreak rank 5: next attack +110 + 30% AP magic, resets the attack timer', () => {
    const ev = run(input(['AA', 'Q', 'AA']));
    expect(row(ev, 'Q · Shield of Daybreak')!.raw).toBeCloseTo(110 + 0.3 * ev.sheet.total.ap, 6);
    const aas = ev.combo!.timeline.filter((e) => e.action === 'AA').map((e) => e.t);
    const q = ev.combo!.timeline.find((e) => e.action === 'Q')!.t;
    expect(aas[1]).toBeCloseTo(q, 6); // the reset lets the empowered attack start right away
  });

  it('Solar Flare rank 3: 300 + 80% AP; Zenith Blade rank 5: 210 + 40% AP; Eclipse rank 5: 175 + 40% AP', () => {
    const ev = run(input(['R', 'E', 'W']));
    const ap = ev.sheet.total.ap;
    expect(row(ev, 'R · Solar Flare')!.raw).toBeCloseTo(300 + 0.8 * ap, 6);
    expect(row(ev, 'E · Zenith Blade')!.raw).toBeCloseTo(210 + 0.4 * ap, 6);
    expect(row(ev, 'W · Eclipse')!.raw).toBeCloseTo(175 + 0.4 * ap, 6);
    expect(row(ev, 'Passive · Sunlight')).toBeUndefined();
  });

  it('Sunlight 32–151 by level, detonated by an ally after each ability hit (option)', () => {
    expect(sunlightDamage(1)).toBe(32);
    expect(sunlightDamage(18)).toBe(151);
    const ev = run(input(['E', 'R'], { allyProcs: true }));
    const s = row(ev, 'Passive · Sunlight')!;
    expect(s.count).toBe(2);
    expect(s.raw).toBeCloseTo(2 * 151, 6);
  });

  it('Eclipse adds 50 + 20% bonus armor and MR to eHP', () => {
    const on = run(input([])).ehp!;
    const off = run(input([], { wEclipse: false })).ehp!;
    expect(on.ehp).toBeGreaterThan(off.ehp);
  });
});
