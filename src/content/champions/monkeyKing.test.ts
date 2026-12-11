import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { stoneSkinArmor } from './monkeyKing';

/** Level 18 Wukong, max ranks, no items/runes: bonus AD 0, no crit. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'MonkeyKing';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:MonkeyKing': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Wukong kit', () => {
  it('Cyclone rank 3: 16% max health + 275% AD per spin, recast for a second spin', () => {
    const ev = run(input(['R']));
    const ad = ev.sheet.total.ad;
    const r = row(ev, 'R · Cyclone')!;
    expect(r.count).toBe(8);
    expect(r.raw).toBeCloseTo(0.16 * ev.target.maxHealth + 2.75 * ad, 6);
    const twice = row(run(input(['R', 'R'])), 'R · Cyclone')!;
    expect(twice.raw).toBeCloseTo(2 * r.raw, 6);
  });

  it('Crushing Blow rank 5: +120 (+50% bonus AD) on the next attack, then −30% armor', () => {
    const ev = run(input(['Q', 'AA']));
    expect(row(ev, 'Q · Crushing Blow')!.raw).toBeCloseTo(120, 6);
    const shredded = row(run(input(['Q', 'AA', 'AA'])), 'Basic Attack')!;
    const plain = row(run(input(['AA', 'AA'])), 'Basic Attack')!;
    expect(shredded.raw).toBeCloseTo(plain.raw, 6);
    expect(shredded.total).toBeGreaterThan(plain.total);
  });

  it('the clone deals 55% damage and copies Cyclone', () => {
    const ev = run(input(['W', 'R']));
    const r = row(ev, 'R · Cyclone')!;
    expect(row(ev, 'R · Clone Cyclone')!.raw).toBeCloseTo(0.55 * r.raw, 6);
    const attacks = row(ev, 'W · Clone attacks')!;
    expect(attacks.raw / attacks.count).toBeCloseTo(0.55 * ev.sheet.total.ad, 6);
    const off = run(input(['W', 'R'], { cloneFights: false }));
    expect(row(off, 'R · Clone Cyclone')).toBeUndefined();
    expect(row(off, 'W · Clone attacks')).toBeUndefined();
  });

  it('Stone Skin: 10 armor at 18, +10 per stack in eHP', () => {
    expect(stoneSkinArmor(18)).toBeCloseTo(10, 6);
    expect(stoneSkinArmor(1)).toBeCloseTo(4.5, 6);
    const none = run(input([], { stoneSkinStacks: 0 }));
    const full = run(input([], { stoneSkinStacks: 5 }));
    expect(full.ehp!.ehp).toBeGreaterThan(none.ehp!.ehp);
  });
});
