import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Karthus, max ranks, no items/runes/shards (0 AP). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Karthus';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Karthus': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Karthus kit', () => {
  it('Lay Waste rank 5: 116 magic, doubled to 232 on a single target', () => {
    expect(row(run(input(['Q'])), 'Q · Lay Waste')!.raw).toBeCloseTo(232, 6);
    expect(row(run(input(['Q'], { qIsolated: false })), 'Q · Lay Waste')!.raw).toBeCloseTo(116, 6);
  });

  it('Requiem rank 3: 500 magic after the 3 s channel', () => {
    const ev = run(input(['R']));
    expect(row(ev, 'R · Requiem')!.raw).toBeCloseTo(500, 6);
    expect(ev.combo!.duration).toBeCloseTo(3.25, 6);
  });

  it('Defile ticks 27.5 every 0.25 s once toggled on', () => {
    const ev = run(input(['E', 'Q']));
    const d = row(ev, 'E · Defile')!;
    expect(d.raw / d.count).toBeCloseTo(27.5, 6);
    expect(d.count).toBeGreaterThanOrEqual(3);
    expect(row(run(input(['Q'])), 'E · Defile')).toBeUndefined();
  });

  it('Wall of Pain shreds 25% magic resistance', () => {
    const plain = row(run(input(['Q'])), 'Q · Lay Waste')!;
    const shred = row(run(input(['W', 'Q'])), 'Q · Lay Waste')!;
    expect(shred.raw).toBeCloseTo(plain.raw, 6);
    expect(shred.total).toBeGreaterThan(plain.total);
  });
});
