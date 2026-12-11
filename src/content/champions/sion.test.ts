import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Sion, max ranks, no items/runes/shards: no AP, no bonus AD. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Sion';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Sion': { hpMode: 'fixed', hpFixed: 0, ...opts } as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Sion kit', () => {
  it('Decimating Smash rank 5: 90 (+80% AD) instant to 350 (+240% AD) at 2 s', () => {
    const q = (charge: string) => {
      const ev = run(input(['Q'], { qCharge: charge }));
      return { raw: row(ev, 'Q · Decimating Smash')!.raw, ad: ev.sheet.total.ad };
    };
    const a = q('0');
    expect(a.raw).toBeCloseTo(90 + 0.8 * a.ad, 6);
    const b = q('1');
    expect(b.raw).toBeCloseTo(220 + 1.6 * b.ad, 6);
    const c = q('2');
    expect(c.raw).toBeCloseTo(350 + 2.4 * c.ad, 6);
  });

  it('Soul Furnace rank 5: 140 + 14% target max health after 3 s; shield 120 + 16% max health', () => {
    const ev = run(input(['W']));
    expect(row(ev, 'W · Soul Furnace')!.raw).toBeCloseTo(140 + 0.14 * ev.target.maxHealth, 6);
    expect(ev.combo!.duration).toBeGreaterThanOrEqual(3 - 1e-9);
    expect(ev.ehp!.shield).toBeCloseTo(120 + 0.16 * ev.sheet.total.health, 6);
  });

  it('Soul Furnace bonus health from kills adds max health', () => {
    const base = run(input([])).sheet.total.health;
    expect(run(input([], { hpFixed: 500 })).sheet.total.health).toBeCloseTo(base + 500, 6);
  });

  it('Roar of the Slayer shreds 25% armor; Unstoppable Onslaught rank 3 deals 450–1350', () => {
    const after = row(run(input(['E', 'AA'])), 'Basic Attack')!.total;
    const plain = row(run(input(['AA'])), 'Basic Attack')!.total;
    expect(after).toBeGreaterThan(plain * 1.05);
    expect(row(run(input(['R'], { rCharge: '3' })), 'R · Unstoppable Onslaught')!.raw).toBeCloseTo(1350, 6);
    expect(row(run(input(['R'], { rCharge: '0' })), 'R · Unstoppable Onslaught')!.raw).toBeCloseTo(450, 6);
  });
});
