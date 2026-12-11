import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Maokai, max ranks, Needlessly Large Rod (65 AP) + Giant's Belt, no runes or shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Maokai';
  i.level = 18;
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058, 1011];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Maokai': opts as never };
  i.settings = { ...i.settings, dotTail: true };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Maokai kit', () => {
  it('Sap Magic: the next attack heals 12.8% max health at level 18, only below 95% health', () => {
    const heals = (pct: number, combo: string[]) => {
      const i = input(combo);
      i.settings = { selfHealthPct: pct };
      const ev = run(i);
      return { ev, rows: ev.combo!.breakdown.filter((b) => b.type === 'heal') };
    };
    const { ev, rows } = heals(50, ['AA', 'AA']);
    expect(rows.map((b) => b.count)).toEqual([1]);
    expect(rows[0].total).toBeCloseTo(0.128 * ev.sheet.total.health, 6);
    expect(heals(100, ['AA']).rows).toEqual([]);
  });


  it('Bramble Smash rank 5: 255 + 50% AP + 4.5% target max health', () => {
    const ev = run(input(['Q']));
    expect(ev.sheet.total.ap).toBe(65);
    expect(row(ev, 'Q · Bramble Smash')!.raw).toBeCloseTo(255 + 0.5 * 65 + 0.045 * ev.target.maxHealth, 6);
  });

  it('Twisted Advance and Nature’s Grasp at max rank', () => {
    const ev = run(input(['W', 'R']));
    expect(row(ev, 'W · Twisted Advance')!.raw).toBeCloseTo(160 + 0.4 * 65, 6);
    expect(row(ev, 'R · Nature’s Grasp')!.raw).toBeCloseTo(300 + 0.75 * 65, 6);
  });

  it('Sapling Toss: normal 150 + 25% AP + 5% bonus HP; in brush double, in three hits', () => {
    const ev = run(input(['E']));
    const bonusHp = bonus(ev.sheet, 'health');
    expect(bonusHp).toBeGreaterThan(0);
    expect(row(ev, 'E · Sapling Toss')!.raw).toBeCloseTo(150 + 0.25 * 65 + 0.05 * bonusHp, 6);
    const emp = row(run(input(['E'], { sapling: 'brush' })), 'E · Sapling Toss (empowered)')!;
    expect(emp.count).toBe(3);
    expect(emp.raw).toBeCloseTo(300 + 0.5 * 65 + 0.1 * bonusHp, 6);
  });
});
