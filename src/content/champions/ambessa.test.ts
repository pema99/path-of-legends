import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Ambessa, max ranks, no items/runes/shards (0 bonus AD, no crit). */
function input(combo: string[], opts: Record<string, unknown> = {}, ranks = { Q: 5, W: 5, E: 5, R: 3 }): CalcInput {
  const i = defaultInput();
  i.champion = 'Ambessa';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = ranks;
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Ambessa': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Ambessa kit', () => {
  it('Cunning Sweep edge 120 + 6% max health, Sundering Slam 150 + 6% max health at rank 5', () => {
    const ev = run(input(['Q', 'Q']));
    const hp = ev.target.maxHealth;
    expect(row(ev, 'Q · Cunning Sweep')!.raw).toBeCloseTo(120 + 0.06 * hp, 6);
    expect(row(ev, 'Q · Sundering Slam')!.raw).toBeCloseTo(150 + 0.06 * hp, 6);
    const inner = run(input(['Q'], { qEdge: false }));
    expect(row(inner, 'Q · Cunning Sweep')!.raw).toBeCloseTo(0.5 * (120 + 0.06 * hp), 6);
  });

  it('Lacerate strikes twice with the dash; Repudiation 150, ×1.5 after blocking', () => {
    expect(row(run(input(['E'])), 'E · Lacerate')!.raw).toBeCloseTo(240, 6);
    expect(row(run(input(['E'], { dash: false })), 'E · Lacerate')!.raw).toBeCloseTo(120, 6);
    expect(row(run(input(['W'])), 'W · Repudiation')!.raw).toBeCloseTo(150, 6);
    expect(row(run(input(['W'], { wBlocked: true })), 'W · Repudiation')!.raw).toBeCloseTo(225, 6);
  });

  it('Medarda Maxim: each ability empowers one attack (max 3) for 25 bonus at level 18', () => {
    const ev = run(input(['E', 'W', 'AA', 'AA', 'AA']));
    const p = row(ev, 'Passive · Medarda Maxim')!;
    expect(p.count).toBe(2);
    expect(p.raw).toBeCloseTo(2 * 25, 6);
  });

  it('Public Execution: 350 physical and 30% armor penetration at rank 3', () => {
    const ev = run(input(['R']));
    expect(row(ev, 'R · Public Execution')!.raw).toBeCloseTo(350, 6);
    expect(ev.sheet.total.armorPenPct).toBeCloseTo(30, 6);
    const noR = run(input(['AA'], {}, { Q: 5, W: 5, E: 5, R: 0 }));
    expect(noR.sheet.total.armorPenPct).toBe(0);
  });
});
