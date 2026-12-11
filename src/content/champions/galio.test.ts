import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Galio, max ranks, no items/runes/shards: 0 AP, 0 bonus MR. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Galio';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Galio': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Galio kit', () => {
  it('Colossal Smash at level 18: 115 + 100% AD magic, replacing the attack, every 5 s', () => {
    const ev = run(input(['AA', 'AA']));
    const smash = row(ev, 'P · Colossal Smash')!;
    expect(smash.raw).toBeCloseTo(115 + ev.sheet.total.ad, 6);
    expect(smash.count).toBe(1);
    expect(row(ev, 'Basic Attack')!.count).toBe(1);
  });

  it('Winds of War rank 5: 210 magic + tornado 2% max health per tick (2 ticks by default)', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Winds of War')!.raw).toBeCloseTo(210, 6);
    const t = row(ev, 'Q · Tornado')!;
    expect(t.count).toBe(2);
    expect(t.raw).toBeCloseTo(2 * 0.02 * ev.target.maxHealth, 6);
    expect(row(run(input(['Q'], { tornadoTicks: 4 })), 'Q · Tornado')!.count).toBe(4);
  });

  it('Shield of Durand rank 5: 60 magic on instant release, 180 at full charge; shield and DR in eHP', () => {
    expect(row(run(input(['W'], { wCharge: '0' })), 'W · Shield of Durand')!.raw).toBeCloseTo(60, 6);
    const ev = run(input(['W']));
    expect(row(ev, 'W · Shield of Durand')!.raw).toBeCloseTo(180, 6);
    const off = run(input([], { wShield: false, wReduction: false })).ehp!;
    const on = run(input([])).ehp!;
    expect(on.ehp).toBeGreaterThan(off.ehp);
  });

  it('Justice Punch 240 and Hero’s Entrance 350 magic; ability hits shorten Colossal Smash', () => {
    expect(row(run(input(['E'])), 'E · Justice Punch')!.raw).toBeCloseTo(240, 6);
    expect(row(run(input(['R'])), 'R · Hero’s Entrance')!.raw).toBeCloseTo(350, 6);
    // Smash at t≈0; R lands at 2.75 s (−3 s): the next attack is empowered again.
    expect(row(run(input(['AA', 'R', 'AA'])), 'P · Colossal Smash')!.count).toBe(2);
  });
});
