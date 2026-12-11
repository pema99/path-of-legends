import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Vladimir, max ranks, no runes/shards. */
function input(combo: string[], opts: Record<string, unknown> = {}, items: number[] = []): CalcInput {
  const i = defaultInput();
  i.champion = 'Vladimir';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Vladimir': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Vladimir kit', () => {
  it('Crimson Pact: 1 AP per 30 bonus health, 1.6 health per AP; with Rabadon’s as on the wiki', () => {
    const belt = run(input([], {}, [1011])).sheet;
    const h = bonus(belt, 'health'); // the pact adds no health from its own AP
    expect(h).toBeGreaterThan(0);
    expect(belt.total.ap).toBeCloseTo(h / 30, 6);
    const cap = run(input([], {}, [1011, 3089])).sheet;
    // Wiki: (30% AP + 4.33% bonus health) bonus AP and (208% AP + 1.6% bonus health) bonus health.
    expect(cap.total.ap).toBeCloseTo(1.3 * (130 + h / 30), 6);
    expect(bonus(cap, 'health')).toBeCloseTo(h + 2.08 * 130 + 1.6 * 0.3 * (h / 30), 6);
  });

  it('Transfusion rank 5: 160, then 296 (×1.85) once Crimson Rush is full', () => {
    const ev = run(input(['Q', 'Q', 'Q']));
    expect(row(ev, 'Q · Transfusion')!.raw).toBeCloseTo(2 * 160, 6);
    expect(row(ev, 'Q · Transfusion (empowered)')!.raw).toBeCloseTo(296, 6);
    expect(row(ev, 'Q · Transfusion (empowered)')!.count).toBe(1);
    expect(row(run(input(['Q'], { rushStart: '2' })), 'Q · Transfusion (empowered)')!.count).toBe(1);
    expect(row(run(input(['Q', 'Q'], { rushStart: '0' })), 'Q · Transfusion (empowered)')).toBeUndefined();
    // Heals 40 per cast, the empowered one +200 at level 18 (full health: no missing-health part).
    expect(ev.combo!.breakdown.find((b) => b.type === 'heal' && b.source === 'Q · Transfusion')!.total).toBeCloseTo(3 * 40 + 200, 6);
  });

  it('Tides of Blood rank 5 charged: 180 + 6% max health; Sanguine Pool 300 + 15% bonus health', () => {
    const ev = run(input(['E', 'W']));
    expect(row(ev, 'E · Tides of Blood')!.raw).toBeCloseTo(180 + 0.06 * ev.sheet.total.health, 6);
    expect(row(ev, 'W · Sanguine Pool')!.count).toBe(4);
    expect(row(ev, 'W · Sanguine Pool')!.raw).toBeCloseTo(300, 6);
    const quick = run(input(['E'], { eCharge: '0' }));
    expect(row(quick, 'E · Tides of Blood')!.raw).toBeCloseTo(90 + 0.015 * quick.sheet.total.health, 6);
  });

  it('Hemoplague: 350 magic, +10% damage taken for 4 s (its own detonation included)', () => {
    const plain = row(run(input(['Q'])), 'Q · Transfusion')!.total;
    const amped = run(input(['R', 'Q']));
    expect(row(amped, 'Q · Transfusion')!.total).toBeCloseTo(plain * 1.1, 6);
    const r = row(amped, 'R · Hemoplague')!;
    expect(r.raw).toBeCloseTo(350, 6);
    const mr = amped.target.mr;
    expect(r.total).toBeCloseTo(350 * 1.1 * (100 / (100 + mr)), 3);
  });
});
