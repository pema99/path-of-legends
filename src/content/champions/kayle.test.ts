import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Kayle with max ranks, no items/runes/shards (no AP, no bonus AD, no crit). */
function input(combo: string[], level = 18): CalcInput {
  const i = defaultInput();
  i.champion = 'Kayle';
  i.level = level;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = level >= 16 ? { Q: 5, W: 5, E: 5, R: 3 } : { Q: 5, W: 0, E: 5, R: 0 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Kayle kit', () => {
  it('Radiant Blast rank 5: 180 (+60% bonus AD) (+50% AP), then shreds 15% armor', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Radiant Blast')!.raw).toBeCloseTo(180 + 0.6 * bonus(ev.sheet, 'ad') + 0.5 * ev.sheet.total.ap, 6);
    const after = row(run(input(['Q', 'AA'])), 'Basic Attack')!.total;
    const plain = row(run(input(['AA'])), 'Basic Attack')!.total;
    expect(after).toBeGreaterThan(plain * 1.03);
  });

  it('Starfire Spellblade rank 5: 35 on-hit and 10% missing health on the empowered attack', () => {
    const i = input(['E', 'AA']);
    i.enemy = { ...i.enemy, startHealthPct: 50 };
    const ev = run(i);
    expect(row(ev, 'E · Passive on-hit')!.raw).toBeCloseTo(35, 6);
    expect(row(ev, 'E · Starfire Spellblade')!.raw).toBeCloseTo(0.1 * 0.5 * ev.target.maxHealth, 6);
  });

  it('Fire waves: from the 5th attack at level 11 (20 damage), on every attack at 18 (41)', () => {
    const autos = (n: number) => new Array<string>(n).fill('AA');
    expect(row(run(input(autos(4), 11)), 'Passive · Fire wave')).toBeUndefined();
    const l11 = row(run(input(autos(5), 11)), 'Passive · Fire wave')!;
    expect(l11.count).toBe(1);
    expect(l11.raw).toBeCloseTo(20, 6);
    const l18 = row(run(input(autos(3), 18)), 'Passive · Fire wave')!;
    expect(l18.count).toBe(3);
    expect(l18.raw).toBeCloseTo(3 * 41, 6);
    expect(row(run(input(autos(5), 10)), 'Passive · Fire wave')).toBeUndefined();
  });

  it('Divine Judgment rank 3: 400 (+100% bonus AD) (+70% AP) after 2.5 s', () => {
    const ev = run(input(['R']));
    expect(row(ev, 'R · Divine Judgment')!.raw).toBeCloseTo(400 + bonus(ev.sheet, 'ad') + 0.7 * ev.sheet.total.ap, 6);
    expect(ev.combo!.duration).toBeGreaterThanOrEqual(2.5 - 1e-9);
  });
});
