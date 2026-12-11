import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Cho'Gath, max ranks, no items/runes/shards: 0 AP, bonus health only from Feast. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Chogath';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Chogath': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe("Cho'Gath kit", () => {
  it('Rupture rank 5: 300 magic; Feral Scream rank 5: 280 magic', () => {
    expect(row(run(input(['Q'])), 'Q · Rupture')!.raw).toBeCloseTo(300, 6);
    expect(row(run(input(['W'])), 'W · Feral Scream')!.raw).toBeCloseTo(280, 6);
  });

  it('Vorpal Spikes rank 5: 3 attacks of 110 + 3.9% max health (+0.5% per Feast stack)', () => {
    const ev = run(input(['E', 'AA', 'AA', 'AA'], { feastStacks: 0 }));
    const e = row(ev, 'E · Vorpal Spikes')!;
    expect(e.count).toBe(3);
    expect(e.raw).toBeCloseTo(3 * (110 + 0.039 * ev.target.maxHealth), 6);
    const stacked = run(input(['E', 'AA', 'AA', 'AA'], { feastStacks: 10 }));
    expect(row(stacked, 'E · Vorpal Spikes')!.raw).toBeCloseTo(3 * (110 + 0.089 * ev.target.maxHealth), 6);
    // Empowerments no attack used still count when they expire.
    expect(row(run(input(['E'], { feastStacks: 0 })), 'E · Vorpal Spikes')!.raw).toBeCloseTo(e.raw, 6);
  });

  it('Feast rank 3: 650 + 10% bonus health true damage; 160 health per stack', () => {
    expect(row(run(input(['R'], { feastStacks: 0 })), 'R · Feast')!.raw).toBeCloseTo(650, 6);
    const ev = run(input(['R'], { feastStacks: 6 }));
    expect(ev.sheet.total.health - ev.sheet.base.health).toBeCloseTo(960, 6);
    expect(row(ev, 'R · Feast')!.raw).toBeCloseTo(650 + 96, 6);
  });
});
