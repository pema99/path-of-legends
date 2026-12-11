import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { trueShare } from './camille';

function input(combo: string[], opts: Record<string, unknown> = {}, level = 18): CalcInput {
  const i = defaultInput();
  i.champion = 'Camille';
  i.level = level;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = level >= 18 ? { Q: 5, W: 5, E: 5, R: 3 } : { Q: 5, W: 1, E: 1, R: 1 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Camille': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Camille kit', () => {
  it('Precision Protocol rank 5: +40% AD; delayed recast doubles it and converts by level to true damage', () => {
    expect(trueShare(1)).toBeCloseTo(0.4, 6);
    expect(trueShare(16)).toBeCloseTo(1, 6);
    const ev = run(input(['Q', 'AA', 'Q', 'AA']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'Q · Precision Protocol')!.raw).toBeCloseTo(1.4 * ad, 6);
    // Level 18: the whole empowered attack (AD + 80% AD) is true damage.
    expect(row(ev, 'Q · Precision Protocol (true)')!.total).toBeCloseTo(1.8 * ad, 6);
    const t = ev.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
    expect(t[1] - t[0]).toBeGreaterThanOrEqual(1.5 - 1e-9);
    // Level 9 (Q rank 5): 72% true, the rest physical.
    const lvl9 = run(input(['Q', 'AA', 'Q', 'AA'], {}, 9));
    const ad9 = lvl9.sheet.total.ad;
    expect(row(lvl9, 'Q · Precision Protocol (true)')!.raw).toBeCloseTo(0.72 * 1.8 * ad9, 6);
    expect(row(lvl9, 'Q · Precision Protocol (empowered)')!.raw).toBeCloseTo(0.28 * 1.8 * ad9, 6);
  });

  it('Tactical Sweep rank 5: 160 + 9% max health in the outer half; Wall Dive rank 5: 180', () => {
    const ev = run(input(['W']));
    expect(row(ev, 'W · Tactical Sweep')!.raw).toBeCloseTo(160 + 0.09 * ev.target.maxHealth, 6);
    expect(row(run(input(['W'], { wOuter: false })), 'W · Tactical Sweep')!.raw).toBeCloseTo(160, 6);
    expect(row(run(input(['E', 'E'])), 'E · Wall Dive')!.raw).toBeCloseTo(180, 6);
  });

  it('The Hextech Ultimatum rank 3: attacks deal 8% current health magic', () => {
    const ev = run(input(['R', 'AA']));
    expect(row(ev, 'R · The Hextech Ultimatum')!.raw).toBeCloseTo(0.08 * ev.target.maxHealth, 6);
    expect(row(run(input(['AA'])), 'R · The Hextech Ultimatum')).toBeUndefined();
  });

  it('Adaptive Defenses: 20% max health shield at level 18', () => {
    const ev = run(input([]));
    expect(ev.ehp!.physicalShield ?? ev.ehp!.shield).toBeDefined();
    const off = run(input([], { shield: 'off' })).ehp!.ehp;
    expect(ev.ehp!.ehp).toBeGreaterThan(off);
  });
});
