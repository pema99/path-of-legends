import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Ornn, max ranks, no runes. */
function input(combo: string[], opts: Record<string, unknown> = {}, items: number[] = []): CalcInput {
  const i = defaultInput();
  i.champion = 'Ornn';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Ornn': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Ornn kit', () => {
  it('Volcanic Rupture rank 5: 120 + 110% AD; Bellows Breath rank 5: 16% max health over 5 ticks', () => {
    const q = run(input(['Q']));
    expect(row(q, 'Q · Volcanic Rupture')!.raw).toBeCloseTo(120 + 1.1 * q.sheet.total.ad, 6);
    const w = run(input(['W']));
    const r = row(w, 'W · Bellows Breath')!;
    expect(r.count).toBe(5);
    expect(r.raw).toBeCloseTo(0.16 * w.target.maxHealth, 6);
  });

  it('Brittle: W then an attack deals 17% max health at level 18; one proc per application', () => {
    const ev = run(input(['W', 'AA', 'AA']));
    const b = row(ev, 'Passive · Brittle')!;
    expect(b.count).toBe(1);
    expect(b.raw).toBeCloseTo(0.17 * ev.target.maxHealth, 6);
    expect(row(run(input(['W'])), 'Passive · Brittle')).toBeUndefined();
  });

  it('Call of the Forge God: two passes of 225 + 20% AP; the recast stun consumes the first pass’s Brittle', () => {
    const ev = run(input(['R', 'R']));
    const r1 = row(ev, 'R · Call of the Forge God')!;
    const r2 = row(ev, 'R · Call of the Forge God (recast)')!;
    expect(r1.raw).toBeCloseTo(225 + 0.2 * ev.sheet.total.ap, 6);
    expect(r2.raw).toBeCloseTo(r1.raw, 6);
    expect(row(ev, 'Passive · Brittle')!.count).toBe(1);
    // The recast reapplies Brittle: a following attack procs it again.
    expect(row(run(input(['R', 'R', 'AA'])), 'Passive · Brittle')!.count).toBe(2);
  });

  it('Living Forge: +10% bonus armor, +4% per Masterwork upgrade', () => {
    const none = evaluate(input([], { masterworks: 0 }, [3047]), {}).sheet;
    const five = evaluate(input([], { masterworks: 5 }, [3047]), {}).sheet;
    expect(bonus(five, 'armor') / bonus(none, 'armor')).toBeCloseTo(1.3 / 1.1, 6);
  });
});
