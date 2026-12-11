import { describe, expect, it } from 'vitest';
import { bonus, type StatSheet } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { qCastTime, qDamage } from './nilah';

/** Level 18 Nilah, max ranks, no items/runes: no crit. */
function input(combo: string[], items: number[] = []): CalcInput {
  const i = defaultInput();
  i.champion = 'Nilah';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');
const sheet = (ad: number, critChance: number, critDamage: number, attackSpeed = 0) =>
  ({ total: { ad, critChance, critDamage, attackSpeed } }) as unknown as StatSheet;

describe('Nilah kit', () => {
  it('Formless Blade rank 5: 40 (+100% AD), +70% at full crit (+91% with +30% crit damage)', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Formless Blade')!.raw).toBeCloseTo(40 + ev.sheet.total.ad, 6);
    expect(qDamage(5, sheet(100, 100, 0))).toBeCloseTo(140 * 1.7, 6);
    expect(qDamage(5, sheet(100, 100, 30))).toBeCloseTo(140 * 1.91, 6);
    expect(qCastTime(sheet(0, 0, 0, 0))).toBeCloseTo(0.35, 6);
    expect(qCastTime(sheet(0, 0, 0, 100))).toBeCloseTo(0.28, 6);
  });

  it('Formless Blade passive: 0.3% armor penetration per 1% crit chance', () => {
    const ev = run(input(['AA'], [3031]));
    expect(ev.sheet.total.critChance).toBeGreaterThan(0);
    expect(ev.sheet.total.armorPenPct).toBeCloseTo(0.3 * ev.sheet.total.critChance, 6);
  });

  it('Slipstream: 100 (+20% bonus AD), two charges then the recharge', () => {
    const ev = run(input(['E', 'E', 'E']));
    const e = row(ev, 'E · Slipstream')!;
    expect(e.raw).toBeCloseTo(3 * (100 + 0.2 * bonus(ev.sheet, 'ad')), 6);
    const ts = ev.combo!.timeline.filter((x) => x.action === 'E').map((x) => x.t);
    expect(ts[1]).toBeCloseTo(0.5, 6);
    expect(ts[2]).toBeCloseTo(12, 6);
  });

  it('Apotheosis rank 3: 4 × 35 (+10% bonus AD) then 325 (+100% bonus AD)', () => {
    const ev = run(input(['R']));
    const b = bonus(ev.sheet, 'ad');
    expect(row(ev, 'R · Apotheosis (whirl)')!.raw).toBeCloseTo(4 * (35 + 0.1 * b), 6);
    expect(row(ev, 'R · Apotheosis')!.raw).toBeCloseTo(325 + b, 6);
  });
});
