import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { eggResists } from './anivia';

/** Level 18 Anivia, max ranks, no items/runes/shards (0 AP). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Anivia';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Anivia': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Anivia kit', () => {
  it('Flash Frost 130 + 200 magic at rank 5 with 0 AP', () => {
    const ev = run(input(['Q']));
    expect(ev.sheet.total.ap).toBe(0);
    expect(row(ev, 'Q · Flash Frost')!.raw).toBeCloseTo(130, 6);
    expect(row(ev, 'Q · Flash Frost (detonation)')!.raw).toBeCloseTo(200, 6);
  });

  it('Frostbite 155, doubled to 310 on a target Iced by Flash Frost', () => {
    expect(row(run(input(['E'])), 'E · Frostbite')!.raw).toBeCloseTo(155, 6);
    const ev = run(input(['Q', 'E']));
    expect(row(ev, 'E · Frostbite (Iced)')!.raw).toBeCloseTo(310, 6);
    expect(row(ev, 'E · Frostbite')).toBeUndefined();
  });

  it('Glacial Storm: 30 per 0.5 s tick at rank 3, tripled after 1.5 s, scaled by uptime; Ices when formed', () => {
    // E at 0.25 lands before the storm forms; the second E (4 s later) hits a formed storm.
    const ev = run(input(['R', 'E', 'E'], { stormUptime: 100 }));
    const r = row(ev, 'R · Glacial Storm')!;
    // Ticks at 0.5 and 1.0 are unformed (30), the rest formed (90).
    expect(r.raw).toBeCloseTo(2 * 30 + (r.count - 2) * 90, 6);
    expect(row(ev, 'E · Frostbite')!.count).toBe(1);
    expect(row(ev, 'E · Frostbite (Iced)')!.count).toBe(1);
    const half = row(run(input(['R', 'E', 'E'], { stormUptime: 50 })), 'R · Glacial Storm')!;
    expect(half.raw).toBeCloseTo(r.raw / 2, 6);
  });

  it('Rebirth egg: -40 to +20 resists by level, optional second health pool in eHP', () => {
    expect(eggResists(1)).toBe(-40);
    expect(eggResists(18)).toBe(20);
    const off = run(input([])).ehp!;
    const on = run(input([], { rebirth: true })).ehp!;
    expect(on.ehp).toBeGreaterThan(off.ehp * 2);
  });
});
