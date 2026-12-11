import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { silverStake } from './locke';

/** Level 18 Locke, max ranks, no items/runes/shards: 0 AP. */
function input(combo: string[], opts: Record<string, unknown> = {}, startHealthPct = 100): CalcInput {
  const i = defaultInput();
  i.champion = 'Locke';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18, startHealthPct };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Locke': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Locke kit', () => {
  it('Ritual Nails: 3 × 72 nails, then the attack consumes 3 stacks for 3 × 1.4 × 43', () => {
    const ev = run(input(['Q', 'AA']));
    expect(ev.sheet.total.ap).toBe(0);
    const nails = row(ev, 'Q · Ritual Nails')!;
    expect(nails.count).toBe(3);
    expect(nails.raw).toBeCloseTo(216, 6);
    expect(row(ev, 'Q · Soul Nails')!.raw).toBeCloseTo(180.6, 6);
    // One nail: one stack consumed.
    expect(row(run(input(['Q', 'AA'], { qNails: 1 })), 'Q · Soul Nails')!.raw).toBeCloseTo(43, 6);
  });

  it('Silver Stake: 40 at level 18, +7.14% per 5% missing health, doubled at 70% missing', () => {
    expect(row(run(input(['AA'])), 'P · Silver Stake')!.raw).toBeCloseTo(40, 6);
    expect(row(run(input(['AA'], {}, 30)), 'P · Silver Stake')!.raw).toBeCloseTo(80, 6);
    const sheet = run(input(['AA'])).sheet;
    expect(silverStake(sheet, 0.35)).toBeCloseTo(60, 6);
    expect(silverStake(sheet, 0.9)).toBeCloseTo(80, 6);
  });

  it('Ashen Pursuit: 100 blink + 120 dash at rank 5, the dash applies on-hits', () => {
    const ev = run(input(['E']));
    expect(row(ev, 'E · Ashen Pursuit (blink)')!.raw).toBeCloseTo(100, 6);
    expect(row(ev, 'E · Ashen Pursuit (dash)')!.raw).toBeCloseTo(120, 6);
    expect(row(ev, 'P · Silver Stake')).toBeDefined();
  });

  it('Purgatory deals 300 and executes marked champions below 12% (+0.5% per Sealed stack)', () => {
    const ev = run(input(['R'], {}, 60));
    expect(row(ev, 'R · Purgatory')!.raw).toBeCloseTo(300, 6);
    expect(row(ev, 'R · Execute')).toBeUndefined();
    expect(row(run(input(['R'], {}, 14)), 'R · Execute')).toBeDefined();
    // 30 Sealed Champion stacks raise the threshold to 27%.
    expect(row(run(input(['R'], { sealed: 30 }, 30)), 'R · Execute')).toBeDefined();
  });
});
