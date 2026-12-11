import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Nunu, max ranks, no items/runes/shards: no AP, no bonus health. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Nunu';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Nunu': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Nunu & Willump kit', () => {
  it('Consume 220 and Absolute Zero 1450 at full channel, half at 1.5 s', () => {
    expect(row(run(input(['Q'])), 'Q · Consume')!.raw).toBeCloseTo(220, 6);
    expect(row(run(input(['R'])), 'R · Absolute Zero')!.raw).toBeCloseTo(1450, 6);
    const half = run(input(['R'], { rChannel: 1.5 }));
    expect(row(half, 'R · Absolute Zero')!.raw).toBeCloseTo(725, 6);
    expect(half.combo!.timeline.find((x) => x.action === 'R')).toBeDefined();
  });

  it('Consume heals 60% of 185 against champions, +50% below half health', () => {
    const healed = (pct: number) => {
      const i = input(['Q']);
      i.settings = { selfHealthPct: pct };
      return run(i).combo!.breakdown.find((b) => b.type === 'heal' && b.source === 'Q · Consume')!.total;
    };
    expect(healed(100)).toBeCloseTo(0.6 * 185, 6);
    expect(healed(40)).toBeCloseTo(1.5 * 0.6 * 185, 6);
  });

  it('Snowball: 72 uncharged, 360 after a 5 s roll, linear in between', () => {
    expect(row(run(input(['W'], { wRoll: 1 })), 'W · Biggest Snowball Ever!')!.raw).toBeCloseTo(72, 6);
    expect(row(run(input(['W'], { wRoll: 5 })), 'W · Biggest Snowball Ever!')!.raw).toBeCloseTo(360, 6);
    expect(row(run(input(['W'], { wRoll: 3 })), 'W · Biggest Snowball Ever!')!.raw).toBeCloseTo(216, 6);
  });

  it('Snowball Barrage: 45 per snowball hit plus 60 root damage', () => {
    const ev = run(input(['E'], { eHits: 6 }));
    const e = row(ev, 'E · Snowball Barrage')!;
    expect(e.count).toBe(6);
    expect(e.raw).toBeCloseTo(270, 6);
    expect(row(ev, 'E · Snowball Barrage (root)')!.raw).toBeCloseTo(60, 6);
  });

  it('Call of the Freljord grants 20% attack speed after dealing damage; R shield in eHP', () => {
    const plain = run(input(['AA', 'AA', 'AA', 'AA']));
    const t = plain.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
    const base = run(input(['AA']));
    expect(t[3] - t[2]).toBeLessThan(t[1] - t[0] + 1e-9);
    expect(base.ehp!.shield).toBeCloseTo(85, 6);
    expect(run(input([], { rShield: false })).ehp!.shield).toBeCloseTo(0, 6);
  });
});
