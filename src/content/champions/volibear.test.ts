import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { clawsBase } from './volibear';

/** Level 18 Volibear, max ranks, no items/runes/shards (0 AP, 0 bonus AD/health). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Volibear';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Volibear': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');
const at = (ev: ReturnType<typeof run>, n: number, action = 'AA') => ev.combo!.timeline.filter((x) => x.action === action)[n]!.t;

describe('Volibear kit', () => {
  it('Lightning Claws base: 11 at 1, 19 at 6, 40 at 13, 60 at 18; procs on the hit reaching 5 stacks', () => {
    expect([clawsBase(1), clawsBase(6), clawsBase(13), clawsBase(18)]).toEqual([11, 19, 40, 60]);
    const ev = run(input(['AA', 'AA', 'AA', 'AA', 'AA', 'AA']));
    const claws = row(ev, 'Passive · Lightning Claws')!;
    expect(claws.count).toBe(2);
    expect(claws.raw).toBeCloseTo(2 * 60, 6);
  });

  it('Thundering Smash rank 5 adds 50 + 160% bonus AD to the next attack and is a double reset', () => {
    const ev = run(input(['Q', 'AA', 'AA']));
    expect(row(ev, 'Q · Thundering Smash')!.raw).toBeCloseTo(ev.sheet.total.ad + 50, 6);
    // The empowered attack doesn't start the attack timer: the next attack follows right after it.
    expect(at(ev, 1) - at(ev, 0)).toBeLessThan(0.9 / ev.sheet.baseAttackSpeed);
  });

  it('Frenzied Maul rank 5: 105 + 110% AD, ×1.5 against a Wounded target; Stormbringer health adds 6%', () => {
    const ev = run(input(['W', 'W']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'W · Frenzied Maul')!.raw).toBeCloseTo(105 + 1.1 * ad, 6);
    expect(row(ev, 'W · Frenzied Maul (bite)')!.raw).toBeCloseTo(1.5 * (105 + 1.1 * ad), 6);
    const afterR = run(input(['R', 'W']));
    expect(row(afterR, 'W · Frenzied Maul')!.raw).toBeCloseTo(105 + 1.1 * ad + 0.06 * 525, 6);
  });

  it('Sky Splitter 200 + 15% max health, Stormbringer 700 physical; shields in eHP', () => {
    const ev = run(input(['E', 'R']));
    expect(row(ev, 'E · Sky Splitter')!.raw).toBeCloseTo(200 + 0.15 * ev.target.maxHealth, 6);
    expect(row(ev, 'R · Stormbringer')!.raw).toBeCloseTo(700, 6);
    const off = run(input([], { eShield: false, rHealth: false })).ehp!;
    const on = run(input([])).ehp!;
    expect(on.shield).toBeCloseTo(0.14 * ev.sheet.total.health + 525, 6);
    expect(on.ehp).toBeGreaterThan(off.ehp);
  });
});
