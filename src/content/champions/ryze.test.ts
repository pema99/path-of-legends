import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Ryze, max ranks, no items/runes/shards: no AP, no bonus mana. */
function input(combo: string[], items: number[] = []): CalcInput {
  const i = defaultInput();
  i.champion = 'Ryze';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Ryze kit', () => {
  it('rank 5 damage: Overload 155, Rune Prison 180, Spell Flux 180', () => {
    expect(row(run(input(['Q'])), 'Q · Overload')!.raw).toBeCloseTo(155, 6);
    expect(row(run(input(['W'])), 'W · Rune Prison')!.raw).toBeCloseTo(180, 6);
    expect(row(run(input(['E'])), 'E · Spell Flux')!.raw).toBeCloseTo(180, 6);
  });

  it('Overload on a Fluxed target: +100% at Realm Warp rank 3, consuming Flux', () => {
    const ev = run(input(['E', 'Q', 'Q']));
    expect(row(ev, 'Q · Overload (Flux)')!.raw).toBeCloseTo(310, 6);
    expect(row(ev, 'Q · Overload (Flux)')!.count).toBe(1);
    expect(row(ev, 'Q · Overload')!.count).toBe(1); // Flux was consumed by the first
    const r1 = input(['E', 'Q']);
    r1.ranks = { Q: 5, W: 5, E: 5, R: 0 };
    expect(row(run(r1), 'Q · Overload (Flux)')!.raw).toBeCloseTo(155 * 1.1, 6);
  });

  it('Rune Prison and Spell Flux reset Overload’s cooldown', () => {
    const t = run(input(['Q', 'E', 'Q', 'W', 'Q'])).combo!.timeline.filter((x) => x.action === 'Q').map((x) => x.t);
    expect(t).toHaveLength(3);
    expect(t[2]).toBeLessThan(2);
  });

  it('Arcane Mastery: maximum mana +10% per 100 AP, scaling the bonus-mana ratios', () => {
    const ev = run(input(['Q'], [1058]));
    const s = ev.sheet;
    expect(s.total.ap).toBeGreaterThan(0);
    expect(s.total.mana).toBeCloseTo(s.base.mana * (1 + 0.001 * s.total.ap), 6);
    expect(row(ev, 'Q · Overload')!.raw).toBeCloseTo(155 + 0.6 * s.total.ap + 0.02 * (s.total.mana - s.base.mana), 6);
  });
});
