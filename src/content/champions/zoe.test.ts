import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { paddleLevelBonus, sparklesBase } from './zoe';

/** Level 18 Zoe, max ranks, Needlessly Large Rod (65 AP), no runes or shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Zoe';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Zoe': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Zoe kit', () => {
  it('level scalings follow the wiki breakpoints', () => {
    expect([1, 6, 7, 11, 12, 14, 15, 18].map(sparklesBase)).toEqual([16, 36, 42, 66, 74, 90, 100, 130]);
    expect([1, 9, 10, 13, 14, 18].map(paddleLevelBonus)).toEqual([2, 18, 21, 30, 34, 50]);
  });

  it('Paddle Star! rank 5 at level 18 with 65 AP, by redirect distance', () => {
    const min = 170 + 50 + 0.6 * 65;
    expect(row(run(input(['Q', 'Q'], { qBonus: '0' })), 'Q · Paddle Star!')!.raw).toBeCloseTo(min, 6);
    expect(row(run(input(['Q', 'Q'], { qBonus: '146.6' })), 'Q · Paddle Star!')!.raw).toBeCloseTo(min * 2.466, 6);
  });

  it('More Sparkles! empowers the next attack after a cast', () => {
    const ev = run(input(['Q', 'AA', 'AA']));
    expect(row(ev, 'P · More Sparkles!')!.raw).toBeCloseTo(130 + 0.2 * 65, 6);
  });

  it('Sleepy Trouble Bubble: the wake-up hit is dealt again as true damage', () => {
    const ev = run(input(['E', 'Q', 'R', 'AA', 'Q'], { qBonus: '146.6' }));
    expect(row(ev, 'E · Sleepy Trouble Bubble')!.raw).toBeCloseTo(230 + 0.45 * 65, 6);
    const q = row(ev, 'Q · Paddle Star!')!;
    const wake = row(ev, 'E · Wake-up')!;
    expect(wake.total).toBeCloseTo(Math.min(q.total, 230 + 0.45 * 65), 6);
  });
});
