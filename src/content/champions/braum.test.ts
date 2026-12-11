import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { concussiveDamage } from './braum';

/** Braum, max ranks, no items/runes/shards. */
function input(combo: string[], opts: Record<string, unknown> = {}, level = 18): CalcInput {
  const i = defaultInput();
  i.champion = 'Braum';
  i.level = level;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Braum': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Braum kit', () => {
  it('Winter’s Bite rank 5: 255 + 2.5% of Braum’s max health', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Winter’s Bite')!.raw).toBeCloseTo(255 + 0.025 * ev.sheet.total.health, 6);
  });

  it('Concussive Blows: 26 at level 1, 196 at 18; Q + 3 attacks stun, then attacks deal 40%', () => {
    expect(concussiveDamage(1)).toBe(26);
    expect(concussiveDamage(18)).toBe(196);
    expect(row(run(input(['Q', 'AA', 'AA'])), 'Passive · Concussive Blows stun')).toBeUndefined();
    const ev = run(input(['Q', 'AA', 'AA', 'AA', 'AA', 'AA']));
    expect(row(ev, 'Passive · Concussive Blows stun')!.raw).toBeCloseTo(196, 6);
    const on = row(ev, 'Passive · Concussive Blows on-hit')!;
    expect(on.count).toBe(2);
    expect(on.raw).toBeCloseTo(2 * 0.4 * 196, 6);
  });

  it('Glacial Fissure rank 3: 350 magic', () => {
    expect(row(run(input(['R'])), 'R · Glacial Fissure')!.raw).toBeCloseTo(350, 6);
  });

  it('Stand Behind Me and Unbreakable count in eHP', () => {
    const off = run(input([], { standBehindMe: false, unbreakable: false })).ehp!;
    const e = run(input([], { standBehindMe: false, unbreakable: true })).ehp!;
    const both = run(input([], { standBehindMe: true, unbreakable: true })).ehp!;
    expect(e.ehp).toBeCloseTo(off.ehp / (1 - 0.55), 3);
    expect(both.ehp).toBeGreaterThan(e.ehp);
  });
});
