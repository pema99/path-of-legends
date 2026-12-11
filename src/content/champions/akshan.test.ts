import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { eShot, rBullet, rMissingMultiplier } from './akshan';

/** Level 18 Akshan, max ranks, no items/runes/shards: 0 AP, 0 bonus AD, no crit. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Akshan';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Akshan': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Akshan kit', () => {
  it('Avengerang rank 5: 165 (+70% bonus AD) out and back', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Avengerang')!.raw).toBeCloseTo(165, 6);
    expect(row(ev, 'Q · Avengerang (return)')!.raw).toBeCloseTo(165, 6);
  });

  it('Dirty Fighting: second shot for 50% AD; every third hit deals 150 magic at level 18', () => {
    const one = run(input(['AA']));
    expect(row(one, 'P · Second shot')!.raw).toBeCloseTo(0.5 * one.sheet.total.ad, 6);
    expect(row(one, 'P · Dirty Fighting')).toBeUndefined();
    // Attack 1 (2 hits), attack 2's first shot is the third hit.
    const two = row(run(input(['AA', 'AA'])), 'P · Dirty Fighting')!;
    expect(two.count).toBe(1);
    expect(two.raw).toBeCloseTo(150, 6);
  });

  it('Heroic Swing rank 5: (48 + 25% AD) × (1 + 30% bonus AS) per shot, 4 swing shots + the jump', () => {
    const ev = run(input(['E', 'E']));
    const shot = eShot(5, ev.sheet);
    expect(shot).toBeCloseTo((48 + 0.25 * ev.sheet.total.ad) * (1 + (0.3 * ev.sheet.total.attackSpeed) / 100), 9);
    expect(row(ev, 'E · Heroic Swing')!.raw).toBeCloseTo(4 * shot, 6);
    expect(row(ev, 'E · Heroic Swing (jump)')!.raw).toBeCloseTo(shot, 6);
  });

  it('Comeuppance rank 3: 7 bullets of 45 + 15% AD, up to ×3 by missing health', () => {
    expect(rMissingMultiplier(0.5)).toBe(2);
    expect(rMissingMultiplier(1)).toBe(3);
    const ev = run(input(['R']));
    const r = row(ev, 'R · Comeuppance')!;
    const b = rBullet(3, ev.sheet);
    expect(b).toBeCloseTo(45 + 0.15 * ev.sheet.total.ad, 9);
    expect(r.count).toBe(7);
    expect(r.raw).toBeGreaterThan(7 * b);
    expect(r.raw).toBeLessThan(7 * 3 * b);
  });

  it('Dirty Fighting shield: once per 2 s + 4 s cooldown at level 18', () => {
    // Four attacks = 8 hits: two procs 0.4 s apart, one shield.
    const ev = run(input(['AA', 'AA', 'AA', 'AA']));
    expect(row(ev, 'P · Dirty Fighting')!.count).toBe(2);
    expect(ev.combo!.breakdown.find((b) => b.type === 'shield')!.count).toBe(1);
  });
});
