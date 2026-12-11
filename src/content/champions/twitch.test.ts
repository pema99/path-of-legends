import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { venomPerStack } from './twitch';

/** Level 18 Twitch, max ranks, no items/runes/shards: no AP, no bonus AD. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Twitch';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Twitch': opts as never };
  i.settings = { ...i.settings, dotTail: true };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Twitch kit', () => {
  it('Deadly Venom: 1/2/3/4/5 true damage per stack per second at levels 1/5/9/13/17', () => {
    const lvl = (level: number) => venomPerStack({ level, total: { ap: 0 } } as never);
    expect([1, 4, 5, 9, 13, 17, 18].map(lvl)).toEqual([1, 1, 2, 3, 4, 5, 5]);
    // One attack: 1 stack for 6 s = 6 ticks of 5 true damage at level 18.
    const v = row(run(input(['AA'])), 'P · Deadly Venom')!;
    expect(v.count).toBe(6);
    expect(v.total).toBeCloseTo(30, 6);
  });

  it('Contaminate rank 5: 60 + 35 per stack physical (no bonus AD)', () => {
    // Six attacks then E: 6 stacks → 60 + 6 × 35 = 270.
    const ev = run(input(['AA', 'AA', 'AA', 'AA', 'AA', 'AA', 'E']));
    expect(row(ev, 'E · Contaminate')!.raw).toBeCloseTo(270, 6);
    // Venom Cask's impact stack + two attacks.
    const w = run(input(['W', 'AA', 'AA', 'E'], { wStacks: 1 }));
    expect(row(w, 'E · Contaminate')!.raw).toBeCloseTo(60 + 3 * 35, 6);
  });

  it('Spray and Pray rank 3: +60 AD; Ambush rank 5: +60% attack speed', () => {
    const base = row(run(input(['AA'])), 'Basic Attack')!.raw;
    expect(row(run(input(['R', 'AA'])), 'Basic Attack')!.raw).toBeCloseTo(base + 60, 6);
    const t = (combo: string[]) => {
      const ts = run(input(combo)).combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
      return ts[1] - ts[0];
    };
    expect(t(['Q', 'AA', 'AA'])).toBeLessThan(t(['AA', 'AA']));
  });
});
