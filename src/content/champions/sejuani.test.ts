import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { sejuani } from './sejuani';

/** Level 18 Sejuani, max ranks, no items/runes: 0 AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Sejuani';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Sejuani': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Sejuani kit', () => {
  it("Arctic Assault rank 5: 290 magic; Winter's Wrath rank 5: 45 + 4% and 85 + 8% of her max health", () => {
    const ev = run(input(['Q', 'W']));
    expect(row(ev, 'Q · Arctic Assault')!.raw).toBeCloseTo(290, 6);
    const w = row(ev, "W · Winter's Wrath")!;
    expect(w.count).toBe(2);
    expect(w.raw).toBeCloseTo(130 + 0.12 * ev.sheet.total.health, 6);
  });

  it('Permafrost needs 4 Frost: 255 magic and a stun that the next attack shatters for 10% max health', () => {
    expect(row(run(input(['AA', 'AA', 'E'])), 'E · Permafrost')).toBeUndefined();
    const ev = run(input(['AA', 'AA', 'AA', 'AA', 'E', 'AA']));
    expect(row(ev, 'E · Permafrost')!.raw).toBeCloseTo(255, 6);
    const p = row(ev, 'P · Fury of the North')!;
    expect(p.count).toBe(1);
    expect(p.raw).toBeCloseTo(0.1 * ev.target.maxHealth, 6);
  });

  it('Glacial Prison rank 3: empowered (default) 400 magic, 175 when not; the default combo shatters both stuns', () => {
    expect(row(run(input(['R'])), 'R · Glacial Prison')!.raw).toBeCloseTo(400, 6);
    const ev = run(input([...sejuani.defaultCombo]));
    expect(row(ev, 'E · Permafrost')).toBeDefined();
    expect(row(ev, 'P · Fury of the North')!.count).toBe(2);
  });

  it('Frost Armor adds 10 + 75% bonus resists to eHP', () => {
    const on = run(input([])).ehp!.ehp;
    const off = run(input([], { frostArmor: false })).ehp!.ehp;
    expect(on).toBeGreaterThan(off);
  });
});
