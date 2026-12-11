import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { lux } from './lux';

/** Level 18 Lux, max ranks, Needlessly Large Rod (65 AP), no runes or shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Lux';
  i.level = 18;
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Lux': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Lux kit', () => {
  it('Light Binding, Lucent Singularity and Final Spark at max rank with 65 AP', () => {
    const ev = run(input(['Q', 'E', 'R']));
    expect(ev.sheet.total.ap).toBe(65);
    expect(row(ev, 'Q · Light Binding')!.raw).toBeCloseTo(240 + 0.75 * 65, 6);
    expect(row(ev, 'E · Lucent Singularity')!.raw).toBeCloseTo(265 + 0.8 * 65, 6);
    expect(row(ev, 'R · Final Spark')!.raw).toBeCloseTo(500 + 1.2 * 65, 6);
  });

  it('Illumination: 200 + 35% AP at level 18, consumed by an attack, not without a mark', () => {
    const ev = run(input(['Q', 'AA', 'AA']));
    const p = row(ev, 'P · Illumination')!;
    expect(p.count).toBe(1);
    expect(p.raw).toBeCloseTo(200 + 0.35 * 65, 6);
    expect(row(run(input(['AA'])), 'P · Illumination')).toBeUndefined();
  });

  it('Final Spark detonates an existing mark and reapplies it for the next attack', () => {
    const ev = run(input(['Q', 'R', 'AA']));
    expect(row(ev, 'P · Illumination')!.count).toBe(2);
    expect(row(run(input(['R'])), 'P · Illumination')).toBeUndefined();
  });

  it('Prismatic Barrier counts both passes in eHP', () => {
    const ev = run(input([]));
    const c = lux.effect.defense!({
      sheet: ev.sheet,
      isMelee: false,
      opt: <T,>() => 'both' as unknown as T,
      setting: <T,>() => 0 as unknown as T,
      rank: (s) => (s === 'W' ? 5 : 0),
    });
    expect(c?.shield).toBeCloseTo(2 * (100 + 0.4 * 65), 6);
  });
});
