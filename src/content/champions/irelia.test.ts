import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Irelia, max ranks, no items/runes/shards: AD is base AD only, no AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Irelia';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Irelia': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Irelia kit', () => {
  it('Flawless Duet rank 5 deals 230 magic and marks: the next Bladesurge resets', () => {
    const ev = run(input(['E', 'E', 'Q', 'Q']));
    expect(row(ev, 'E · Flawless Duet')!.raw).toBeCloseTo(230, 6);
    const q = row(ev, 'Q · Bladesurge')!;
    expect(q.count).toBe(2); // the first consumes the mark: cooldown 0.2 s
    const qs = ev.combo!.timeline.filter((x) => x.action === 'Q').map((x) => x.t);
    expect(qs[1] - qs[0]).toBeLessThan(0.5);
    expect(q.raw).toBeCloseTo(2 * (85 + 0.8 * ev.sheet.total.ad), 6);
  });

  it('Bladesurge rank 5: 85 + 80% AD; without a mark the second waits for the cooldown', () => {
    const ev = run(input(['Q', 'Q']));
    expect(row(ev, 'Q · Bladesurge')!.raw).toBeCloseTo(2 * (85 + 0.8 * ev.sheet.total.ad), 6);
    const qs = ev.combo!.timeline.filter((x) => x.action === 'Q').map((x) => x.t);
    expect(qs[1] - qs[0]).toBeCloseTo(6, 6);
  });

  it('Defiant Dance rank 5: 50 + 40% AD, tripled at 0.75 s charge', () => {
    const tap = run(input(['W'], { wCharge: 0 }));
    const base = 50 + 0.4 * tap.sheet.total.ad;
    expect(row(tap, 'W · Defiant Dance')!.raw).toBeCloseTo(base, 6);
    expect(row(run(input(['W'])), 'W · Defiant Dance')!.raw).toBeCloseTo(3 * base, 6);
  });

  it('Ionian Fervor at 4 stacks: 61 + 20% bonus AD magic on attacks and Bladesurge', () => {
    const ev = run(input(['AA', 'Q'], { fervorStart: 4 }));
    const p = row(ev, 'P · Ionian Fervor')!;
    expect(p.count).toBe(2);
    expect(p.raw).toBeCloseTo(2 * 61, 6);
    expect(row(run(input(['AA'])), 'P · Ionian Fervor')).toBeUndefined();
  });
});
