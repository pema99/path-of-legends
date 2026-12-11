import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Talon, max ranks, no items/runes/shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Talon';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Talon': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Talon kit', () => {
  it('Noxian Diplomacy rank 5: 145 (+100% bonus AD) leaping, 217.5 crit in melee', () => {
    expect(row(run(input(['Q'], { qMode: 'leap' })), 'Q · Noxian Diplomacy')!.raw).toBeCloseTo(145, 6);
    expect(row(run(input(['Q'], { qMode: 'melee' })), 'Q · Noxian Diplomacy')!.raw).toBeCloseTo(217.5, 6);
    // Default: the first Q leaps, the next one is in melee.
    expect(row(run(input(['Q', 'Q'])), 'Q · Noxian Diplomacy')!.raw).toBeCloseTo(145 + 217.5, 6);
  });

  it('Rake rank 5: 90 out + 180 back; Shadow Assault rank 3: 180 per pass, converging on the next attack', () => {
    const w = run(input(['W']));
    expect(row(w, 'W · Rake')!.raw).toBeCloseTo(90, 6);
    expect(row(w, 'W · Rake (return)')!.raw).toBeCloseTo(180, 6);
    const r = run(input(['R', 'AA']));
    expect(row(r, 'R · Shadow Assault')!.count).toBe(2);
    expect(row(r, 'R · Shadow Assault')!.raw).toBeCloseTo(360, 6);
  });

  it("Blade's End: 3 Wounds + an attack bleed for 280 (level 18) over 2 s", () => {
    const ev = run(input(['W', 'Q', 'AA', 'AA', 'AA']));
    const bleed = row(ev, "Passive · Blade's End")!;
    expect(bleed.count).toBe(16);
    expect(bleed.raw).toBeCloseTo(280, 6);
    // Two Wounds are not enough.
    expect(row(run(input(['W', 'AA', 'AA', 'AA'])), "Passive · Blade's End")).toBeUndefined();
  });
});
