import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Heimerdinger, max ranks, no items/runes/shards: 0 AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Heimerdinger';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Heimerdinger': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Heimerdinger kit', () => {
  it('Micro-Rockets rank 5: 150 + 4 × 30 = 270 to one champion', () => {
    const ev = run(input(['W'], { turrets: 0 }));
    expect(row(ev, 'W · Micro-Rockets')!.raw).toBeCloseTo(150, 6);
    expect(row(ev, 'W · Micro-Rockets (extra)')!.raw).toBeCloseTo(120, 6);
  });

  it('Electron Storm rank 5 deals 220 and fires every turret beam (120 each)', () => {
    const ev = run(input(['E'], { turrets: 3 }));
    expect(row(ev, 'E · Electron Storm')!.raw).toBeCloseTo(220, 6);
    const beam = row(ev, 'Q · Turret beam')!;
    expect(beam.count).toBe(3);
    expect(beam.raw).toBeCloseTo(360, 6);
    expect(row(run(input(['E'], { turrets: 0 })), 'Q · Turret beam')).toBeUndefined();
    // Micro-Rockets charge beams 20% per rocket: 3 rockets aren't enough.
    expect(row(run(input(['W'], { turrets: 3, wRockets: 3 })), 'Q · Turret beam')).toBeUndefined();
  });

  it('Turrets attack for 23 magic each, 1.75 times per second (wiki)', () => {
    const ev = run(input(['AA', 'AA', 'AA'], { turrets: 2 }));
    const t = row(ev, 'Q · Turret attacks')!;
    expect(t.raw / t.count).toBeCloseTo(23, 6);
    expect(t.count % 2).toBe(0);
  });

  it('UPGRADE!!! rank 3: Rocket Swarm 892, Lightning Grenade 300', () => {
    const w = run(input(['R'], { turrets: 0 }));
    const total = (row(w, 'R · Rocket Swarm')?.raw ?? 0) + (row(w, 'R · Rocket Swarm (extra)')?.raw ?? 0);
    expect(total).toBeCloseTo(892, 6);
    expect(row(run(input(['R'], { turrets: 0, rSpell: 'E' })), 'R · Lightning Grenade')!.raw).toBeCloseTo(300, 6);
    expect(row(run(input(['R'], { turrets: 0, rSpell: 'Q' })), 'R · Apex Turret')!.raw).toBeGreaterThan(0);
  });
});
