import { describe, expect, it } from 'vitest';
import type { StatSheet } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { harrierCooldown } from './quinn';

/** Level 18 Quinn, max ranks, B.F. Sword (40 bonus AD), no runes or shards. */
function input(combo: string[], ranks = { Q: 5, W: 5, E: 5, R: 3 }): CalcInput {
  const i = defaultInput();
  i.champion = 'Quinn';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = ranks;
  i.items = [1038];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Quinn kit', () => {
  it('Harrier at level 18: 120 + 40% bonus AD, once per mark (7 s cooldown without crit)', () => {
    const ev = run(input(['AA', 'AA', 'AA']));
    const h = row(ev, 'Harrier')!;
    expect(h.count).toBe(1);
    expect(h.raw).toBeCloseTo(120 + 0.4 * 40, 6);
    // Blinding Assault re-marks the target.
    expect(row(run(input(['AA', 'Q', 'AA'])), 'Harrier')!.count).toBe(2);
  });

  it('Harrier cooldown: 7 s × 0.99 per 1% crit chance', () => {
    const sheet = (c: number) => ({ total: { critChance: c } }) as unknown as StatSheet;
    expect(harrierCooldown(sheet(0))).toBeCloseTo(7, 6);
    expect(harrierCooldown(sheet(100))).toBeCloseTo(2.562, 3);
  });

  it('Blinding Assault, Vault and Skystrike at max rank', () => {
    const ev = run(input(['Q', 'E', 'R']));
    expect(row(ev, 'Q · Blinding Assault')!.raw).toBeCloseTo(205 + 1.0 * 40, 6);
    expect(row(ev, 'E · Vault')!.raw).toBeCloseTo(140 + 0.2 * 40, 6);
    expect(row(ev, 'R · Skystrike')!.raw).toBeCloseTo(120 + 0.35 * 40, 6);
  });

  it('Heightened Senses: consuming Harrier speeds up the following attacks', () => {
    const at = (w: number) => {
      const ev = run(input(['AA', 'AA', 'AA'], { Q: 5, W: w, E: 5, R: 3 }));
      return ev.combo!.timeline.filter((x) => x.action === 'AA')[2].t;
    };
    expect(at(5)).toBeLessThan(at(1));
  });
});
