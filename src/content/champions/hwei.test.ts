import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Hwei, max ranks, no items/runes/shards (0 AP). */
function input(combo: string[], opts: Record<string, unknown> = {}, startHealthPct = 100): CalcInput {
  const i = defaultInput();
  i.champion = 'Hwei';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18, startHealthPct };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Hwei': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Hwei kit', () => {
  it('Devastating Fire rank 5: 170 + 7% max health; a second ability cast detonates the Signature (285 at 18)', () => {
    const alone = run(input(['Q']));
    expect(row(alone, 'Q · Devastating Fire')!.raw).toBeCloseTo(170 + 0.07 * alone.target.maxHealth, 6);
    expect(row(alone, 'Passive · Signature')).toBeUndefined();
    const ev = run(input(['E', 'Q']));
    expect(row(ev, 'E · Grim Visage')!.raw).toBeCloseTo(230, 6);
    const sig = row(ev, 'Passive · Signature')!;
    expect(sig.count).toBe(1);
    expect(sig.raw).toBeCloseTo(285, 6);
  });

  it('Severing Bolt rank 5: 160, up to 350% of it with the target’s missing health', () => {
    expect(row(run(input(['Q'], { qSpell: 'QW' })), 'Q · Severing Bolt')!.raw).toBeCloseTo(160, 6);
    expect(row(run(input(['Q'], { qSpell: 'QW' }, 50)), 'Q · Severing Bolt')!.raw).toBeCloseTo(160 * (1 + 2.5 * 0.5), 6);
    // Not isolated: the bonus needs the target immobilized (Grim Visage's fear lands first).
    expect(row(run(input(['Q'], { qSpell: 'QW', qwIsolated: false }, 50)), 'Q · Severing Bolt')!.raw).toBeCloseTo(160, 6);
    const rooted = run(input(['E', 'Q'], { qSpell: 'QW', eSpell: 'EQ', qwIsolated: false }, 50));
    expect(row(rooted, 'Q · Severing Bolt')!.raw).toBeGreaterThan(160);
  });

  it('Stirring Lights adds 60 magic to one hit per later cast; Spiraling Despair rank 3 totals 90 + 450', () => {
    const ev = run(input(['W', 'E', 'Q']));
    const lights = row(ev, 'W · Stirring Lights')!;
    expect(lights.count).toBe(2);
    expect(lights.raw).toBeCloseTo(120, 6);
    const r = run(input(['R']));
    expect(row(r, 'R · Spiraling Despair (aura)')!.raw).toBeCloseTo(90, 6);
    expect(row(r, 'R · Spiraling Despair')!.raw).toBeCloseTo(450, 6);
  });

  it('Pool of Reflection counts as a 260 shield in eHP only when it is the chosen W', () => {
    const base = run(input([])).ehp!.ehp;
    const pool = run(input([], { wSpell: 'WW' })).ehp!.ehp;
    const half = run(input([], { wSpell: 'WW', poolShield: 'initial' })).ehp!.ehp;
    expect(pool).toBeGreaterThan(half);
    expect(half).toBeGreaterThan(base);
  });
});
