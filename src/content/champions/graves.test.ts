import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Graves, max ranks, no items/runes/shards: no bonus AD, no crit. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Graves';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Graves': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Graves kit', () => {
  it('New Destiny at level 18: 100.005% AD first pellet, +33.3% of it per extra pellet', () => {
    const ev = run(input(['AA']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'Basic Attack')!.raw).toBeCloseTo(ad * 1.00005 * (1 + 3 * 0.333), 6);
    const one = run(input(['AA'], { pellets: 1 }));
    expect(row(one, 'Basic Attack')!.raw).toBeCloseTo(ad * 1.00005, 6);
  });

  it('End of the Line rank 5: 150 initial + 260 detonation (no bonus AD)', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · End of the Line')!.raw).toBeCloseTo(150, 6);
    expect(row(ev, 'Q · Detonation')!.raw).toBeCloseTo(260, 6);
    expect(row(run(input(['Q'], { qDetonation: false })), 'Q · Detonation')).toBeUndefined();
  });

  it('Collateral Damage rank 3: 575 direct or 440 in the cone', () => {
    expect(row(run(input(['R'])), 'R · Collateral Damage')!.raw).toBeCloseTo(575, 6);
    expect(row(run(input(['R'], { rHit: 'cone' })), 'R · Collateral Damage (cone)')!.raw).toBeCloseTo(440, 6);
  });

  it('True Grit: 19 armor and 9.5 MR per stack at rank 5', () => {
    const none = run(input([], { trueGrit: 0 })).ehp!;
    const eight = run(input([], { trueGrit: 8 })).ehp!;
    expect(eight.armor - none.armor).toBeCloseTo(152, 6);
    expect(eight.mr - none.mr).toBeCloseTo(76, 6);
  });
});
