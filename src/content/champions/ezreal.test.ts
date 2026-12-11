import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Ezreal, max ranks, no items/runes: bonus AD and AP are 0. */
function input(combo: string[]): CalcInput {
  const i = defaultInput();
  i.champion = 'Ezreal';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Ezreal kit', () => {
  it('Mystic Shot rank 5: 120 + 130% AD physical', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Mystic Shot')!.raw).toBeCloseTo(120 + 1.3 * ev.sheet.total.ad, 6);
  });

  it('Essence Flux rank 5 detonates for 300 on the next ability or attack only', () => {
    expect(row(run(input(['W'])), 'W · Essence Flux')).toBeUndefined();
    for (const combo of [['W', 'Q'], ['W', 'AA'], ['W', 'E']]) {
      const w = row(run(input(combo)), 'W · Essence Flux')!;
      expect(w.count).toBe(1);
      expect(w.raw).toBeCloseTo(300, 6);
    }
  });

  it('Mystic Shot hits cut all cooldowns by 1.5 s', () => {
    const ev = run(input(['E', 'Q', 'E']));
    const es = ev.combo!.timeline.filter((x) => x.action === 'E').map((x) => x.t);
    expect(es[1] - es[0]).toBeCloseTo(14 - 1.5, 6);
  });

  it('Trueshot Barrage rank 3: 850 magic; ability hits stack attack speed', () => {
    expect(row(run(input(['R'])), 'R · Trueshot Barrage')!.raw).toBeCloseTo(850, 6);
    // Three attacks after two ability hits come faster than without.
    const t = (combo: string[]) => {
      const tl = run(input(combo)).combo!.timeline.filter((x) => x.action === 'AA');
      return tl[2].t - tl[0].t;
    };
    expect(t(['Q', 'E', 'AA', 'AA', 'AA'])).toBeLessThan(t(['AA', 'AA', 'AA']) - 1e-6);
  });
});
