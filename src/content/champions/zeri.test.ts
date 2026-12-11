import { describe, expect, it } from 'vitest';
import { attacksPerSecond } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { excessAsAd, zeri } from './zeri';

/** Level 18 Zeri, max ranks, no runes or shards. */
function input(combo: string[], items: number[] = [], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Zeri';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Zeri': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Zeri kit', () => {
  it('Burst Fire rank 5 with a B. F. Sword: 38 + 110% AD physical', () => {
    const ev = run(input(['Q'], [1038]));
    const ad = ev.sheet.total.ad;
    expect(ad).toBeCloseTo(56 + 2 * 17 + 40, 6);
    expect(row(ev, 'Q · Burst Fire')!.raw).toBeCloseTo(38 + 1.1 * ad, 6);
  });

  it('charged zap at level 18: 160 + 11% max health; the next one is uncharged', () => {
    const ev = run(input(['AA', 'AA']));
    expect(row(ev, 'P · Living Battery (charged)')!.raw).toBeCloseTo(160 + 0.11 * ev.target.maxHealth, 6);
    expect(row(ev, 'P · Living Battery')!.raw).toBeCloseTo(25, 6);
    expect(row(ev, 'Basic Attack')).toBeUndefined();
  });

  it('attack speed caps at 1.5; 60% of the excess bonus attack speed becomes AD', () => {
    const ev = run(input(['Q'], [3006, 3006, 3006, 3006, 3006, 3006]));
    const s = ev.sheet;
    expect(attacksPerSecond(s)).toBeCloseTo(1.5, 9);
    const excess = s.total.attackSpeed - ((1.5 - 0.658) / 0.625) * 100;
    expect(excess).toBeGreaterThan(0);
    expect(s.total.ad - s.base.ad).toBeCloseTo(0.6 * excess, 6);
    expect(zeri.abilities.Q.cooldown(5, s)).toBeCloseTo(1 / 1.5, 9);
  });

  it("Overcharged's attack speed doesn't convert into AD", () => {
    const ev = run(input(['Q']));
    const base = { ...ev.sheet, total: { ...ev.sheet.total, attackSpeed: 200 } };
    const over = { ...base, total: { ...base.total, attackSpeed: 230 }, flatByKind: { kit: { attackSpeed: 30 } } };
    expect(excessAsAd(over)).toBeCloseTo(excessAsAd(base), 9);
    expect(excessAsAd(base)).toBeCloseTo(0.6 * (200 - ((1.5 - 0.658) / 0.625) * 100), 9);
  });
});
