import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Poppy, max ranks, no runes. */
function input(combo: string[], opts: Record<string, unknown> = {}, items: number[] = []): CalcInput {
  const i = defaultInput();
  i.champion = 'Poppy';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Poppy': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Poppy kit', () => {
  it('Hammer Shock rank 5: 130 + 75% bonus AD + 9% max health, twice', () => {
    const ev = run(input(['Q']));
    const one = 130 + 0.75 * bonus(ev.sheet, 'ad') + 0.09 * ev.target.maxHealth;
    expect(row(ev, 'Q · Hammer Shock')!.raw).toBeCloseTo(one, 6);
    expect(row(ev, 'Q · Hammer Shock (rupture)')!.raw).toBeCloseTo(one, 6);
    expect(row(run(input(['Q'], { qSecondHit: false })), 'Q · Hammer Shock (rupture)')).toBeUndefined();
  });

  it('Iron Ambassador: +180 magic on the first attack at level 18, then on an 8 s cooldown', () => {
    const ev = run(input(['AA', 'AA', 'AA']));
    const p = row(ev, 'Passive · Iron Ambassador')!;
    expect(p.count).toBe(1);
    expect(p.raw).toBeCloseTo(180, 6);
  });

  it('Keeper’s Verdict rank 3: 200 + 45% bonus AD quick, 400 + 90% bonus AD charged', () => {
    const quick = run(input(['R']));
    expect(row(quick, 'R · Keeper’s Verdict')!.raw).toBeCloseTo(200 + 0.45 * bonus(quick.sheet, 'ad'), 6);
    const charged = run(input(['R'], { rCharged: true }));
    expect(row(charged, 'R · Keeper’s Verdict')!.raw).toBeCloseTo(400 + 0.9 * bonus(charged.sheet, 'ad'), 6);
  });

  it('Steadfast Presence: +16% total armor and MR once W is learned; buckler shield 20% max health', () => {
    const ev = run(input([], { bucklerShield: true }));
    const noW = input([], { bucklerShield: false });
    noW.ranks = { Q: 5, W: 0, E: 5, R: 3 };
    const base = run(noW);
    expect(ev.sheet.total.armor / base.sheet.total.armor).toBeCloseTo(1.16, 6);
    expect(ev.sheet.total.mr / base.sheet.total.mr).toBeCloseTo(1.16, 6);
    expect(ev.ehp!.shield).toBeCloseTo(0.2 * ev.sheet.total.health, 6);
  });
});
