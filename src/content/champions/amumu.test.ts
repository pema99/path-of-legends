import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { tantrumReduction } from './amumu';

/** Level 18 Amumu, max ranks, no items/runes/shards (0 AP, 0 haste). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Amumu';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Amumu': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Amumu kit', () => {
  it('Bandage Toss 170, Tantrum 185, Curse of the Sad Mummy 400 magic at max rank with 0 AP', () => {
    const ev = run(input(['Q', 'E', 'R'], { despair: false }));
    expect(ev.sheet.total.ap).toBe(0);
    expect(row(ev, 'Q · Bandage Toss')!.raw).toBeCloseTo(170, 6);
    expect(row(ev, 'E · Tantrum')!.raw).toBeCloseTo(185, 6);
    expect(row(ev, 'R · Curse of the Sad Mummy')!.raw).toBeCloseTo(400, 6);
    // Nothing was cursed before R (its Curse lands after the damage).
    expect(row(ev, 'Passive · Cursed Touch')).toBeUndefined();
  });

  it('Cursed Touch: 10% of magic damage as true damage after an attack curses the target', () => {
    const ev = run(input(['AA', 'R'], { despair: false }));
    expect(row(ev, 'Passive · Cursed Touch')!.total).toBeCloseTo(40, 6);
  });

  it('Despair ticks 5 + 1% max health every 0.5 s at rank 5', () => {
    const ev = run(input(['E', 'E']));
    const w = row(ev, 'W · Despair')!;
    expect(w.count).toBeGreaterThan(0);
    expect(w.raw / w.count).toBeCloseTo(5 + 0.01 * ev.target.maxHealth, 6);
  });

  it('Bandage Toss has 2 charges: 3 s apart, then the 12 s recharge (rank 5)', () => {
    const ev = run(input(['Q', 'Q', 'Q'], { despair: false }));
    const qs = ev.combo!.timeline.filter((x) => x.action === 'Q').map((x) => x.t);
    expect(qs).toHaveLength(3);
    expect(qs[1] - qs[0]).toBeCloseTo(3, 6);
    expect(qs[2] - qs[0]).toBeCloseTo(12, 6);
    expect(tantrumReduction(5, ev.sheet)).toBeCloseTo(13, 6);
  });
});
