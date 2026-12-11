import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { judgmentSpins } from './garen';

/** Level 18 Garen, max ranks, no items/runes/shards: AD is base AD only and nothing crits. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Garen';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Garen': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Garen kit', () => {
  it('Decisive Strike rank 5 adds 150 + 50% AD to the next attack (bonus does not crit)', () => {
    const ev = run(input(['Q', 'AA']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'Q · Decisive Strike')!.raw).toBeCloseTo(ad + 150 + 0.5 * ad, 6);
    expect(row(ev, 'Basic Attack')).toBeUndefined();
    // Without a following attack only the bonus counts.
    const alone = run(input(['Q']));
    expect(row(alone, 'Q · Decisive Strike')!.raw).toBeCloseTo(150 + 0.5 * ad, 6);
  });

  it('Judgment rank 5: 7 + 1 per 25% bonus AS spins of 16 + 52% AD, +25% on the nearest enemy', () => {
    const ev = run(input(['E']));
    const ad = ev.sheet.total.ad;
    const spins = judgmentSpins(ev.sheet);
    expect(spins).toBe(7 + Math.floor(ev.sheet.total.attackSpeed / 25));
    const e = row(ev, 'E · Judgment')!;
    expect(e.count).toBe(spins);
    expect(e.raw).toBeCloseTo(spins * (16 + 0.52 * ad) * 1.25, 6);
    const far = run(input(['E'], { eNearest: false }));
    expect(row(far, 'E · Judgment')!.raw).toBeCloseTo(spins * (16 + 0.52 * ad), 6);
    // After 6 spins the target loses 25% armor: a following attack deals more.
    const after = row(run(input(['E', 'AA'])), 'Basic Attack')!.total;
    const plain = row(run(input(['AA'])), 'Basic Attack')!.total;
    expect(after).toBeGreaterThan(plain * 1.05);
  });

  it('Judgment blocks attacks but not Q; R interrupts the spin', () => {
    const ev = run(input(['E', 'Q', 'AA']));
    const t = (a: string) => ev.combo!.timeline.find((x) => x.action === a)!.t;
    expect(t('Q')).toBeCloseTo(0, 6); // castable mid-spin
    expect(t('AA')).toBeGreaterThanOrEqual(3 - 1e-9); // the empowered attack waits for the spin to end
    expect(row(ev, 'Q · Decisive Strike')!.raw).toBeCloseTo(ev.sheet.total.ad * 1.5 + 150, 6);
    const spins = judgmentSpins(ev.sheet);
    expect(row(run(input(['E', 'R'])), 'E · Judgment')).toBeUndefined();
    expect(row(run(input(['E', 'AA', 'R'])), 'E · Judgment')!.count).toBe(spins);
  });

  it('Demacian Justice rank 3: 275 + 35% missing health true damage', () => {
    expect(row(run(input(['R'])), 'R · Demacian Justice')!.total).toBeCloseTo(275, 6);
    const i = input(['R']);
    i.enemy = { ...i.enemy, startHealthPct: 40 };
    const ev = run(i);
    expect(row(ev, 'R · Demacian Justice')!.total).toBeCloseTo(275 + 0.35 * 0.6 * ev.target.maxHealth, 6);
  });

  it('Courage active adds damage reduction and shield to eHP as an option', () => {
    const off = run(input([], { courageActive: 'off' })).ehp!;
    const dr = run(input([], { courageActive: 'dr' })).ehp!;
    const full = run(input([], { courageActive: 'full' })).ehp!;
    // 41% damage reduction at rank 5 (shield: 145 + 18% bonus health, 0 here).
    expect(dr.ehp).toBeCloseTo(off.ehp / (1 - 0.41), 3);
    expect(full.shield).toBeCloseTo(145, 6);
    expect(full.ehp).toBeGreaterThan(dr.ehp);
  });
});
