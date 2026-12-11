import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Illaoi, max ranks, no items/runes/shards: AD is base AD only and nothing crits. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Illaoi';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Illaoi': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Illaoi kit', () => {
  it('Tentacle Smash rank 5: (180 + 110% AD) × 1.3 at level 18', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Tentacle Smash')!.raw).toBeCloseTo((180 + 1.1 * ev.sheet.total.ad) * 1.3, 6);
  });

  it('Harsh Lesson rank 5: 5% (+3.5% per 100 AD) max health; Tentacles slam, repeats deal 50% less', () => {
    const ev = run(input(['W', 'AA'], { tentacles: 2 }));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'W · Harsh Lesson')!.raw).toBeCloseTo(((5 + 0.035 * ad) / 100) * ev.target.maxHealth, 6);
    const slam = (180 + 1.1 * ad) * 1.3;
    const t = row(ev, 'W · Tentacle')!;
    expect(t.count).toBe(2);
    expect(t.raw).toBeCloseTo(slam * 1.5, 6);
    expect(row(run(input(['W', 'AA'], { tentacles: 0 })), 'W · Tentacle')).toBeUndefined();
  });

  it('Leap of Faith rank 3: 350 + 50% bonus AD; adds a Tentacle and halves Harsh Lesson’s cooldown', () => {
    const ev = run(input(['R', 'W', 'AA', 'W', 'AA']));
    expect(row(ev, 'R · Leap of Faith')!.raw).toBeCloseTo(350, 6); // no bonus AD
    const ws = ev.combo!.timeline.filter((x) => x.action === 'W').map((x) => x.t);
    // 2 s cooldown during R, starting when the empowered attack lands (post-effect).
    const aa = ev.combo!.timeline.find((x) => x.action === 'AA')!.t;
    expect(ws[1] - ws[0]).toBeGreaterThan(2 + (aa - ws[0]));
    expect(ws[1] - ws[0]).toBeLessThan(2.5);
    // Option 1 Tentacle + the one from Leap of Faith, for each of the two Harsh Lessons.
    expect(row(ev, 'W · Tentacle')!.count).toBe(4);
  });
});
