import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { rMultiplier } from './kogMaw';

/** Level 18 Kog'Maw, max ranks, a Needlessly Large Rod, no runes. */
function input(combo: string[], items: number[] = [1058]): CalcInput {
  const i = defaultInput();
  i.champion = 'KogMaw';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('KogMaw kit', () => {
  it('Caustic Spittle rank 5: 260 + 90% AP, passive +25% attack speed', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Caustic Spittle')!.raw).toBeCloseTo(260 + 0.9 * ev.sheet.total.ap, 6);
    const none = evaluate({ ...input([]), ranks: { Q: 0, W: 5, E: 5, R: 3 } }, {});
    expect(ev.sheet.total.attackSpeed - none.sheet.total.attackSpeed).toBeCloseTo(25, 6);
  });

  it('Caustic Spittle shreds 32% armor and MR: a following E deals more', () => {
    const plain = row(run(input(['E'])), 'E · Void Ooze')!;
    const shred = row(run(input(['Q', 'E'])), 'E · Void Ooze')!;
    expect(shred.raw).toBeCloseTo(plain.raw, 6);
    expect(shred.total).toBeGreaterThan(plain.total);
  });

  it('Bio-Arcane Barrage rank 5: attacks deal 6% (+1.5% per 100 AP) max health on-hit', () => {
    const ev = run(input(['W', 'AA', 'AA']));
    const w = row(ev, 'W · Bio-Arcane Barrage')!;
    expect(w.count).toBe(2);
    expect(w.raw).toBeCloseTo(2 * ((6 + 0.015 * ev.sheet.total.ap) / 100) * ev.target.maxHealth, 6);
    expect(row(run(input(['AA'])), 'W · Bio-Arcane Barrage')).toBeUndefined();
  });

  it('Living Artillery rank 3: 180 + 45% AP + 75% bonus AD, up to 50% more by missing health, double below 40%', () => {
    expect(rMultiplier(1)).toBeCloseTo(1, 6);
    expect(rMultiplier(0.7)).toBeCloseTo(1.25, 4);
    expect(rMultiplier(0.4)).toBeCloseTo(1.5, 4);
    expect(rMultiplier(0.39)).toBe(2);
    const ev = run(input(['R']));
    const base = 180 + 0.45 * ev.sheet.total.ap + 0.75 * bonus(ev.sheet, 'ad');
    expect(row(ev, 'R · Living Artillery')!.raw).toBeCloseTo(base, 6);
    const low = input(['R']);
    low.enemy.startHealthPct = 30;
    expect(row(run(low), 'R · Living Artillery')!.raw).toBeCloseTo(2 * base, 6);
  });
});
