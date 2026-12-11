import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Seraphine, max ranks, no items/runes: 0 AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Seraphine';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Seraphine': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Seraphine kit', () => {
  it('High Note rank 5: 160 magic, +75% at 25% health or less', () => {
    expect(row(run(input(['Q'])), 'Q · High Note')!.raw).toBeCloseTo(160, 6);
    const i = input(['Q']);
    i.enemy = { ...i.enemy, startHealthPct: 20 };
    expect(row(run(i), 'Q · High Note')!.raw).toBeCloseTo(280, 6);
  });

  it('every third basic ability echoes', () => {
    expect(row(run(input(['Q'])), 'Q · High Note')!.count).toBe(1);
    expect(row(run(input(['E', 'W', 'Q'])), 'Q · High Note')!.count).toBe(2);
    const e = row(run(input(['E'], { startEcho: 2 })), 'E · Beat Drop')!;
    expect(e.count).toBe(2);
    expect(e.raw).toBeCloseTo(2 * 190, 6);
  });

  it('notes: each cast stores one; the next attack deals 25 magic per note at level 18', () => {
    const ev = run(input(['Q', 'W', 'AA']));
    expect(row(ev, 'P · Stage Presence')!.raw).toBeCloseTo(2 * 25, 6);
    expect(row(run(input(['AA'])), 'P · Stage Presence')).toBeUndefined();
  });

  it('Encore rank 3: 250 magic; Surround Sound shield in eHP', () => {
    expect(row(run(input(['R'])), 'R · Encore')!.raw).toBeCloseTo(250, 6);
    expect(run(input([])).ehp!.shield).toBeCloseTo(140, 6);
    expect(run(input([], { wShield: 'echo' })).ehp!.shield).toBeCloseTo(280, 6);
  });
});
