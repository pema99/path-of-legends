import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Orianna, max ranks, no items/runes/shards: 0 AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Orianna';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Orianna': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Orianna kit', () => {
  it('Q 180, W 230, R 475 magic at 0 AP', () => {
    expect(row(run(input(['Q'])), 'Q · Command: Attack')!.raw).toBeCloseTo(180, 6);
    expect(row(run(input(['W'])), 'W · Command: Dissonance')!.raw).toBeCloseTo(230, 6);
    expect(row(run(input(['R'])), 'R · Command: Shockwave')!.raw).toBeCloseTo(475, 6);
  });

  it('Clockwork Windup: 50 at level 18, +15% per stack up to 2 stacks', () => {
    const ev = run(input(['AA', 'AA', 'AA', 'AA']));
    const p = row(ev, 'Passive · Clockwork Windup')!;
    expect(p.count).toBe(4);
    expect(p.raw).toBeCloseTo(50 + 57.5 + 65 + 65, 6);
  });

  it('Command: Protect damages only when the ball passes through; ball resists and shield in eHP', () => {
    expect(row(run(input(['E'])), 'E · Command: Protect')).toBeUndefined();
    expect(row(run(input(['E'], { eHits: true })), 'E · Command: Protect')!.raw).toBeCloseTo(180, 6);
    const full = run(input([]));
    expect(full.ehp!.shield).toBeCloseTo(195, 6);
    const off = run(input([], { ballOnSelf: 'off' }));
    expect(full.ehp!.ehp).toBeGreaterThan(off.ehp!.ehp);
  });
});
