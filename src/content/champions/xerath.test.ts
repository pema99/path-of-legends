import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Xerath, max ranks, no items/runes/shards (0 AP, 0 bonus AD/health). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Xerath';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Xerath': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Xerath kit', () => {
  it('Arcanopulse 230, Shocking Orb 190, Eye of Destruction 190 (×1.667 in the center) at rank 5', () => {
    const ev = run(input(['E', 'W', 'Q']));
    expect(row(ev, 'Q · Arcanopulse')!.raw).toBeCloseTo(230, 6);
    expect(row(ev, 'E · Shocking Orb')!.raw).toBeCloseTo(190, 6);
    expect(row(ev, 'W · Eye of Destruction')!.raw).toBeCloseTo(190 * 1.667, 6);
    expect(row(run(input(['W'], { wCenter: false })), 'W · Eye of Destruction')!.raw).toBeCloseTo(190, 6);
  });

  it('Rite of the Arcane rank 3: 6 × 270, +30 per previous hit', () => {
    const r = row(run(input(['R'])), 'R · Arcane Barrage')!;
    expect(r.count).toBe(6);
    expect(r.raw).toBeCloseTo(6 * 270 + 30 * 15, 6);
    const missed = row(run(input(['R'], { rMissed: 2 })), 'R · Arcane Barrage')!;
    expect(missed.raw).toBeCloseTo(4 * 270 + 30 * 6, 6);
  });

  it('Arcanopulse charge time delays the beam', () => {
    const t = (qCharge: number) => run(input(['Q', 'E'], { qCharge })).combo!.timeline.find((x) => x.action === 'E')!.t;
    expect(t(1.5) - t(0)).toBeCloseTo(1.5, 6);
  });
});
