import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Zyra, max ranks, Needlessly Large Rod (65 AP), no runes or shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Zyra';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Zyra': opts as never };
  i.settings = { ...i.settings, dotTail: true } as never;
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');
const PLANT = 75 + 0.2 * 65;

describe('Zyra kit', () => {
  it('Deadly Spines, Grasping Roots and Stranglethorns at max rank with 65 AP', () => {
    const ev = run(input(['Q', 'E', 'R'], { passiveSeeds: false }));
    expect(row(ev, 'Q · Deadly Spines')!.raw).toBeCloseTo(220 + 0.65 * 65, 6);
    expect(row(ev, 'E · Grasping Roots')!.raw).toBeCloseTo(200 + 0.6 * 65, 6);
    expect(row(ev, 'R · Stranglethorns')!.raw).toBeCloseTo(400 + 0.7 * 65, 6);
    expect(row(ev, 'Q · Thorn Spitter')).toBeUndefined(); // no seed, no plant
  });

  it('a seed under Deadly Spines grows a Thorn Spitter that attacks every 1.25 s', () => {
    const ev = run(input(['W', 'Q'], { passiveSeeds: false, plantUptime: 8 }));
    // Attacks at 0, 1.25, ..., 7.5 s after spawning: 7 attacks.
    expect(row(ev, 'Q · Thorn Spitter')!.raw).toBeCloseTo(7 * PLANT, 6);
  });

  it('a second plant deals 50% while the first lives; Stranglethorns enrages them (150%)', () => {
    const two = run(input(['W', 'W', 'Q', 'E'], { passiveSeeds: false, plantUptime: 1 }));
    expect(row(two, 'Q · Thorn Spitter')!.raw).toBeCloseTo(PLANT, 6);
    expect(row(two, 'E · Vine Lasher')!.raw).toBeCloseTo(0.5 * PLANT, 6);
    const enraged = run(input(['W', 'R', 'Q'], { passiveSeeds: false, plantUptime: 1 }));
    expect(row(enraged, 'Q · Thorn Spitter')!.raw).toBeCloseTo(1.5 * PLANT, 6);
  });
});
