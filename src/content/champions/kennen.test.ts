import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { rBoltMultiplier } from './kennen';

function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Kennen';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Kennen': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Kennen kit', () => {
  it('Thundering Shuriken rank 5: 275 magic', () => {
    expect(row(run(input(['Q'])), 'Q · Thundering Shuriken')!.raw).toBeCloseTo(275, 6);
  });

  it('Slicing Maelstrom rank 3: 6 bolts of 120, +10% each up to 150% = 900', () => {
    expect(rBoltMultiplier(5)).toBeCloseTo(1.5, 9);
    const r = row(run(input(['R'])), 'R · Slicing Maelstrom')!;
    expect(r.count).toBe(6);
    expect(r.raw).toBeCloseTo(900, 6);
  });

  it('Electrical Surge empowers every 5th attack (75 magic at rank 5, no bonus AD/AP)', () => {
    expect(row(run(input(['AA', 'AA', 'AA', 'AA'])), 'W · Electrical Surge (attack)')).toBeUndefined();
    const ev = run(input(['AA', 'AA', 'AA', 'AA', 'AA']));
    expect(row(ev, 'W · Electrical Surge (attack)')!.raw).toBeCloseTo(75, 6);
    expect(row(run(input(['AA'], { surgeStacks: 4 })), 'W · Electrical Surge (attack)')!.count).toBe(1);
  });

  it('Electrical Surge active needs a Mark; Lightning Rush grants attack speed; R resists in eHP', () => {
    const noMark = run(input(['W']));
    expect(row(noMark, 'W · Electrical Surge')).toBeUndefined();
    // W waits for the Q Mark to land (cast condition checked on press).
    expect(row(run(input(['Q', 'AA', 'AA', 'W'])), 'W · Electrical Surge')!.raw).toBeCloseTo(170, 6);
    // After E, five attacks finish faster than without it.
    const t = (combo: string[]) => run(input(combo)).combo!.timeline.filter((x) => x.action === 'AA').at(-1)!.t;
    expect(t(['E', 'AA', 'AA', 'AA', 'AA', 'AA']) - 0.5).toBeLessThan(t(['AA', 'AA', 'AA', 'AA', 'AA']));
    expect(run(input([], { rResists: true })).ehp!.ehp).toBeGreaterThan(run(input([])).ehp!.ehp);
  });
});
