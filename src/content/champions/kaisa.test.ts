import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { chargeTime, evolutions } from './kaisa';

function input(level = 18, items: number[] = []): CalcInput {
  const i = defaultInput();
  return {
    ...i,
    champion: 'Kaisa',
    level,
    ranks: { Q: 5, W: 5, E: 5, R: 3 },
    items,
    runes: { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] },
    enemy: { ...i.enemy, level },
    options: {},
  };
}
const combo = (i: CalcInput, actions: string[]) => {
  i.scenario.combo = actions as never;
  return evaluate(i, { combo: true });
};
const rows = (r: ReturnType<typeof combo>, source: string) => r.combo!.breakdown.filter((b) => b.source === source);
const raw = (r: ReturnType<typeof combo>, source: string) => rows(r, source).reduce((a, b) => a + b.raw, 0);

describe("Kai'Sa kit", () => {
  it('Icathian Rain rank 5 on an isolated target: 95 × (1 + 5 × 25%) = 213.75, 12 missiles when evolved', () => {
    // Level 18, no items: no bonus AD or AP, not evolved (44.2 AD from levels).
    const r = combo(input(), ['Q']);
    expect(raw(r, 'Q · Icathian Rain')).toBeCloseTo(213.75, 6);
    expect(rows(r, 'Q · Icathian Rain')[0].count).toBe(6);

    // Infinity Edge + level growth ≥ 100 AD: 12 missiles, 1 + 11 × 25% = 3.75 missiles' worth.
    const evo = combo(input(18, [3031]), ['Q']);
    expect(evolutions(evo.sheet).Q).toBe(true);
    expect(rows(evo, 'Q · Icathian Rain')[0].count).toBe(12);
    expect(raw(evo, 'Q · Icathian Rain')).toBeCloseTo(3.75 * (95 + 0.55 * bonus(evo.sheet, 'ad')), 6);
  });

  it('Void Seeker rank 5: 130 (+130% AD)(+45% AP) magic', () => {
    const r = combo(input(18, [3089]), ['W']); // Rabadon's: evolved W
    const s = r.sheet.total;
    expect(raw(r, 'W · Void Seeker')).toBeCloseTo(130 + 1.3 * s.ad + 0.45 * s.ap, 6);
    expect(evolutions(r.sheet).W).toBe(true);
  });

  it('Caustic Wounds grows per Plasma stack and the 5th stack detonates for 15% missing health', () => {
    // Level 18, 0 AP: 30 + 8 per stack before the hit → 30 + 38 + 46 + 54 + 62.
    const r = combo(input(), ['AA', 'AA', 'AA', 'AA', 'AA']);
    expect(raw(r, 'Passive · Caustic Wounds')).toBeCloseTo(230, 6);
    expect(rows(r, 'Passive · Plasma detonation')[0].count).toBe(1);
    // 3 attacks + Void Seeker (2 stacks) also detonate.
    expect(rows(combo(input(), ['AA', 'AA', 'AA', 'W']), 'Passive · Plasma detonation')[0].count).toBe(1);
    expect(rows(combo(input(), ['AA', 'AA', 'W']), 'Passive · Plasma detonation')).toHaveLength(0);
  });

  it('Supercharge charge time: 1.2 s / (1 + bonus AS), at least 0.6 s; evolves at 100% AS', () => {
    const sheet = combo(input(1), []).sheet;
    const at = (as: number) => ({ ...sheet, total: { ...sheet.total, attackSpeed: as } });
    expect(chargeTime(at(0))).toBeCloseTo(1.2, 9);
    expect(chargeTime(at(50))).toBeCloseTo(0.8, 9);
    expect(chargeTime(at(150))).toBeCloseTo(0.6, 9);
    expect(evolutions(at(99)).E).toBe(false);
    expect(evolutions(at(100)).E).toBe(true);
  });
});
