import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Senna, max ranks, no items/runes, a fixed Mist count. */
function input(combo: string[], mist: number, opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Senna';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Senna': { mistMode: 'fixed', mist, ...opts } as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Senna kit', () => {
  it('Mist: 0.75 AD per stack, 10% crit chance per 20; crits deal 160% (80% of 200%)', () => {
    const base = run(input([], 0));
    const ev = run(input(['AA'], 200));
    expect(ev.sheet.total.ad - base.sheet.total.ad).toBeCloseTo(150, 6);
    expect(ev.sheet.total.critChance).toBeCloseTo(100, 6);
    expect(row(ev, 'Basic Attack')!.raw).toBeCloseTo(1.6 * ev.sheet.total.ad, 6);
    expect(row(ev, 'P · Relic Cannon')!.raw).toBeCloseTo(0.2 * ev.sheet.total.ad, 6);
  });

  it('Piercing Darkness rank 5: 130 + 60% bonus AD, applying on-hit; R rank 3: 550 + 115% bonus AD', () => {
    const ev = run(input(['Q', 'R'], 20));
    const bad = bonus(ev.sheet, 'ad');
    expect(bad).toBeCloseTo(15, 6);
    expect(row(ev, 'Q · Piercing Darkness')!.raw).toBeCloseTo(130 + 0.6 * bad, 6);
    expect(row(ev, 'P · Relic Cannon')!.count).toBe(1);
    expect(row(ev, 'R · Dawning Shadow')!.raw).toBeCloseTo(550 + 1.15 * bad, 6);
    // The ally shield: 200 + 1.5 per Mist.
    expect(ev.combo!.breakdown.find((b) => b.type === 'shield')!.total).toBeCloseTo(200 + 1.5 * 20, 6);
  });

  it('Weakened Soul: the first hit marks, the second deals 10% current health (level 18)', () => {
    const ev = run(input(['AA', 'AA'], 0));
    const soul = row(ev, 'P · Weakened Soul')!;
    expect(soul.count).toBe(1);
    const firstAttack = (row(ev, 'Basic Attack')!.total + row(ev, 'P · Relic Cannon')!.total) / 2;
    expect(soul.raw).toBeCloseTo(0.1 * (ev.target.maxHealth - firstAttack), 6);
  });

  it('basic attacks reduce Piercing Darkness cooldown by 1 s', () => {
    const ev = run(input(['Q', 'AA', 'AA', 'AA', 'Q'], 0));
    const qs = ev.combo!.timeline.filter((x) => x.action === 'Q').map((x) => x.t);
    expect(qs.length).toBe(2);
    expect(qs[1] - qs[0]).toBeLessThan(15 - 3 + 1e-6);
  });
});
