import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Yone, max ranks, no items/runes: no bonus AD, no crit. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Yone';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Yone': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Yone kit', () => {
  it('every second attack deals half its damage as magic', () => {
    const ev = run(input(['AA', 'AA']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'Basic Attack')!.raw).toBeCloseTo(1.5 * ad, 6);
    expect(row(ev, 'Passive · Azakana (magic)')!.raw).toBeCloseTo(0.5 * ad, 6);
  });

  it('Mortal Steel rank 5: 125 (+105% AD); Spirit Cleave rank 5: 50 + 12% max health, split', () => {
    const ev = run(input(['Q', 'W']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'Q · Mortal Steel')!.raw).toBeCloseTo(125 + 1.05 * ad, 6);
    const w = (50 + 0.12 * ev.target.maxHealth) / 2;
    expect(row(ev, 'W · Spirit Cleave (physical)')!.raw).toBeCloseTo(w, 6);
    expect(row(ev, 'W · Spirit Cleave (magic)')!.raw).toBeCloseTo(w, 6);
  });

  it('Soul Unbound rank 5 repeats 35% of the damage dealt as true damage', () => {
    const ev = run(input(['E', 'Q', 'AA']));
    const dealt = row(ev, 'Q · Mortal Steel')!.total + row(ev, 'Basic Attack')!.total;
    expect(row(ev, 'E · Soul Unbound')!.total).toBeCloseTo(0.35 * dealt, 6);
    // Returning early stores nothing that lands after it.
    expect(row(run(input(['E', 'Q', 'AA'], { eDuration: 0.5 })), 'E · Soul Unbound')).toBeUndefined();
  });

  it('Fate Sealed rank 3: 600 (+80% bonus AD), half physical, half magic', () => {
    const ev = run(input(['R']));
    expect(row(ev, 'R · Fate Sealed (physical)')!.raw).toBeCloseTo(300, 6);
    expect(row(ev, 'R · Fate Sealed (magic)')!.raw).toBeCloseTo(300, 6);
  });
});
