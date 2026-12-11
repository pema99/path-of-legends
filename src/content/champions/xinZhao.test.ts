import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { eAttackSpeed } from './xinZhao';

/** Level 18 Xin Zhao, max ranks, no items/runes: no bonus AD, no AP, no crit. */
function input(combo: string[]): CalcInput {
  const i = defaultInput();
  i.champion = 'XinZhao';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('XinZhao kit', () => {
  it('Three Talon Strike rank 5: three attacks with +75 (+45% bonus AD), cooldowns −1 s each', () => {
    const ev = run(input(['Q', 'AA', 'AA', 'AA', 'AA']));
    const ad = ev.sheet.total.ad;
    const q = row(ev, 'Q · Three Talon Strike')!;
    expect(q.count).toBe(3);
    expect(q.raw).toBeCloseTo(3 * (ad + 75), 6);
    expect(row(ev, 'Basic Attack')!.count).toBe(1);
  });

  it('Determination: every third attack deals 60% AD at level 18; W adds two stacks', () => {
    const ev = run(input(['AA', 'AA', 'AA']));
    const p = row(ev, 'Passive · Determination')!;
    expect(p.count).toBe(1);
    expect(p.raw).toBeCloseTo(0.6 * ev.sheet.total.ad, 6);
    // W's first slash and thrust are two stacks: the next attack procs.
    expect(row(run(input(['W', 'AA'])), 'Passive · Determination')!.count).toBe(1);
  });

  it('Wind Becomes Lightning rank 5: 70 (+30% AD) slashes and 190 (+90% AD) thrust', () => {
    const ev = run(input(['W']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'W · Slash')!.raw).toBeCloseTo(70 + 0.3 * ad, 6);
    expect(row(ev, 'W · Thrust')!.raw).toBeCloseTo(190 + 0.9 * ad, 6);
  });

  it('Crescent Guard rank 3: 275 + 15% current health; Audacious Charge attack speed', () => {
    const ev = run(input(['R']));
    expect(row(ev, 'R · Crescent Guard')!.raw).toBeCloseTo(275 + 0.15 * ev.target.maxHealth, 6);
    expect(eAttackSpeed(5, ev.sheet)).toBeCloseTo(70 + ev.sheet.total.attackSpeed / 4, 6);
  });
});
