import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { meepCap, meepDamage, meepRecharge } from './bard';

/** Level 18 Bard, max ranks, Needlessly Large Rod (65 AP), no runes or shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Bard';
  i.level = 18;
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Bard': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Bard kit', () => {
  it('Cosmic Binding rank 5 is 260 + 100% AP', () => {
    const ev = run(input(['Q']));
    expect(ev.sheet.total.ap).toBe(65);
    expect(row(ev, 'Q · Cosmic Binding')!.raw).toBeCloseTo(260 + 65, 6);
  });

  it('meeps: 30 + 6 per 5 chimes + 40% AP, stored by chime count', () => {
    expect(meepCap(0)).toBe(1);
    expect(meepCap(20)).toBe(2);
    expect(meepCap(100)).toBe(9);
    expect(meepRecharge(0)).toBe(8);
    expect(meepRecharge(70)).toBe(4);
    // 20 chimes: 2 meeps stored, 7 s recharge, so 4 quick attacks get 2 meeps.
    const ev = run(input(['AA', 'AA', 'AA', 'AA'], { chimes: 20 }));
    const meep = row(ev, 'P · Meep')!;
    expect(meep.count).toBe(2);
    expect(meep.raw / meep.count).toBeCloseTo(30 + 6 * 4 + 0.4 * 65, 6);
    expect(meepDamage(100, ev.sheet)).toBeCloseTo(30 + 120 + 26, 6);
  });
});
