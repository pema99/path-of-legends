import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Taric, max ranks, no items/runes/shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Taric';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Taric': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');
const at = (ev: ReturnType<typeof run>, action: string, n = 0) => ev.combo!.timeline.filter((x) => x.action === action)[n]?.t;

describe('Taric kit', () => {
  it('Bastion passive: +10% armor at rank 5; Dazzle rank 5: 250 (+50% bonus armor)', () => {
    const ev = run(input(['E']));
    const bonusArmor = ev.sheet.total.armor - ev.sheet.base.armor;
    expect(bonusArmor).toBeCloseTo(0.1 * ev.sheet.base.armor, 6);
    expect(row(ev, 'E · Dazzle')!.raw).toBeCloseTo(250 + 0.5 * bonusArmor, 6);
  });

  it('Bravado: the 2 attacks after a spell deal 93 (+15% bonus armor) magic at level 18', () => {
    const ev = run(input(['E', 'AA', 'AA', 'AA']));
    const bonusArmor = ev.sheet.total.armor - ev.sheet.base.armor;
    const b = row(ev, 'Passive · Bravado')!;
    expect(b.count).toBe(2);
    expect(b.raw).toBeCloseTo(2 * (93 + 0.15 * bonusArmor), 6);
  });

  it('Bravado attacks are faster and cut basic cooldowns by 1 s each (no haste)', () => {
    const ev = run(input(['E', 'AA', 'AA', 'E']));
    expect(at(ev, 'E', 1)).toBeCloseTo(12 - 2, 3);
    const plain = run(input(['AA', 'AA']));
    const fast = run(input(['W', 'AA', 'AA']));
    expect(at(fast, 'AA', 1)! - at(fast, 'AA', 0)!).toBeLessThan(at(plain, 'AA', 1)! - at(plain, 'AA', 0)! - 0.1);
  });
});
