import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Viktor, max ranks, no items/runes/shards: 0 AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Viktor';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Viktor': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Viktor kit', () => {
  it('Hextech Ray rank 5: beam 230, Aftershock 140 only when augmented', () => {
    const ev = run(input(['E']));
    expect(row(ev, 'E · Hextech Ray')!.raw).toBeCloseTo(230, 6);
    expect(row(ev, 'E · Aftershock')!.raw).toBeCloseTo(140, 6);
    expect(row(run(input(['E'], { augE: false })), 'E · Aftershock')).toBeUndefined();
  });

  it('Siphon Power rank 5: missile 120, then the next attack deals 120 + 100% AD magic damage', () => {
    const ev = run(input(['Q', 'AA']));
    expect(row(ev, 'Q · Siphon Power')!.raw).toBeCloseTo(120, 6);
    const d = row(ev, 'Q · Discharge')!;
    expect(d.type).toBe('magic');
    expect(d.raw).toBeCloseTo(120 + ev.sheet.total.ad, 6);
    expect(row(ev, 'Basic Attack')).toBeUndefined();
  });

  it('Arcane Storm rank 3: 250 initial + 6 bolts of 145', () => {
    const ev = run(input(['R']));
    expect(row(ev, 'R · Arcane Storm')!.raw).toBeCloseTo(250, 6);
    const bolts = row(ev, 'R · Arcane Storm (bolts)')!;
    expect(bolts.count).toBe(6);
    expect(bolts.raw).toBeCloseTo(6 * 145, 6);
    expect(row(run(input(['R'], { rTicks: 3 })), 'R · Arcane Storm (bolts)')!.count).toBe(3);
  });

  it('Siphon Power shield: 130 at level 18, +60% augmented', () => {
    expect(run(input([])).ehp!.shield).toBeCloseTo(130, 6);
    expect(run(input([], { augQ: true })).ehp!.shield).toBeCloseTo(208, 6);
  });

  it('Q · Siphon Power shields as much as its eHP shield, marked inEhp', () => {
    const ev = run(input(['Q']));
    const sh = ev.combo!.breakdown.find((b) => b.type === 'shield' && b.source === 'Q · Siphon Power')!;
    expect(sh.total).toBeCloseTo(ev.ehp!.shield, 6);
    expect(sh.inEhp).toBe(true);
  });
});
