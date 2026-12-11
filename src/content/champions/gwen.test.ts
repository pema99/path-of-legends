import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Gwen, max ranks, no items/runes/shards: 0 AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Gwen';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Gwen': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');
const sum = (ev: ReturnType<typeof run>, prefix: string) =>
  ev.combo!.breakdown.filter((b) => b.source.startsWith(prefix)).reduce((a, b) => a + b.raw, 0);

describe('Gwen kit', () => {
  it('A Thousand Cuts: 1% max health magic on-hit at 0 AP', () => {
    const ev = run(input(['AA']));
    expect(row(ev, 'Passive · A Thousand Cuts')!.raw).toBeCloseTo(0.01 * ev.target.maxHealth, 6);
  });

  it('Snip Snip! rank 5: 2 snips with no stacks (26 + 160), 6 with 4; center half true + passive per snip', () => {
    const ev = run(input(['Q']));
    expect(sum(ev, 'Q · Snip Snip!')).toBeCloseTo(26 + 160, 6);
    expect(row(ev, 'Q · Snip Snip! (final) true')!.total).toBeCloseTo(80, 6);
    expect(row(ev, 'Q · A Thousand Cuts')!.count).toBe(2);
    const full = run(input(['Q'], { qStartStacks: 4 }));
    expect(sum(full, 'Q · Snip Snip!')).toBeCloseTo(5 * 26 + 160, 6);
    expect(row(full, 'Q · A Thousand Cuts')!.count).toBe(6);
    // Attacks add stacks.
    expect(row(run(input(['AA', 'AA', 'Q'])), 'Q · A Thousand Cuts')!.count).toBe(4);
    // Off-center: magic only, no passive.
    const edge = run(input(['Q'], { qCenter: false }));
    expect(row(edge, 'Q · A Thousand Cuts')).toBeUndefined();
    expect(sum(edge, 'Q · Snip Snip!')).toBeCloseTo(186, 6);
  });

  it('Needlework rank 3: 1 + 3 + 5 needles of 70 magic, each applying the passive', () => {
    const ev = run(input(['R', 'R']));
    const r = row(ev, 'R · Needlework')!;
    expect(r.count).toBe(9);
    expect(r.raw).toBeCloseTo(9 * 70, 6);
    expect(row(ev, 'R · A Thousand Cuts')!.raw).toBeCloseTo(9 * 0.01 * ev.target.maxHealth, 6);
    expect(row(run(input(['R', 'R'], { rCasts: 2 })), 'R · Needlework')!.count).toBe(4);
  });

  it("Skip 'n Slash: +80% attack speed and 15 magic on-hit for 4 s", () => {
    const ev = run(input(['E', 'AA']));
    expect(row(ev, "E · Skip 'n Slash")!.raw).toBeCloseTo(15, 6);
    expect(row(run(input(['AA'])), "E · Skip 'n Slash")).toBeUndefined();
  });
});
