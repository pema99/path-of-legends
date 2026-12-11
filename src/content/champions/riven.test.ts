import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Riven, max ranks, no items/runes/shards: no bonus AD, nothing crits. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Riven';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Riven': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Riven kit', () => {
  it('Broken Wings rank 5: three casts of 165 (+80% bonus AD), the third knocks up', () => {
    const ev = run(input(['Q', 'Q', 'Q']));
    expect(row(ev, 'Q · Broken Wings')!.count).toBe(2);
    expect(row(ev, 'Q · Broken Wings')!.raw).toBeCloseTo(2 * 165, 6);
    expect(row(ev, 'Q · Broken Wings (3rd)')!.raw).toBeCloseTo(165, 6);
    // The 13 s cooldown runs from the first cast: a fourth press waits for it.
    const t = run(input(['Q', 'Q', 'Q', 'Q'])).combo!.timeline.filter((x) => x.action === 'Q').map((x) => x.t);
    expect(t[1] - t[0]).toBeCloseTo(0.3125, 6);
    expect(t[3]).toBeGreaterThanOrEqual(13 - 1e-6);
  });

  it('Runic Blade: each cast grants a charge, each attack spends one for 45% AD at level 18', () => {
    const ev = run(input(['Q', 'AA', 'Q', 'AA', 'AA']));
    const ad = ev.sheet.total.ad;
    const p = row(ev, 'Passive · Runic Blade')!;
    expect(p.count).toBe(2);
    expect(p.raw).toBeCloseTo(2 * 0.45 * ad, 6);
    // Three casts, then attacks: at most three charges.
    expect(row(run(input(['E', 'W', 'Q', 'Q', 'AA', 'AA', 'AA', 'AA', 'AA'])), 'Passive · Runic Blade')!.count).toBe(3);
  });

  it('Blade of the Exile: +20% AD; Wind Slash 200 (+55% bonus AD), tripled at 25% health', () => {
    const ev = run(input(['R', 'R']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'R · Wind Slash')!.raw).toBeCloseTo(200 + 0.55 * 0.2 * ad, 6);
    const low = input(['R', 'R']);
    low.enemy = { ...low.enemy, startHealthPct: 25 };
    expect(row(run(low), 'R · Wind Slash')!.raw).toBeCloseTo(3 * (200 + 0.55 * 0.2 * ad), 6);
  });

  it('Ki Burst rank 5 deals 185 physical; Valor shield counts in eHP', () => {
    expect(row(run(input(['W'])), 'W · Ki Burst')!.raw).toBeCloseTo(185, 6);
    expect(run(input([])).ehp!.shield).toBeCloseTo(170, 6);
    expect(run(input([], { eShield: false })).ehp!.shield).toBeCloseTo(0, 6);
  });
});
