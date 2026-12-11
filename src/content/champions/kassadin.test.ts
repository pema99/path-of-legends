import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Kassadin, max ranks, no items/runes/shards (0 AP). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Kassadin';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Kassadin': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Kassadin kit', () => {
  it('Null Sphere 185 and Force Pulse 190 magic at rank 5 with 0 AP', () => {
    expect(row(run(input(['Q'])), 'Q · Null Sphere')!.raw).toBeCloseTo(185, 6);
    expect(row(run(input(['E'])), 'E · Force Pulse')!.raw).toBeCloseTo(190, 6);
  });

  it('Nether Blade: 25 on-hit; the empowered attack deals 150 instead', () => {
    const ev = run(input(['AA', 'W', 'AA']));
    expect(row(ev, 'W · Nether Blade')!.raw).toBeCloseTo(25, 6);
    expect(row(ev, 'W · Nether Blade (empowered)')!.raw).toBeCloseTo(150, 6);
    expect(row(ev, 'W · Nether Blade (empowered)')!.count).toBe(1);
  });

  it('Riftwalk rank 3: 110 + 2% max mana, +55 + 1% max mana per stack; chain limit', () => {
    const ev = run(input(['R', 'R', 'R'], { rChain: 5 }));
    const mana = ev.sheet.total.mana;
    const r = row(ev, 'R · Riftwalk')!;
    expect(r.count).toBe(3);
    expect(r.raw).toBeCloseTo(3 * (110 + 0.02 * mana) + 3 * (55 + 0.01 * mana), 6);
    // With the default chain of 3, a fourth Riftwalk waits for the stacks to expire.
    expect(row(run(input(['R', 'R', 'R', 'R'], { rChain: 3 })), 'R · Riftwalk')!.count).toBe(3);
  });

  it('Force Pulse cooldown drops 0.75 s per other ability cast', () => {
    const ev = run(input(['E', 'Q', 'W', 'E']));
    const es = ev.combo!.timeline.filter((x) => x.action === 'E');
    expect(es[1].t).toBeCloseTo(17 - 1.5, 6);
  });
});
