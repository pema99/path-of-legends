import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { resonanceBase } from './ekko';

/** Level 18 Ekko, max ranks, no items/runes/shards (0 AP). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Ekko';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Ekko': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Ekko kit', () => {
  it('Timewinder rank 5: 140 out + 140 back; Chronobreak rank 3: 500 (0 AP)', () => {
    const ev = run(input(['Q']));
    expect(ev.sheet.total.ap).toBe(0);
    expect(row(ev, 'Q · Timewinder')!.raw).toBeCloseTo(140, 6);
    expect(row(ev, 'Q · Timewinder (return)')!.raw).toBeCloseTo(140, 6);
    expect(row(run(input(['Q'], { qReturn: false })), 'Q · Timewinder (return)')).toBeUndefined();
    expect(row(run(input(['R'])), 'R · Chronobreak')!.raw).toBeCloseTo(500, 6);
  });

  it('Z-Drive Resonance: third hit procs (140 at 18), then a 4 s lockout on the target', () => {
    expect([1, 5, 6, 7, 18].map(resonanceBase)).toEqual([30, 70, 80, 85, 140]);
    const ev = run(input(['AA', 'AA', 'AA', 'AA', 'AA', 'AA']));
    const p = row(ev, 'Passive · Z-Drive Resonance')!;
    expect(p.raw).toBeCloseTo(140, 6);
    expect(p.count).toBe(1); // six attacks at ~1/s: the lockout blocks a second proc
    // Abilities stack too: Q out + Q back + an attack.
    expect(row(run(input(['Q', 'AA'])), 'Passive · Z-Drive Resonance')!.count).toBe(1);
  });

  it('Phase Dive rank 5 adds 150 magic to the next attack', () => {
    const ev = run(input(['E', 'AA']));
    const e = row(ev, 'E · Phase Dive')!;
    expect(e.count).toBe(1);
    expect(e.raw).toBeCloseTo(150, 6);
  });

  it('Parallel Convergence: 3% missing health on-hit below 30% health; shield 180 in eHP', () => {
    const i = input(['AA']);
    i.enemy = { ...i.enemy, startHealthPct: 20 };
    const ev = run(i);
    expect(row(ev, 'W · Parallel Convergence')!.raw).toBeCloseTo(0.03 * 0.8 * ev.target.maxHealth, 6);
    expect(row(run(input(['AA'])), 'W · Parallel Convergence')).toBeUndefined();
    expect(run(input([])).ehp!.shield).toBeCloseTo(180, 6);
  });
});
