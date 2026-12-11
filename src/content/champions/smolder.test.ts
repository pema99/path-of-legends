import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { eBolts } from './smolder';

/** Level 18 Smolder, max ranks, no items/runes/shards: no bonus AD, AP or crit. */
function input(combo: string[], stacks: number, opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Smolder';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Smolder': { stackMode: 'fixed', stacks, ...opts } as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Smolder kit', () => {
  it('Super Scorcher Breath rank 5: 100 physical + 25% × stacks magic', () => {
    const ev = run(input(['Q'], 100));
    expect(row(ev, 'Q · Super Scorcher Breath')!.raw).toBeCloseTo(100, 6);
    expect(row(ev, 'Q · Dragon Practice')!.raw).toBeCloseTo(25, 6);
    expect(row(ev, 'Q · Burn')).toBeUndefined();
  });

  it('225 stacks: 0.5% per 100 stacks max health true burn over 3 s, execute below 6.5%', () => {
    const ev = run(input(['Q'], 300));
    const burn = row(ev, 'Q · Burn')!;
    expect(burn.count).toBe(3);
    expect(burn.raw).toBeCloseTo(0.015 * ev.target.maxHealth, 6);
    const low = input(['Q'], 300);
    low.enemy = { ...low.enemy, startHealthPct: 9 };
    expect(row(run(low), 'Q · Execute')).toBeDefined();
  });

  it('Achooo! rank 5: 100 + explosion 125 + 55% × stacks magic', () => {
    const ev = run(input(['W'], 200));
    expect(row(ev, 'W · Achooo!')!.raw).toBeCloseTo(100, 6);
    expect(row(ev, 'W · Explosion')!.raw).toBeCloseTo(125, 6);
    expect(row(ev, 'W · Dragon Practice')!.raw).toBeCloseTo(110, 6);
  });

  it('Flap, Flap, Flap: 5 + 1 per 100 stacks bolts of 30 (+30% AD) + 8% × stacks', () => {
    expect(eBolts(0)).toBe(5);
    expect(eBolts(299)).toBe(7);
    const ev = run(input(['E'], 250));
    const e = row(ev, 'E · Flap, Flap, Flap')!;
    expect(e.count).toBe(7);
    expect(e.raw).toBeCloseTo(7 * (30 + 0.3 * ev.sheet.total.ad), 6);
    expect(row(ev, 'E · Dragon Practice')!.raw).toBeCloseTo(7 * 0.08 * 250, 6);
    // Mom's center deals 150%.
    expect(row(run(input(['R'], 0, { rSweetspot: true })), 'R · MMOOOMMMM!')!.raw).toBeCloseTo(525, 6);
  });
});
