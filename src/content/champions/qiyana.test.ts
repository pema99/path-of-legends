import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Qiyana, max ranks, B.F. Sword (40 bonus AD), no runes or shards. */
function input(combo: string[], opts: Record<string, unknown> = {}, startHealthPct = 100): CalcInput {
  const i = defaultInput();
  i.champion = 'Qiyana';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18, startHealthPct };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1038];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Qiyana': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Qiyana kit', () => {
  it('Edge of Ixtal rank 5: 190 + 90% bonus AD, plus Royal Privilege 83 + 25% bonus AD at level 18', () => {
    const ev = run(input(['Q']));
    const bad = bonus(ev.sheet, 'ad');
    expect(bad).toBeCloseTo(40, 6);
    expect(row(ev, 'Q · Edge of Ixtal')!.raw).toBeCloseTo(190 + 0.9 * 40, 6);
    expect(row(ev, 'Q · Royal Privilege')!.raw).toBeCloseTo(83 + 0.25 * 40, 6);
    expect(row(ev, 'Q · Terrashape')).toBeUndefined();
  });

  it('Terrain Elemental Wrath deals 60% more below 50% health and consumes the Element', () => {
    const low = run(input(['W', 'Q'], {}, 40));
    expect(row(low, 'Q · Elemental Wrath')!.raw).toBeCloseTo((190 + 36) * 1.6, 6);
    // Terrashape rank 5 bonus: 40 + 20% bonus AD magic.
    expect(row(low, 'Q · Terrashape')!.raw).toBeCloseTo(40 + 0.2 * 40, 6);
    expect(row(run(input(['W', 'Q'])), 'Q · Elemental Wrath')!.raw).toBeCloseTo(226, 6);
    // Holding the Element empowers attacks; Wrath consumes it.
    expect(row(run(input(['W', 'AA'])), 'Terrashape · on-hit')!.raw).toBeCloseTo(48, 6);
    expect(row(run(input(['W', 'Q', 'AA'])), 'Terrashape · on-hit')).toBeUndefined();
  });

  it('Royal Privilege has a per-target cooldown that gathering a new Element resets', () => {
    expect(row(run(input(['E', 'Q'])), 'Q · Royal Privilege')).toBeUndefined();
    expect(row(run(input(['E', 'W', 'Q'])), 'Q · Royal Privilege')).toBeDefined();
  });

  it('Supreme Display of Talent rank 3: 300 + 125% bonus AD + 10% max health', () => {
    const ev = run(input(['R']));
    expect(row(ev, 'R · Supreme Display of Talent')!.raw).toBeCloseTo(300 + 1.25 * 40 + 0.1 * ev.target.maxHealth, 6);
  });
});
