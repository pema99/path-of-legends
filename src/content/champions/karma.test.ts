import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Karma, max ranks, no items/runes/shards (0 AP). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Karma';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 4 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Karma': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Karma kit', () => {
  it('Inner Flame 260; Soulflare (Mantra rank 4) 260 + 220 on impact and a 310 field', () => {
    expect(row(run(input(['Q'])), 'Q · Inner Flame')!.raw).toBeCloseTo(260, 6);
    const ev = run(input(['R', 'Q']));
    expect(row(ev, 'Q · Soulflare')!.raw).toBeCloseTo(480, 6);
    expect(row(ev, 'Q · Soulflare (field)')!.raw).toBeCloseTo(310, 6);
    expect(row(ev, 'Q · Inner Flame')).toBeUndefined();
    expect(row(run(input(['R', 'Q'], { soulflareField: false })), 'Q · Soulflare (field)')).toBeUndefined();
  });

  it('Focused Resolve hits twice (140 each) when the tether holds', () => {
    expect(row(run(input(['W'])), 'W · Focused Resolve')!.raw).toBeCloseTo(280, 6);
    expect(row(run(input(['W'], { tetherHolds: false })), 'W · Focused Resolve')!.raw).toBeCloseTo(140, 6);
  });

  it('Gathering Fire: each champion hit takes 4 s off Mantra', () => {
    // R (34 s) − 4 (Soulflare) − 4 (field) − 4 (second Q) = ready at 22 s.
    const ev = run(input(['R', 'Q', 'Q', 'R']));
    const rs = ev.combo!.timeline.filter((x) => x.action === 'R');
    expect(rs.length).toBe(2);
    expect(rs[1].t).toBeCloseTo(22, 6);
  });

  it('Inspire shield in eHP: 280, +165 with Mantra', () => {
    expect(run(input([])).ehp!.shield).toBeCloseTo(280, 6);
    expect(run(input([], { inspire: 'mantra' })).ehp!.shield).toBeCloseTo(445, 6);
  });
});
