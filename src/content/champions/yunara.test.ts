import { describe, expect, it } from 'vitest';
import { totalCritDamage } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Yunara, max ranks, no runes: no bonus AD or AP unless items are given. */
function input(combo: string[], items: number[] = [], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Yunara';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Yunara': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Yunara kit', () => {
  it('Cultivation of Spirit rank 5: 23 magic on-hit, doubled while active; needs 8 stacks', () => {
    expect(row(run(input(['AA'])), 'Q · Cultivation of Spirit')!.raw).toBeCloseTo(23, 6);
    expect(row(run(input(['Q', 'AA'])), 'Q · Cultivation of Spirit')!.raw).toBeCloseTo(46, 6);
    const noStacks = run(input(['Q', 'AA'], [], { qStartStacks: 0 }));
    expect(row(noStacks, 'Q · Cultivation of Spirit')!.raw).toBeCloseTo(23, 6);
  });

  it('Arc of Judgment rank 5: 215 magic; Arc of Ruin rank 3 in Transcendence: 480', () => {
    expect(row(run(input(['W'])), 'W · Arc of Judgment')!.raw).toBeCloseTo(215, 6);
    const ev = run(input(['R', 'W']));
    expect(row(ev, 'R · Arc of Ruin')!.raw).toBeCloseTo(480, 6);
    expect(row(ev, 'W · Arc of Judgment')).toBeUndefined();
    const linger = run(input(['W'], [], { wLingerTicks: 4 }));
    expect(row(linger, 'W · Arc of Judgment (linger)')!.raw).toBeCloseTo(4 * 0.15 * 215, 6);
  });

  it('Vow of the First Lands: crits add 10% of their damage as magic damage', () => {
    const ev = run(input(['AA'], [3031])); // Infinity Edge
    const s = ev.sheet;
    const c = Math.min(1, s.total.critChance / 100);
    expect(c).toBeGreaterThan(0);
    expect(row(ev, 'Passive · Vow of the First Lands')!.raw).toBeCloseTo(c * totalCritDamage(s) * s.total.ad * 0.1, 6);
  });
});
