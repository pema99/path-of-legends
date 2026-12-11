import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { bonusMoveSpeed } from './janna';

/** Level 18 Janna, max ranks, no items/runes/shards: no AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Janna';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Janna': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Janna kit', () => {
  it('Zephyr rank 5: 175 + 30% bonus move speed (10% from its passive)', () => {
    const ev = run(input(['W', 'AA']));
    const bms = bonusMoveSpeed(ev.sheet);
    expect(bms).toBeCloseTo(0.1 * ev.sheet.base.moveSpeed, 6);
    expect(row(ev, 'W · Zephyr')!.raw).toBeCloseTo(175 + 0.3 * bms, 6);
    expect(row(ev, 'P · Tailwind')!.raw).toBeCloseTo(0.3 * bms, 6);
  });

  it('Howling Gale rank 5: 195 uncharged, 285 after 3 s', () => {
    expect(row(run(input(['Q'])), 'Q · Howling Gale')!.raw).toBeCloseTo(195, 6);
    expect(row(run(input(['Q'], { qCharge: 3 })), 'Q · Howling Gale')!.raw).toBeCloseTo(285, 6);
  });

  it('Eye of the Storm on herself: +30 AD on attacks and a 240 shield', () => {
    const ev = run(input(['E', 'AA']));
    const plain = run(input(['AA']));
    expect(row(ev, 'Basic Attack')!.raw - row(plain, 'Basic Attack')!.raw).toBeCloseTo(30, 6);
    expect(ev.ehp!.shield).toBeCloseTo(240, 6);
    expect(run(input([], { eSelf: false })).ehp!.shield).toBeCloseTo(0, 6);
  });
});
