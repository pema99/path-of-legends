import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Ivern, max ranks, no items/runes/shards: no AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Ivern';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Ivern': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Ivern kit', () => {
  it('Rootcaller rank 5: 260 magic; Triggerseed rank 5: 150 magic and a 215 shield in eHP', () => {
    const ev = run(input(['Q', 'E']));
    expect(row(ev, 'Q · Rootcaller')!.raw).toBeCloseTo(260, 6);
    expect(row(ev, 'E · Triggerseed')!.raw).toBeCloseTo(150, 6);
    expect(ev.ehp!.shield).toBeCloseTo(215, 6);
    expect(run(input([], { eSelf: false })).ehp!.shield).toBeCloseTo(0, 6);
  });

  it('Brushmaker rank 5: attacks after casting it deal 60 bonus magic', () => {
    expect(row(run(input(['W', 'AA'])), 'W · Brushmaker')!.raw).toBeCloseTo(60, 6);
    expect(row(run(input(['AA'])), 'W · Brushmaker')).toBeUndefined();
    expect(row(run(input(['AA'], { brush: 'always' })), 'W · Brushmaker')!.raw).toBeCloseTo(60, 6);
  });

  it('Daisy rank 3: 130 per attack at 1.2 attacks/s; every third hit a 190 shockwave (3 s cooldown)', () => {
    const ev = run(input(['R'], { daisyDuration: 10 }));
    const attacks = row(ev, 'R · Daisy attacks')!;
    const smash = row(ev, 'R · Daisy Smash')!;
    expect(attacks.raw / attacks.count).toBeCloseTo(130, 6);
    expect(smash.raw / smash.count).toBeCloseTo(190, 6);
    // Summoned at 0.5 s, fights until 10.5 s: hits every 1/1.2 s, +0.625 s after each smash.
    expect(attacks.count).toBe(9);
    expect(smash.count).toBe(3);
  });
});
