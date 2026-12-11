import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Pantheon, max ranks, no items/runes: nothing crits. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Pantheon';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Pantheon': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Pantheon kit', () => {
  it('Comet Spear rank 5: 190 + 115% bonus AD; Mortal Will adds 240 + 115% bonus AD at level 18', () => {
    const plain = run(input(['Q'], { startStacked: false }));
    const bad = bonus(plain.sheet, 'ad');
    expect(row(plain, 'Q · Comet Spear')!.raw).toBeCloseTo(190 + 1.15 * bad, 6);
    const emp = run(input(['Q'], { startStacked: true }));
    expect(row(emp, 'Q · Comet Spear')!.raw).toBeCloseTo(190 + 240 + 2.3 * bad, 6);
    // Below 20% health: 455 + 230% bonus AD.
    const low = input(['Q'], { startStacked: false });
    low.enemy = { ...low.enemy, startHealthPct: 15 };
    expect(row(run(low), 'Q · Comet Spear')!.raw).toBeCloseTo(455 + 2.3 * bad, 6);
  });

  it('Shield Vault rank 5: 8% max health; empowered, the next attack strikes 3 × 55% AD', () => {
    const ev = run(input(['W', 'AA'], { startStacked: true }));
    expect(row(ev, 'W · Shield Vault')!.raw).toBeCloseTo(0.08 * ev.target.maxHealth, 6);
    const strikes = row(ev, 'W · Shield Vault (empowered)')!;
    expect(strikes.count).toBe(3);
    expect(strikes.raw).toBeCloseTo(3 * 0.55 * ev.sheet.total.ad, 6);
    expect(row(ev, 'Basic Attack')).toBeUndefined();
    expect(row(run(input(['W', 'AA'], { startStacked: false })), 'W · Shield Vault (empowered)')).toBeUndefined();
  });

  it('Mortal Will: 5 attacks or casts empower the next basic ability', () => {
    const ev = run(input(['AA', 'AA', 'AA', 'AA', 'AA', 'Q'], { startStacked: false }));
    expect(row(ev, 'Q · Comet Spear')!.raw).toBeCloseTo(190 + 240 + 2.3 * bonus(ev.sheet, 'ad'), 6);
    const four = run(input(['AA', 'AA', 'AA', 'AA', 'Q'], { startStacked: false }));
    expect(row(four, 'Q · Comet Spear')!.raw).toBeCloseTo(190 + 1.15 * bonus(four.sheet, 'ad'), 6);
  });

  it('Grand Starfall rank 3: 30% armor penetration; 700 (+100% AP) magic, halved at the edge', () => {
    const ev = run(input(['R']));
    expect(ev.sheet.total.armorPenPct).toBeCloseTo(30, 6);
    expect(row(ev, 'R · Grand Starfall')!.raw).toBeCloseTo(350, 6);
    expect(row(run(input(['R'], { rCenter: true })), 'R · Grand Starfall')!.raw).toBeCloseTo(700, 6);
  });
});
