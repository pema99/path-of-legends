import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { mightAD } from './darius';

/** Level 18 Darius, max ranks, no items/runes/shards: no bonus AD outside Noxian Might. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Darius';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Darius': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Darius kit', () => {
  it('Decimate rank 5: 170 + 140% AD with the blade, 35% with the handle', () => {
    const ev = run(input(['Q']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'Q · Decimate')!.raw).toBeCloseTo(170 + 1.4 * ad, 6);
    expect(row(run(input(['Q'], { qBlade: false })), 'Q · Decimate')!.raw).toBeCloseTo(0.35 * (170 + 1.4 * ad), 6);
    // Handle hits apply no Hemorrhage.
    expect(row(run(input(['Q'], { qBlade: false })), 'P · Hemorrhage')).toBeUndefined();
  });

  it('Hemorrhage: one stack bleeds 30 (level 18) over 4 ticks; Crippling Strike is a 160% AD attack', () => {
    const ev = run(input(['AA']));
    const p = row(ev, 'P · Hemorrhage')!;
    expect(p.count).toBe(4);
    expect(p.raw).toBeCloseTo(30, 6);
    const w = run(input(['W', 'AA']));
    expect(row(w, 'W · Crippling Strike')!.raw).toBeCloseTo(1.6 * w.sheet.total.ad, 6);
    expect(row(w, 'Basic Attack')).toBeUndefined();
  });

  it('Noxian Might: 30 to 230 bonus AD by level', () => {
    expect([1, 10, 13, 18].map(mightAD)).toEqual([30, 75, 105, 230]);
  });

  it('Noxian Guillotine rank 3: 375 + 75% bonus AD, doubled at 5 stacks', () => {
    expect(row(run(input(['R'])), 'R · Noxian Guillotine')!.raw).toBeCloseTo(375, 6);
    // Five attacks apply 5 stacks and Noxian Might (+230 bonus AD at level 18).
    const ev = run(input(['AA', 'AA', 'AA', 'AA', 'AA', 'R']));
    expect(row(ev, 'R · Noxian Guillotine')!.raw).toBeCloseTo((375 + 0.75 * 230) * 2, 6);
  });

  it('Crippling Strike: the cooldown starts when the empowered attack lands (post-effect)', () => {
    const ev = run(input(['W', 'AA', 'W']));
    const t = ev.combo!.timeline.filter((x) => x.action === 'W' || x.action === 'AA').map((x) => x.t);
    expect(t).toHaveLength(3);
    // 5 s cooldown measured from the hit, not from the cast at 0.
    expect(t[2] - t[1]).toBeGreaterThan(5);
    expect(t[2] - t[1]).toBeLessThan(5.5);
  });
});
