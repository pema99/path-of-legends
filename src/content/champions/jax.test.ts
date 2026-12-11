import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { passiveAsPerStack } from './jax';

/** Level 18 Jax, max ranks, no items/runes/shards (no bonus AD, no AP, no crits). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Jax';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Jax': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Jax kit', () => {
  it('Leap Strike 225 (+100% bonus AD) consumes Empower (190 + 60% AP)', () => {
    const ev = run(input(['W', 'Q']));
    expect(row(ev, 'Q · Leap Strike')!.raw).toBeCloseTo(225 + ev.sheet.total.ad - ev.sheet.base.ad, 6);
    const w = row(ev, 'W · Empower')!;
    expect(w.count).toBe(1);
    expect(w.raw).toBeCloseTo(190, 6);
  });

  it('Grandmaster-at-Arms: every 3rd attack 185 magic, every 2nd while active', () => {
    const three = row(run(input(['AA', 'AA', 'AA'])), 'R · Grandmaster-at-Arms')!;
    expect(three.count).toBe(1);
    expect(three.raw).toBeCloseTo(185, 6);
    expect(row(run(input(['AA', 'AA'])), 'R · Grandmaster-at-Arms')).toBeUndefined();
    const active = run(input(['R', 'AA', 'AA', 'AA', 'AA']));
    expect(row(active, 'R · Grandmaster-at-Arms')!.count).toBe(2);
    expect(row(active, 'R · Grandmaster-at-Arms active')!.raw).toBeCloseTo(250, 6);
  });

  it('Counter Strike: 160 + 4% max health, +20% per dodge (max +100%), recast goes off 1 s in at the earliest', () => {
    const ev = run(input(['E', 'E']));
    const e = row(ev, 'E · Counter Strike')!;
    expect(e.count).toBe(1);
    expect(e.raw).toBeCloseTo(160 + 0.04 * ev.target.maxHealth, 6);
    expect(ev.combo!.timeline.filter((x) => x.action === 'E').length).toBe(2);
    const dodged = row(run(input(['E', 'E'], { eDodges: 5 })), 'E · Counter Strike')!;
    expect(dodged.raw).toBeCloseTo(2 * e.raw, 6);
  });

  it('Relentless Assault: 12.5% attack speed per stack at 18; R resists in eHP', () => {
    expect(passiveAsPerStack(1)).toBe(5);
    expect(passiveAsPerStack(18)).toBe(12.5);
    const on = run(input([])).ehp!;
    const off = run(input([], { rResists: false })).ehp!;
    expect(on.ehp).toBeGreaterThan(off.ehp);
  });
});
