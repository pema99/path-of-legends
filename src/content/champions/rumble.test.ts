import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { overheatAS } from './rumble';

/** Level 18 Rumble, max ranks, no items/runes/shards: no AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Rumble';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Rumble': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Rumble kit', () => {
  it('Flamespitter rank 5: 150 (+8% max health) over 12 ticks, 15 ticks at most; Danger Zone ×1.5', () => {
    const cold = run(input(['Q'], { startHeat: 0 }));
    const hp = cold.target.maxHealth;
    const q = row(cold, 'Q · Flamespitter')!;
    expect(q.count).toBe(15);
    expect(q.raw).toBeCloseTo(((150 + 0.08 * hp) * 15) / 12, 6);
    const hot = row(run(input(['Q'], { startHeat: 50 })), 'Q · Flamespitter (Danger Zone)')!;
    expect(hot.raw).toBeCloseTo(((150 + 0.08 * hp) * 15 * 1.5) / 12, 6);
    // One second in the flames: 4 ticks + 3 lingering.
    expect(row(run(input(['Q'], { startHeat: 0, qSeconds: 1 })), 'Q · Flamespitter')!.count).toBe(7);
  });

  it('Heat: Danger Zone from 50 Heat, 20 per basic ability', () => {
    // 20 → W (40) → decays 10/s after 4 s idle: 20 at 6 s → W (40) → E at 40, not Danger Zone.
    const ev = run(input(['W', 'W', 'E'], { startHeat: 20 }));
    expect(row(ev, 'E · Electro Harpoon')!.raw).toBeCloseTo(155, 6);
    const ev2 = run(input(['E', 'E'], { startHeat: 30 }));
    // 30 → E (not DZ) 50 → E (DZ).
    expect(row(ev2, 'E · Electro Harpoon')!.raw).toBeCloseTo(155, 6);
    expect(row(ev2, 'E · Electro Harpoon (Danger Zone)')!.raw).toBeCloseTo(155 * 1.5, 6);
  });

  it('Overheat at 150 Heat: no abilities for 4 s, bonus attack speed and on-hit damage', () => {
    const ev = run(input(['E', 'AA', 'Q'], { startHeat: 140 }));
    const hp = ev.target.maxHealth;
    expect(row(ev, 'Passive · Overheated')!.raw).toBeCloseTo(40 + 0.04 * hp, 6);
    expect(row(ev, 'Q · Flamespitter')).toBeUndefined();
    expect(row(ev, 'Q · Flamespitter (Danger Zone)')).toBeUndefined();
    expect(overheatAS(1)).toBeCloseTo(30, 6);
    expect(overheatAS(18)).toBeCloseTo(100, 6);
  });

  it('The Equalizer rank 3: 70 per tick, 2 s in the fire + 1 s lingering = 12 ticks', () => {
    const r = row(run(input(['R'])), 'R · The Equalizer')!;
    expect(r.count).toBe(12);
    expect(r.raw).toBeCloseTo(12 * 70, 6);
  });
});
