import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { empQBase } from './rengar';

/** Level 18 Rengar, max ranks, no items/runes/shards, no trophies: no bonus AD, nothing crits. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Rengar';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Rengar': { trophies: 0, ...opts } as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Rengar kit', () => {
  it('Savagery rank 5: next attack +160 (+5% AD); empowered at level 18: +240 (+20% AD)', () => {
    const ev = run(input(['Q', 'AA']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'Q · Savagery')!.raw).toBeCloseTo(ad + 160 + 0.05 * ad, 6);
    const emp = run(input(['Q', 'AA'], { startFerocity: 4 }));
    expect(row(emp, 'Q · Savagery (empowered)')!.raw).toBeCloseTo(ad + 240 + 0.2 * ad, 6);
    expect([1, 8, 9, 18].map(empQBase)).toEqual([35, 140, 150, 240]);
  });

  it('Bola Strike rank 5: 235 (+80% bonus AD); empowered at 18: 305; Battle Roar 170 / 220', () => {
    expect(row(run(input(['E'])), 'E · Bola Strike')!.raw).toBeCloseTo(235, 6);
    expect(row(run(input(['E'], { startFerocity: 4 })), 'E · Bola Strike (empowered)')!.raw).toBeCloseTo(305, 6);
    expect(row(run(input(['W'])), 'W · Battle Roar')!.raw).toBeCloseTo(170, 6);
    expect(row(run(input(['W'], { startFerocity: 4 })), 'W · Battle Roar (empowered)')!.raw).toBeCloseTo(220, 6);
  });

  it('Ferocity: the leap and each cast add one; at 4 the next ability is an extra cast ignoring its cooldown', () => {
    // Leap (1), Q (2), E (3), W (4), then an empowered Q right away although Q is recharging.
    const ev = run(input(['AA', 'Q', 'AA', 'E', 'W', 'Q', 'AA']));
    const qs = ev.combo!.timeline.filter((x) => x.action === 'Q').map((x) => x.t);
    expect(qs[1] - qs[0]).toBeLessThan(2);
    expect(row(ev, 'Q · Savagery (empowered)')!.count).toBe(1);
    // Without the opening leap the fourth stack is missing.
    expect(row(run(input(['AA', 'Q', 'AA', 'E', 'W', 'Q', 'AA'], { leapOpener: false })), 'Q · Savagery (empowered)')).toBeUndefined();
  });

  it('Thrill of the Hunt: leap attack +100% AD and −25 armor; Bonetooth: bonus AD +n²%', () => {
    const ev = run(input(['R', 'AA']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'R · Thrill of the Hunt')!.raw).toBeCloseTo(2 * ad, 6);
    const plain = row(run(input(['AA', 'AA'])), 'Basic Attack')!;
    const shredded = row(run(input(['R', 'AA', 'AA'])), 'Basic Attack')!;
    expect(shredded.total).toBeGreaterThan(plain.total / 2);
    const items = input([]);
    items.items = [1036]; // Long Sword: bonus AD
    const base = run(items).sheet;
    items.options = { 'kit:Rengar': { trophies: 5 } as never };
    const five = run(items).sheet;
    expect(five.total.ad - five.base.ad).toBeCloseTo(1.25 * (base.total.ad - base.base.ad), 6);
  });
});
