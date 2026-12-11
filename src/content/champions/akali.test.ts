import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { passiveBase, r2Multiplier } from './akali';

/** Level 18 Akali, max ranks, no items/runes/shards: 0 AP, 0 bonus AD. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Akali';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Akali': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Akali kit', () => {
  it('Five Point Strike rank 5: 145 + 65% AD; Shuriken Flip rank 5: 30% + 70% of 350 + 100% AD', () => {
    const ev = run(input(['Q', 'E', 'E']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'Q · Five Point Strike')!.raw).toBeCloseTo(145 + 0.65 * ad, 6);
    expect(row(ev, 'E · Shuriken Flip')!.raw).toBeCloseTo(0.3 * (350 + ad), 6);
    expect(row(ev, 'E · Shuriken Flip (recast)')!.raw).toBeCloseTo(0.7 * (350 + ad), 6);
  });

  it('Perfect Execution recast: 210 × (1 + 2.86% per 1% missing health, max ×3 at 70%)', () => {
    expect(r2Multiplier(0)).toBe(1);
    expect(r2Multiplier(0.35)).toBeCloseTo(2, 9);
    expect(r2Multiplier(0.9)).toBe(3);
    const ev = run(input(['R', 'R']));
    const r1 = row(ev, 'R · Perfect Execution')!;
    expect(r1.raw).toBeCloseTo(330, 6);
    const missing = r1.total / ev.target.maxHealth;
    expect(row(ev, 'R · Perfect Execution (recast)')!.raw).toBeCloseTo(210 * r2Multiplier(missing), 6);
  });

  it('Assassin’s Mark: 182 magic at level 18 on the attack after an ability', () => {
    expect(passiveBase(1)).toBe(35);
    expect(passiveBase(18)).toBe(182);
    expect(row(run(input(['Q', 'AA'])), 'P · Assassin’s Mark')!.raw).toBeCloseTo(182, 6);
    expect(row(run(input(['Q', 'AA'], { passiveExit: false })), 'P · Assassin’s Mark')).toBeUndefined();
  });

  it('Five Point Strike waits for energy: the 4th Q in a row needs 5 s of regeneration', () => {
    const on = run(input(['Q', 'Q', 'Q', 'Q'])).combo!;
    const off = run(input(['Q', 'Q', 'Q', 'Q'], { energy: false })).combo!;
    expect(off.duration).toBeLessThan(5);
    expect(on.duration).toBeGreaterThan(7.5);
  });
});
