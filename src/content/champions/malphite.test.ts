import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { malphite } from './malphite';

/** Level 18 Malphite, max ranks, Needlessly Large Rod (65 AP), no runes or shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Malphite';
  i.level = 18;
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Malphite': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Malphite kit', () => {
  it('Thunderclap passive: +30% armor, tripled (+90%) with Granite Shield', () => {
    const off = run(input([], { graniteShield: false })).sheet;
    expect(off.total.armor).toBeCloseTo(off.base.armor * 1.3, 6);
    const on = run(input([])).sheet;
    expect(on.total.armor).toBeCloseTo(on.base.armor * 1.9, 6);
  });

  it('Seismic Shard, Ground Slam and Unstoppable Force at max rank', () => {
    const ev = run(input(['Q', 'E', 'R']));
    const { ap, armor } = ev.sheet.total;
    expect(ap).toBe(65);
    expect(row(ev, 'Q · Seismic Shard')!.raw).toBeCloseTo(270 + 0.6 * 65, 6);
    expect(row(ev, 'E · Ground Slam')!.raw).toBeCloseTo(200 + 0.4 * armor + 0.6 * 65, 6);
    expect(row(ev, 'R · Unstoppable Force')!.raw).toBeCloseTo(400 + 0.9 * 65, 6);
  });

  it('Thunderclap empowers the next attack once and resets the attack timer', () => {
    const ev = run(input(['AA', 'W', 'AA', 'AA']));
    const w = row(ev, 'W · Thunderclap')!;
    expect(w.count).toBe(1);
    expect(w.raw).toBeCloseTo(70 + 0.2 * 65 + 0.15 * ev.sheet.total.armor, 6);
    const gap = (e: ReturnType<typeof run>) => {
      const t = e.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
      return t[1] - t[0];
    };
    // W right after the first attack: the second starts after the windup, not a full attack period.
    expect(gap(ev)).toBeLessThan(0.5 * gap(run(input(['AA', 'AA']))));
  });

  it('Granite Shield: 10% max health in eHP', () => {
    const ev = run(input([]));
    const c = malphite.effect.defense!({
      sheet: ev.sheet,
      isMelee: true,
      opt: <T,>() => true as unknown as T,
      setting: <T,>() => 0 as unknown as T,
      rank: () => 5,
    });
    expect(c?.shield).toBeCloseTo(0.1 * ev.sheet.total.health, 6);
  });
});
