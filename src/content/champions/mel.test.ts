import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Mel, max ranks, no items/runes/shards: 0 AP. */
function input(combo: string[], opts: Record<string, unknown> = {}, healthPct = 100): CalcInput {
  const i = defaultInput();
  i.champion = 'Mel';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18, startHealthPct: healthPct };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Mel': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');
const noExec = { execute: false };

describe('Mel kit', () => {
  it('Radiant Barrage rank 5: 60 + 9 × 26 = 294 magic (wiki maximum)', () => {
    const q = row(run(input(['Q'], noExec)), 'Q · Radiant Barrage')!;
    expect(q.count).toBe(10);
    expect(q.raw).toBeCloseTo(294, 6);
    expect(row(run(input(['Q'], { ...noExec, qHits: 4 })), 'Q · Radiant Barrage')!.raw).toBeCloseTo(60 + 3 * 26, 6);
  });

  it('Searing Brilliance: an ability cast gives 3 projectiles of 30 magic at level 18 on the next attack', () => {
    const p = row(run(input(['Q', 'AA'], noExec)), 'P · Searing Brilliance')!;
    expect(p.count).toBe(3);
    expect(p.raw).toBeCloseTo(90, 6);
    expect(row(run(input(['AA'], noExec)), 'P · Searing Brilliance')).toBeUndefined();
  });

  it('Golden Eclipse rank 3: 275 + 10 per Overwhelm stack (10 explosions + attack + 3 projectiles)', () => {
    const r = row(run(input(['Q', 'AA', 'R'], noExec)), 'R · Golden Eclipse')!;
    expect(r.raw).toBeCloseTo(275 + 14 * 10, 6);
    // Needs Overwhelm on the target.
    expect(row(run(input(['R'], noExec)), 'R · Golden Eclipse')).toBeUndefined();
  });

  it('Overwhelm executes a low target for 80 + 5 per stack (R rank 3); not at full health', () => {
    expect(row(run(input(['Q'])), 'P · Overwhelm')).toBeUndefined();
    const ow = row(run(input(['Q'], {}, 8)), 'P · Overwhelm')!;
    expect(ow.count).toBe(1);
    const stacks = (ow.raw - 80) / 5;
    expect(stacks).toBeCloseTo(Math.round(stacks), 6);
    expect(stacks).toBeGreaterThanOrEqual(1);
    expect(stacks).toBeLessThan(10);
  });
});
