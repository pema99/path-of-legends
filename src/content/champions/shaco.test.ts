import { afterEach, describe, expect, it } from 'vitest';
import type { CCKind } from '../../engine/types';
import { kits } from './index';
import { shaco } from './shaco';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Shaco, max ranks, Long Sword (10 AD) + Needlessly Large Rod (65 AP), no runes: no crit. */
function input(combo: string[], opts: Record<string, unknown> = {}, startHealthPct = 100): CalcInput {
  const i = defaultInput();
  i.champion = 'Shaco';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18, startHealthPct };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1036, 1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Shaco': opts as never };
  i.settings = { dotTail: true } as never;
  return i;
}
const run = (i: CalcInput) => {
  const ev = evaluate(i, { combo: true });
  expect(ev.sheet.total.ap).toBe(65);
  expect(bonus(ev.sheet, 'ad')).toBe(10);
  expect(ev.sheet.total.critChance).toBe(0);
  return ev;
};
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Shaco kit', () => {
  it('Two-Shiv Poison rank 5: 170 + 80% bonus AD + 60% AP, ×1.5 below 30% health', () => {
    const plain = 170 + 0.8 * 10 + 0.6 * 65;
    expect(row(run(input(['E'])), 'E · Two-Shiv Poison')!.raw).toBeCloseTo(plain, 6);
    expect(row(run(input(['E'], {}, 25)), 'E · Two-Shiv Poison')!.raw).toBeCloseTo(plain * 1.5, 6);
    // Out of Deceive stealth it Backstabs: + 30 (level 18) + 10% bonus AD + 10% AP.
    expect(row(run(input(['Q', 'E'])), 'E · Two-Shiv Poison')!.raw).toBeCloseTo(plain + 30 + 1 + 6.5, 6);
  });

  it('Deceive attack from behind crits at 160% with its bonus and Backstab', () => {
    const ev = run(input(['Q', 'AA']));
    const ad = ev.sheet.total.ad;
    // (AD + 65 + 60% bonus AD + Backstab 35 + 20% bonus AD) × (1 + 0.6 × 1)
    expect(row(ev, 'Q · Deceive attack')!.raw).toBeCloseTo((ad + 65 + 6 + 35 + 2) * 1.6, 6);
    // Not from behind: bonus damage only, no crit.
    const front = run(input(['Q', 'AA'], { behind: 'never' }));
    expect(row(front, 'Q · Deceive attack')!.raw).toBeCloseTo(ad + 65 + 6, 6);
  });

  it('Backstab has a 3 s per-target cooldown', () => {
    const ev = run(input(['AA', 'AA', 'AA', 'AA', 'AA', 'AA'], { behind: 'always' }));
    const bs = row(ev, 'Basic Attack · Backstab')!;
    const plain = row(ev, 'Basic Attack')!;
    expect(bs.count + plain.count).toBe(6);
    expect(bs.count).toBeGreaterThanOrEqual(2);
    expect(bs.count).toBeLessThan(6);
    expect(bs.raw / bs.count - plain.raw / plain.count).toBeCloseTo(35 + 2, 6);
  });

  it('Jack in the Box and Hallucinate: boxes, clone and explosion', () => {
    const w = row(run(input(['W'], { boxesPerCast: 2, boxAttacks: 4 })), 'W · Jack In The Box')!;
    expect(w.count).toBe(8);
    expect(w.raw / w.count).toBeCloseTo(85 + 0.15 * 65, 6);

    const ev = run(input(['R'], { cloneTime: 6, boxAttacks: 4 }));
    expect(row(ev, 'R · Clone explosion')!.raw).toBeCloseTo(300 + 0.7 * 65, 6);
    const mini = row(ev, 'R · Mini-boxes')!;
    expect(mini.count).toBe(12);
    expect(mini.raw / mini.count).toBeCloseTo(75 + 0.15 * 65, 6);
    const clone = row(ev, 'R · Clone attacks')!;
    expect(clone.count).toBeGreaterThanOrEqual(4);
    expect(clone.raw / clone.count).toBeCloseTo(0.6 * ev.sheet.total.ad, 6);
  });
});

describe('Shaco kit fears', () => {
  afterEach(() => {
    kits.Shaco = shaco;
  });
  it('Jack in the Box and the mini-boxes fear', () => {
    const cc: [CCKind, number][] = [];
    kits.Shaco = { ...shaco, effect: { ...shaco.effect, hooks: { ...shaco.effect.hooks, onCC: (_s, k, d) => void cc.push([k, d]) } } };
    run(input(['W', 'R'], { cloneTime: 2 }));
    expect(cc).toEqual([['fear', 1.5], ['fear', 1]]);
  });
});
