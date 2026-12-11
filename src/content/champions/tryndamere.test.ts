import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { bloodlustAD } from './tryndamere';

/** Level 18 Tryndamere, max ranks, no items/runes/shards. */
function input(combo: string[], opts: Record<string, unknown> = {}, selfHealthPct = 100): CalcInput {
  const i = defaultInput();
  i.champion = 'Tryndamere';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Tryndamere': opts as never };
  i.settings = { ...i.settings, selfHealthPct };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Tryndamere kit', () => {
  it('Spinning Slash rank 5: 240 + 100% bonus AD + 80% AP (no bonus AD: 240)', () => {
    expect(row(run(input(['E'])), 'E · Spinning Slash')!.raw).toBeCloseTo(240, 6);
  });

  it('Battle Fury: 0.5% crit chance per Fury', () => {
    expect(run(input([], { fury: 0 })).sheet.total.critChance).toBeCloseTo(0, 6);
    expect(run(input([], { fury: 100 })).sheet.total.critChance).toBeCloseTo(50, 6);
  });

  it('Bloodlust: 80 AD at 10% health, 0.89 per 1% missing health', () => {
    expect(bloodlustAD(5, 10)).toBeCloseTo(80, 9);
    expect(bloodlustAD(5, 55)).toBeCloseTo(40, 9);
    const full = run(input([])).sheet.total.ad;
    expect(run(input([], {}, 10)).sheet.total.ad - full).toBeCloseTo(80, 6);
  });

  it('Fury builds from attacks and Undying Rage, raising crit damage; Bloodlust spends it', () => {
    const a = (combo: string[]) => row(run(input(combo, { fury: 0 })), 'Basic Attack')!;
    const first = a(['AA']).raw;
    const many = a(new Array(10).fill('AA'));
    expect(many.raw / many.count).toBeGreaterThan(first);
    const afterR = a(['R', 'AA']).raw;
    // Undying Rage rank 3: +100 Fury = 50% crit, x1.5 expected at 200% crit damage.
    expect(afterR).toBeCloseTo(first * 1.5, 6);
    expect(a(['R', 'Q', 'AA']).raw).toBeCloseTo(first, 6);
  });
});
