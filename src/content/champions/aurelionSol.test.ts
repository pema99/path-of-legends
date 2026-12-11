import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { executeThreshold } from './aurelionSol';

/** Level 18 Aurelion Sol, max ranks, no runes. */
function input(combo: string[], items: number[] = [], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'AurelionSol';
  i.level = 18;
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:AurelionSol': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, dps: false });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('AurelionSol kit', () => {
  it('Singularity rank 5 over 5 s: 170 + 80% AP; Falling Star rank 3: 350 + 75% AP (Skies ×1.25)', () => {
    const ev = run(input(['E', 'R'], [3089], { eSeconds: 5, eExecute: false }));
    const ap = ev.sheet.total.ap;
    expect(row(ev, 'E · Singularity')!.raw).toBeCloseTo(170 + 0.8 * ap, 6);
    expect(row(ev, 'R · Falling Star')!.raw).toBeCloseTo(350 + 0.75 * ap, 6);
    const skies = run(input(['R'], [3089], { skies: true }));
    expect(row(skies, 'R · The Skies Descend')!.raw).toBeCloseTo(1.25 * (350 + 0.75 * ap), 6);
  });

  it('Breath of Light rank 5, 3.25 s: 105 (+55% AP)/s and 3 bursts of 100 (+30% AP) + 0.031% max HP per Stardust', () => {
    const ev = run(input(['Q'], [3089], { stardust: 100 }));
    const ap = ev.sheet.total.ap;
    expect(row(ev, 'Q · Breath of Light')!.raw).toBeCloseTo(3.25 * (105 + 0.55 * ap), 6);
    const burst = row(ev, 'Q · Burst')!;
    expect(burst.count).toBe(3);
    expect(burst.raw).toBeCloseTo(3 * (100 + 0.3 * ap + 0.031 * ev.target.maxHealth), 6);
  });

  it('Singularity executes below 5% + 2.6% per 100 Stardust', () => {
    expect(executeThreshold(0)).toBeCloseTo(0.05, 9);
    expect(executeThreshold(100)).toBeCloseTo(0.076, 9);
    const low = input(['E'], [], { stardust: 100 });
    low.enemy.startHealthPct = 7;
    expect(row(run(low), 'E · Execute')).toBeDefined();
    const off = input(['E'], [], { stardust: 100, eExecute: false });
    off.enemy.startHealthPct = 7;
    expect(row(run(off), 'E · Execute')).toBeUndefined();
  });
});
