import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { umbraMultiplier } from './nocturne';

/** Level 18 Nocturne, max ranks, no items/runes/shards: no bonus AD, no crits. */
function input(combo: string[], opts: Record<string, unknown> = {}, items: number[] = []): CalcInput {
  const i = defaultInput();
  i.champion = 'Nocturne';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Nocturne': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Nocturne kit', () => {
  it('Duskbringer 225, Paranoia 400, Unspeakable Horror 260 over 4 ticks (no bonus AD / AP)', () => {
    expect(row(run(input(['Q'])), 'Q · Duskbringer')!.raw).toBeCloseTo(225, 6);
    expect(row(run(input(['R'])), 'R · Paranoia')!.raw).toBeCloseTo(400, 6);
    const e = row(run(input(['E'])), 'E · Unspeakable Horror')!;
    expect(e.count).toBe(4);
    expect(e.raw).toBeCloseTo(260, 6);
  });

  it('Umbra Blades: first attack deals 120% AD; attacks on champions cut its 12 s cooldown by 3 s', () => {
    const ev = run(input(['AA', 'AA', 'AA', 'AA', 'AA', 'AA']));
    const ad = ev.sheet.total.ad;
    const p = row(ev, 'Passive · Umbra Blades')!;
    expect(p.raw / p.count).toBeCloseTo(1.2 * ad, 6);
    // 12 s cooldown − 3 s × 4 attacks: the 6th attack is empowered again.
    expect(p.count).toBe(2);
    expect(row(ev, 'Basic Attack')!.count).toBe(4);
  });

  it('Umbra Blades crits for 110% AD × crit damage', () => {
    expect(umbraMultiplier(0, 2)).toBeCloseTo(1.2, 9);
    expect(umbraMultiplier(1, 2)).toBeCloseTo(2.2, 9);
    expect(umbraMultiplier(0.5, 2.3)).toBeCloseTo(0.6 + 0.55 * 2.3, 9);
  });

  it('Dusk Trail adds 55 AD after Duskbringer hits; Shroud of Darkness passive attack speed', () => {
    const on = run(input(['Q', 'AA', 'AA']));
    const off = run(input(['Q', 'AA', 'AA'], { onTrail: false }));
    expect(row(on, 'Basic Attack')!.raw - row(off, 'Basic Attack')!.raw).toBeCloseTo(55, 6);
    expect(on.sheet.total.attackSpeed).toBeGreaterThanOrEqual(50);
  });
});
