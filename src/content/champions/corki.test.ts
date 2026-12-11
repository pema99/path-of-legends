import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Corki, max ranks, no items/runes/shards: no bonus AD, AP or crit. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Corki';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Corki': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Corki kit', () => {
  it('Hextech Munitions: attacks deal 20% AD bonus true damage; Phosphorus Bomb rank 5: 240 magic', () => {
    const ev = run(input(['AA']));
    expect(row(ev, 'P · Hextech Munitions')!.raw).toBeCloseTo(0.2 * ev.sheet.total.ad, 6);
    expect(row(run(input(['Q'])), 'Q · Phosphorus Bomb')!.raw).toBeCloseTo(240, 6);
  });

  it('Missile Barrage rank 3: 280, the 3rd missile doubled; 4 stored, then one per 20 s', () => {
    const ev = run(input(['R', 'R', 'R', 'R', 'R']));
    const small = row(ev, 'R · Missile Barrage')!;
    const big = row(ev, 'R · The Big One')!;
    expect(small.count).toBe(4);
    expect(small.raw).toBeCloseTo(4 * 280, 6);
    expect(big.count).toBe(1);
    expect(big.raw).toBeCloseTo(560, 6);
    const t = ev.combo!.timeline.filter((x) => x.action === 'R').map((x) => x.t);
    expect(t[3]).toBeCloseTo(6, 6); // 2 s between stored missiles
    expect(t[4]).toBeCloseTo(20, 6); // the first recharge started with the first missile
    // Attacks shorten the recharge by 2 s each (no crit chance).
    const withAutos = run(input(['R', 'R', 'R', 'R', 'AA', 'AA', 'AA', 'R']));
    const t2 = withAutos.combo!.timeline.filter((x) => x.action === 'R').map((x) => x.t);
    expect(t2[4]).toBeCloseTo(14, 6);
  });

  it('Gatling Gun rank 5: 280 physical over 16 ticks, shredding armor; Valkyrie: 90 per tick', () => {
    const ev = run(input(['E']));
    const e = row(ev, 'E · Gatling Gun')!;
    expect(e.count).toBe(16);
    expect(e.raw).toBeCloseTo(280, 6);
    const plain = row(run(input(['AA'])), 'Basic Attack')!.total;
    const shredded = row(run(input(['E', 'AA'])), 'Basic Attack')!.total;
    expect(shredded).toBeGreaterThan(plain);
    const w = row(run(input(['W'])), 'W · Valkyrie')!;
    expect(w.count).toBe(3); // default 3 ticks
    expect(w.raw).toBeCloseTo(270, 6);
  });
});
