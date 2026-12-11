import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Nasus, max ranks, no items/runes/shards (0 AP, no crit). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Nasus';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Nasus': opts as never };
  i.settings = { ...i.settings, dotTail: true };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');
const casts = (ev: ReturnType<typeof run>, a: string) => ev.combo!.timeline.filter((x) => x.action === a).map((x) => x.t);

describe('Nasus kit', () => {
  it('Siphoning Strike rank 5 with 300 stacks: +410 on the next attack', () => {
    const ev = run(input(['Q', 'AA'], { qStacks: 300 }));
    expect(row(ev, 'Q · Siphoning Strike')!.raw).toBeCloseTo(110 + 300, 6);
    expect(row(ev, 'Basic Attack')!.raw).toBeCloseTo(ev.sheet.total.ad, 6);
  });

  it('Spirit Fire rank 5: 170 initial + 34/s for 5 s', () => {
    const ev = run(input(['E']));
    expect(row(ev, 'E · Spirit Fire')!.raw).toBeCloseTo(170, 6);
    const burn = row(ev, 'E · Spirit Fire (burn)')!;
    expect(burn.count).toBe(5);
    expect(burn.raw).toBeCloseTo(170, 6);
  });

  it('Fury of the Sands rank 3: 5% max health per second for 15 s, capped at 240/s', () => {
    const ev = run(input(['R']));
    expect(row(ev, 'R · Fury of the Sands')!.raw).toBeCloseTo(0.05 * ev.target.maxHealth * 15, 4);
    const tanky = input(['R']);
    tanky.enemy = { ...tanky.enemy, bonusHealth: 10000 };
    expect(row(run(tanky), 'R · Fury of the Sands')!.raw).toBeCloseTo(240 * 15, 4);
  });

  it('Fury of the Sands halves the Siphoning Strike cooldown and adds health/resists to eHP', () => {
    const plain = casts(run(input(['Q', 'AA', 'Q', 'AA'])), 'Q');
    expect(plain[1] - plain[0]).toBeGreaterThanOrEqual(3.5);
    const inR = casts(run(input(['R', 'Q', 'AA', 'Q', 'AA'])), 'Q');
    expect(inR[1] - inR[0]).toBeLessThan(2.5);
    expect(inR[1] - inR[0]).toBeGreaterThanOrEqual(1.75);

    const off = run(input([], { rInEhp: false })).ehp!;
    const on = run(input([], { rInEhp: true })).ehp!;
    expect(on.shield).toBe(600);
    expect(on.armor - off.armor).toBe(70);
    expect(on.mr - off.mr).toBe(70);
  });
});
