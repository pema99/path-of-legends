import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Rakan, max ranks, Needlessly Large Rod (65 AP), no runes or shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Rakan';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Rakan': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Rakan kit', () => {
  it('Gleaming Quill, Grand Entrance and The Quickness at max rank with 65 AP', () => {
    const ev = run(input(['R', 'W', 'Q']));
    expect(ev.sheet.total.ap).toBe(65);
    expect(row(ev, 'Q · Gleaming Quill')!.raw).toBeCloseTo(250 + 0.7 * 65, 6);
    expect(row(ev, 'W · Grand Entrance')!.raw).toBeCloseTo(270 + 0.8 * 65, 6);
    expect(row(ev, 'R · The Quickness')!.raw).toBeCloseTo(300 + 0.5 * 65, 6);
  });

  it('The Quickness has no cast time (game data): Grand Entrance follows at once', () => {
    const ev = run(input(['R', 'W']));
    expect(ev.combo!.timeline.find((x) => x.action === 'W')!.t).toBeCloseTo(0, 6);
  });

  it('Fey Feathers shield at level 18: 225 + 95% AP, as an eHP option', () => {
    expect(run(input([])).ehp!.shield).toBeCloseTo(225 + 0.95 * 65, 6);
    expect(run(input([], { feathers: false })).ehp!.shield).toBe(0);
  });
});
