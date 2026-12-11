import { describe, expect, it } from 'vitest';
import { byLevel } from '../util';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Malzahar, max ranks, Needlessly Large Rod (65 AP), no runes or shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Malzahar';
  i.level = 18;
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Malzahar': opts as never };
  i.settings = { ...i.settings, dotTail: true };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Malzahar kit', () => {
  it('Call of the Void and Malefic Visions at rank 5 with 65 AP', () => {
    const ev = run(input(['Q']));
    expect(ev.sheet.total.ap).toBe(65);
    expect(row(ev, 'Q · Call of the Void')!.raw).toBeCloseTo(210 + 0.55 * 65, 6);
    const e = row(run(input(['E'])), 'E · Malefic Visions')!;
    expect(e.count).toBe(16);
    expect(e.raw).toBeCloseTo(220 + 0.8 * 65, 6);
  });

  it('Nether Grasp: beam 275 + 80% AP, Null Zone 4% + 0.5% per 100 AP max health per second for 5 s', () => {
    const ev = run(input(['R']));
    expect(row(ev, 'R · Nether Grasp')!.raw).toBeCloseTo(275 + 0.8 * 65, 6);
    const zone = row(ev, 'R · Null Zone')!;
    expect(zone.count).toBe(10);
    expect(zone.raw).toBeCloseTo((0.04 + 0.005 * 0.65) * 5 * ev.target.maxHealth, 4);
  });

  it('Call of the Void refreshes Malefic Visions', () => {
    const plain = row(run(input(['E'])), 'E · Malefic Visions')!.count;
    const refreshed = row(run(input(['E', 'Q'])), 'E · Malefic Visions')!.count;
    expect(refreshed).toBeGreaterThan(plain);
  });

  it('Void Swarm summons 1 + stacks Voidlings; other spells add stacks', () => {
    const one = row(run(input(['W'], { voidlingStacks: 0 })), 'W · Voidling attacks')!;
    const three = row(run(input(['W'], { voidlingStacks: 2 })), 'W · Voidling attacks')!;
    expect(three.count).toBeGreaterThanOrEqual(3 * one.count - 1);
    expect(one.raw / one.count).toBeCloseTo(20 + 64.5 + 0.2 * 65, 6);
    expect(byLevel(0.665, 0.891, 18)).toBeCloseTo(0.891, 9);
    const stacked = row(run(input(['E', 'Q', 'W'], { voidlingStacks: 0 })), 'W · Voidling attacks')!;
    expect(stacked.count).toBe(three.count);
  });
});
