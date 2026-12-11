import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { packmateCap, packmateDamage } from './naafiri';

/** Level 18 Naafiri, max ranks, no items/runes: 0 bonus AD. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Naafiri';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Naafiri': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Naafiri kit', () => {
  it('Hounds’ Pursuit rank 3: 275 physical, each of 5 Packmates 10% of it', () => {
    const ev = run(input(['R']));
    expect(packmateCap(18)).toBe(5);
    expect(row(ev, 'R · Hounds’ Pursuit')!.raw).toBeCloseTo(275, 6);
    expect(row(ev, 'R · Packmates')!.raw).toBeCloseTo(5 * 27.5, 6);
    expect(row(run(input(['R'], { packmates: '0' })), 'R · Packmates')).toBeUndefined();
  });

  it('Darkin Daggers rank 5: 55 + 135 bleed; the second dagger consumes the bleed for 80–160 more', () => {
    const one = run(input(['Q']));
    expect(row(one, 'Q · Darkin Daggers')!.raw).toBeCloseTo(55, 6);
    expect(row(one, 'Q · Bleed')!.raw).toBeCloseTo(135, 6);
    const two = run(input(['Q', 'Q']));
    expect(row(two, 'Q · Bleed')!.raw).toBeCloseTo(135, 6); // ticks so far + the rest at once
    const bonus = row(two, 'Q · Darkin Daggers (bleeding)')!.raw;
    expect(bonus).toBeGreaterThan(80);
    expect(bonus).toBeLessThan(160);
    // The second dagger waits until 0.5 s after the first: Naafiri is locked out until 0.75 s.
    const after = run(input(['Q', 'Q', 'AA'])).combo!.timeline.find((x) => x.action === 'AA')!;
    expect(after.t).toBeGreaterThanOrEqual(0.75 - 1e-9);
  });

  it('The Call of the Pack: +22% AD; Packmates attack for 20 each at 18', () => {
    const ev = run(input(['W', 'AA']));
    expect(row(ev, 'Basic Attack')!.raw).toBeCloseTo(1.22 * ev.sheet.total.ad, 6);
    expect(packmateDamage(ev.sheet)).toBeCloseTo(20, 6);
    const p = row(run(input(['AA', 'AA'])), 'Passive · Packmates')!;
    expect(p.raw / p.count).toBeCloseTo(5 * 20, 6);
  });
});
