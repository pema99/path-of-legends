import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { eternalHunger } from './warwick';

/** Level 18 Warwick, max ranks, no items/runes/shards (0 AP, 0 bonus AD/health). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Warwick';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Warwick': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');
const at = (ev: ReturnType<typeof run>, n: number, action = 'AA') => ev.combo!.timeline.filter((x) => x.action === action)[n]!.t;

describe('Warwick kit', () => {
  it('Eternal Hunger: 55 magic on-hit at 18; Jaws of the Beast rank 5: 10% max health + 120% AD, applies on-hit', () => {
    const ev = run(input(['Q']));
    expect(eternalHunger(ev.sheet)).toBeCloseTo(55, 6);
    expect(row(ev, 'Q · Jaws of the Beast')!.raw).toBeCloseTo(0.1 * ev.target.maxHealth + 1.2 * ev.sheet.total.ad, 6);
    expect(row(ev, 'Passive · Eternal Hunger')!.raw).toBeCloseTo(55, 6);
  });

  it('Infinite Duress rank 3: 525 magic in 6 ticks, on-hit 3 times', () => {
    const ev = run(input(['R']));
    const r = row(ev, 'R · Infinite Duress')!;
    expect(r.count).toBe(6);
    expect(r.raw).toBeCloseTo(525, 6);
    expect(row(ev, 'Passive · Eternal Hunger')!.count).toBe(3);
  });

  it('Blood Hunt: attack speed below 50% health, doubled below 25%, or after the active', () => {
    const gap = (startHealthPct: number, combo = ['AA', 'AA', 'AA']) => {
      const i = input(combo);
      i.enemy = { ...i.enemy, startHealthPct };
      const ev = run(i);
      return at(ev, 2) - at(ev, 1);
    };
    const full = gap(100);
    const half = gap(40);
    const low = gap(20);
    expect(half).toBeLessThan(full);
    expect(low).toBeLessThan(half);
    expect(gap(100, ['W', 'AA', 'AA', 'AA'])).toBeCloseTo(half, 6);
  });

  it('Primal Howl rank 5: 55% damage reduction in eHP', () => {
    const off = run(input([], { eDR: false })).ehp!;
    const on = run(input([])).ehp!;
    expect(on.ehp).toBeCloseTo(off.ehp / (1 - 0.55), 3);
  });
});
