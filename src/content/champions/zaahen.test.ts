import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { determinationMult } from './zaahen';

/** Level 18 Zaahen, max ranks, no items/runes/shards: no bonus AD (until stacks), nothing crits. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Zaahen';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Zaahen': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Zaahen kit', () => {
  it('Determination: 1.5% → 2.8% AD per stack by level, doubled at 12 stacks', () => {
    expect(determinationMult(1, 1)).toBeCloseTo(1.015, 9);
    expect(determinationMult(18, 11)).toBeCloseTo(1 + 0.028 * 11, 9);
    expect(determinationMult(18, 12)).toBeCloseTo(1 + 0.028 * 24, 9);
  });

  it('The Darkin Glaive rank 5: two strikes of 50% AD + 37.5 (+20% bonus AD), the second after 2 stacks', () => {
    const ev = run(input(['Q', 'AA']));
    const ad = ev.sheet.total.ad;
    const q = row(ev, 'Q · The Darkin Glaive')!;
    expect(q.count).toBe(2);
    // Determination is bonus AD, so the second strike also gains 20% of it.
    const ad2 = ad * determinationMult(18, 2);
    expect(q.raw).toBeCloseTo(0.5 * ad + 37.5 + 0.5 * ad2 + 37.5 + 0.2 * (ad2 - ad), 6);
    expect(row(ev, 'Basic Attack')).toBeUndefined();
  });

  it('Aureate Rush rank 5: 120 physical, outer edge 180 + 6% max health magic', () => {
    const ev = run(input(['E']));
    expect(row(ev, 'E · Aureate Rush')!.raw).toBeCloseTo(180, 6);
    expect(row(ev, 'E · Aureate Rush (edge)')!.raw).toBeCloseTo(0.06 * ev.target.maxHealth, 6);
    const inner = run(input(['E'], { eSweetSpot: false }));
    expect(row(inner, 'E · Aureate Rush')!.raw).toBeCloseTo(120, 6);
    expect(row(inner, 'E · Aureate Rush (edge)')).toBeUndefined();
  });

  it('Grim Deliverance rank 3: 550 physical and 30% armor penetration', () => {
    const ev = run(input(['R']));
    expect(row(ev, 'R · Grim Deliverance')!.raw).toBeCloseTo(550, 6);
    expect(ev.sheet.total.armorPenPct).toBeCloseTo(30, 6);
  });

  it('heals: the Glaive attack 9% max health, Grim Deliverance 33% of its damage number', () => {
    const heal = (combo: string[]) => {
      const ev = run(input(combo));
      return { ev, rows: ev.combo!.breakdown.filter((b) => b.type === 'heal') };
    };
    const q = heal(['Q', 'AA']);
    expect(q.rows.map((b) => b.count)).toEqual([1]);
    expect(q.rows[0].total).toBeCloseTo(0.09 * q.ev.sheet.total.health, 6);
    expect(heal(['Q']).rows[0].total).toBeCloseTo(0.09 * q.ev.sheet.total.health, 6);
    expect(heal(['R']).rows[0].total).toBeCloseTo(0.33 * 550, 6);
  });
});
