import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { shortFuseBase } from './ziggs';

/** Level 18 Ziggs, max ranks, Needlessly Large Rod (65 AP), no runes or shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Ziggs';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Ziggs': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Ziggs kit', () => {
  it('Bouncing Bomb and Mega Inferno Bomb at max rank with 65 AP', () => {
    const ev = run(input(['Q', 'R']));
    expect(ev.sheet.total.ap).toBe(65);
    expect(row(ev, 'Q · Bouncing Bomb')!.raw).toBeCloseTo(280 + 0.8 * 65, 6);
    expect(row(ev, 'R · Mega Inferno Bomb')!.raw).toBeCloseTo(700 + 65, 6);
    const outer = run(input(['R'], { rEpicenter: false }));
    expect(row(outer, 'R · Mega Inferno Bomb')!.raw).toBeCloseTo(0.65 * (700 + 65), 6);
  });

  it('Hexplosive Minefield: later mines deal 40%', () => {
    const ev = run(input(['E'], { eMines: 3 }));
    const mine = 190 + 0.45 * 65;
    expect(row(ev, 'E · Hexplosive Minefield')!.raw).toBeCloseTo(mine * (1 + 2 * 0.4), 6);
  });

  it('Short Fuse: 20–160 by level breakpoints, every 12 s, cut by ability casts', () => {
    expect([1, 6, 7, 12, 13, 18].map(shortFuseBase)).toEqual([20, 40, 48, 88, 100, 160]);
    const once = run(input(['AA', 'AA']));
    expect(row(once, 'P · Short Fuse')!.raw).toBeCloseTo(160 + 0.5 * 65, 6);
    // Two casts after the first fuse take 12 s off its cooldown: the third attack is empowered again.
    const twice = run(input(['AA', 'Q', 'W', 'AA']));
    expect(row(twice, 'P · Short Fuse')!.raw).toBeCloseTo(2 * (160 + 0.5 * 65), 6);
  });
});
