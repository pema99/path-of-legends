import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Gangplank, max ranks, no items/runes/shards: no crit, 0 bonus AD, 0 AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Gangplank';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Gangplank': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Gangplank kit', () => {
  it('Parrrley rank 5: 130 + 100% AD physical, without Trial by Fire', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Parrrley')!.raw).toBeCloseTo(130 + ev.sheet.total.ad, 6);
    expect(row(ev, 'P · Trial by Fire')).toBeUndefined();
  });

  it('Trial by Fire at level 18: 250 true damage over 2.5 s (10 ticks), 15 s cooldown', () => {
    const ev = run(input(['AA', 'AA']));
    const burn = row(ev, 'P · Trial by Fire')!;
    expect(burn.count).toBe(10);
    expect(burn.total).toBeCloseTo(250, 6);
  });

  it('Powder Keg rank 5 detonated by Parrrley: Q damage + 155, ignoring 40% armor', () => {
    const ev = run(input(['E', 'Q']));
    const keg = row(ev, 'E · Powder Keg')!;
    const raw = 130 + ev.sheet.total.ad + 155;
    expect(keg.raw).toBeCloseTo(raw, 6);
    expect(keg.total).toBeCloseTo(raw * (100 / (100 + 0.6 * ev.target.armor)), 4);
    expect(row(ev, 'Q · Parrrley')).toBeUndefined();
    // Parrrley claims the keg at cast: an attack landing before the shot burns instead.
    const ev1 = run(input(['E', 'Q', 'AA']));
    expect(row(ev1, 'E · Powder Keg')!.raw).toBeCloseTo(raw, 6);
    expect(row(ev1, 'P · Trial by Fire')!.count).toBe(10);
    // An attack-detonated keg resets Trial by Fire: the next attack burns.
    const ev2 = run(input(['AA', 'E', 'AA', 'AA']));
    expect(row(ev2, 'E · Powder Keg')!.raw).toBeCloseTo(ev2.sheet.total.ad + 155, 6);
    expect(row(ev2, 'P · Trial by Fire')!.count).toBe(20);
  });

  it('Cannon Barrage rank 3: 100 magic per wave, 6 waves by default; Death’s Daughter 300 true', () => {
    const r = row(run(input(['R'])), 'R · Cannon Barrage')!;
    expect(r.count).toBe(6);
    expect(r.raw).toBeCloseTo(600, 6);
    expect(row(run(input(['R'], { deathsDaughter: true })), 'R · Death’s Daughter')!.total).toBeCloseTo(300, 6);
    expect(row(run(input(['R'], { rWaves: 18, fireAtWill: true })), 'R · Cannon Barrage')!.count).toBe(18);
    expect(row(run(input(['R'], { rWaves: 18 })), 'R · Cannon Barrage')!.count).toBe(12);
  });
});
