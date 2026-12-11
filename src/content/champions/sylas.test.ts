import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Sylas, max ranks, no items/runes/shards: no AP, nothing crits. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Sylas';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Sylas': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Sylas kit', () => {
  it('Chain Lash rank 5: 120 chains + 280 explosion (+40% / +80% AP)', () => {
    const ev = run(input(['Q']));
    expect(ev.sheet.total.ap).toBe(0);
    expect(row(ev, 'Q · Chain Lash')!.raw).toBeCloseTo(120, 6);
    expect(row(ev, 'Q · Chain Lash (explosion)')!.raw).toBeCloseTo(280, 6);
    expect(row(run(input(['Q'], { qExplosion: false })), 'Q · Chain Lash (explosion)')).toBeUndefined();
  });

  it('Kingslayer 215 and Abduct 280 magic at rank 5 (Abscond deals none)', () => {
    expect(row(run(input(['W'])), 'W · Kingslayer')!.raw).toBeCloseTo(215, 6);
    expect(row(run(input(['E'])), 'E · Abduct')).toBeUndefined();
    expect(row(run(input(['E', 'E'])), 'E · Abduct')!.raw).toBeCloseTo(280, 6);
  });

  it('Petricite Burst: an attack after a cast deals 130% AD magic instead, one charge per cast', () => {
    const ev = run(input(['W', 'AA', 'AA']));
    const p = row(ev, 'P · Petricite Burst')!;
    expect(p.raw).toBeCloseTo(1.3 * ev.sheet.total.ad, 6);
    expect(p.count).toBe(1);
    expect(row(ev, 'Basic Attack')!.count).toBe(1);
    // Charges stack up to 3.
    expect(row(run(input(['E', 'E', 'W', 'Q', 'AA', 'AA', 'AA', 'AA'])), 'P · Petricite Burst')!.count).toBe(3);
    // While charged, attacks are much faster (+125% attack speed).
    const t = (ev2: ReturnType<typeof run>) => ev2.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
    const charged = t(run(input(['W', 'W', 'AA', 'AA'])));
    const plain = t(run(input(['AA', 'AA'])));
    expect(charged[1] - charged[0]).toBeLessThan((plain[1] - plain[0]) * 0.7);
  });

  it('Hijack: no damage by default; the generic stolen ult deals 400 at rank 3 on recast', () => {
    expect(run(input(['R', 'R'])).combo!.breakdown.filter((b) => b.slot === 'R')).toEqual([]);
    const ev = run(input(['R', 'R'], { stolenUlt: 'burst' }));
    expect(row(ev, 'R · Hijacked ultimate')!.raw).toBeCloseTo(400, 6);
    expect(row(run(input(['R'], { stolenUlt: 'burst' })), 'R · Hijacked ultimate')).toBeUndefined();
  });
});
