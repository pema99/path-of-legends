import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { rZap } from './blitzcrank';

/** Level 18 Blitzcrank, max ranks, Needlessly Large Rod (65 AP), no runes or shards: no crits. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Blitzcrank';
  i.level = 18;
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Blitzcrank': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Blitzcrank kit', () => {
  it('Rocket Grab rank 5 is 310 + 120% AP; Static Field active rank 3 is 525 + 100% AP', () => {
    const ev = run(input(['Q', 'R']));
    expect(row(ev, 'Q · Rocket Grab')!.raw).toBeCloseTo(310 + 1.2 * 65, 6);
    expect(row(ev, 'R · Static Field')!.raw).toBeCloseTo(525 + 65, 6);
  });

  it('Power Fist: the attack deals 2 × AD + 25% AP (bonus only without an attack)', () => {
    const ev = run(input(['E', 'AA']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'E · Power Fist')!.raw).toBeCloseTo(2 * ad + 0.25 * 65, 6);
    expect(row(run(input(['E'])), 'E · Power Fist')!.raw).toBeCloseTo(ad + 0.25 * 65, 6);
  });

  it('Static Field passive: one strike per attack (50/100/150 + AP + 2% max mana), none once R is used', () => {
    const ev = run(input(['AA', 'AA', 'AA']));
    const zap = row(ev, 'R · Static Field (passive)')!;
    expect(zap.count).toBe(3);
    expect(zap.raw / 3).toBeCloseTo(150 + 0.5 * 65 + 0.02 * ev.sheet.total.mana, 6);
    expect(rZap(3, ev.sheet)).toBeCloseTo(zap.raw / 3, 6);
    expect(row(run(input(['R', 'AA', 'AA'])), 'R · Static Field (passive)')).toBeUndefined();
  });

  it('Mana Barrier adds a 35% max mana shield to eHP', () => {
    const on = run(input([])).ehp!.ehp;
    const off = run(input([], { manaBarrier: false })).ehp!.ehp;
    expect(on).toBeGreaterThan(off);
  });
});
