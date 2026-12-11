import { kits } from '.';
import { maxRank, rankIssues } from '../../model/ranks';
import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { chakramBonus, onslaughtHits } from './aphelios';

/** Level 18 Aphelios, all stat points (6/6/6), no items/runes/shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Aphelios';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 6, W: 6, E: 6, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Aphelios': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Aphelios kit', () => {
  it('stat points: +24 AD, +54% attack speed, +27 lethality at 6/6/6', () => {
    const plain = evaluate({ ...input([]), ranks: { Q: 0, W: 0, E: 0, R: 3 } }, {}).sheet;
    const s = run(input([])).sheet;
    expect(bonus(s, 'ad') - bonus(plain, 'ad')).toBeCloseTo(24, 6);
    expect(s.total.attackSpeed - plain.total.attackSpeed).toBeCloseTo(54, 6);
    expect(s.total.lethality - plain.total.lethality).toBeCloseTo(27, 6);
  });

  it('Moonshot at level 13+: 170 + 60% bonus AD; the next attack pops the mark for 15 + 15% bonus AD', () => {
    const ev = run(input(['Q', 'AA']));
    const bad = bonus(ev.sheet, 'ad');
    expect(row(ev, 'Q · Moonshot')!.raw).toBeCloseTo(170 + 0.6 * bad, 6);
    expect(row(ev, 'Calibrum · mark')!.raw).toBeCloseTo(15 + 0.15 * bad, 6);
  });

  it('Binding Eclipse needs a Gravitum slow first and deals 140 + 50% bonus AD magic damage', () => {
    const alone = run(input(['Q'], { mainWeapon: 'gravitum' }));
    expect(row(alone, 'Q · Binding Eclipse')).toBeUndefined();
    const ev = run(input(['AA', 'Q'], { mainWeapon: 'gravitum' }));
    const q = row(ev, 'Q · Binding Eclipse')!;
    expect(q.raw).toBeCloseTo(140 + 0.5 * bonus(ev.sheet, 'ad'), 6);
  });

  it('Phase swaps to the off-hand weapon, which keeps its own Q cooldown (Moonshot → Onslaught)', () => {
    const ev = run(input(['Q', 'W', 'Q']));
    expect(row(ev, 'Q · Moonshot')).toBeDefined();
    const o = row(ev, 'Q · Onslaught')!;
    const n = onslaughtHits(ev.sheet);
    expect(n).toBe(Math.floor(6 + (2 * ev.sheet.total.attackSpeed) / 100));
    expect(o.count).toBe(n);
    expect(o.raw).toBeCloseTo(n * 0.41 * ev.sheet.total.ad, 6);
  });

  it('Crescendum Moonlight Vigil grants 6 chakrams: +73.5% AD on the next attack', () => {
    expect(chakramBonus(6)).toBeCloseTo(0.735, 9);
    expect(chakramBonus(20)).toBeCloseTo(1.46, 9);
    // The first attack lands before the R attack (0.3 s after the blast); the second has 6 chakrams.
    const ev = run(input(['R', 'AA', 'AA'], { mainWeapon: 'crescendum' }));
    expect(row(ev, 'Basic Attack')!.raw).toBeCloseTo(ev.sheet.total.ad * (1 + 1.735), 6);
  });
});

describe("Aphelios stat points", () => {
  it('a stat can reach rank 6 at level 9 (points at 1, 2, 3, 5, 7, 9; wiki)', () => {
    const kit = kits.Aphelios;
    expect([1, 2, 3, 4, 5, 7, 9, 11].map((l) => maxRank(l, 'Q', kit))).toEqual([1, 2, 3, 3, 4, 5, 6, 6]);
    expect(rankIssues(9, { Q: 6, W: 2, E: 1, R: 1 }, kit)).toEqual([]);
    // Other champions: rank 5 at level 9.
    expect(maxRank(9, 'Q', kits.Annie)).toBe(5);
  });
});
