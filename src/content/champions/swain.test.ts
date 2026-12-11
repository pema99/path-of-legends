import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { autoRanks } from '../../model/ranks';
import { swain } from './swain';

/** Level 18 Swain, max ranks, Needlessly Large Rod (65 AP), no runes or AP shards. */
function setup(options: Record<string, unknown> = {}) {
  const i = defaultInput();
  i.champion = 'Swain';
  i.level = 18;
  i.ranks = autoRanks(18, swain.defaultMaxOrder, swain);
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: ['abilityHaste', 'healthScaling', 'health'] };
  i.options = { 'kit:Swain': options as never };
  return i;
}
function combo(actions: string[], options: Record<string, unknown> = {}) {
  const i = setup(options);
  i.scenario.combo = actions as never;
  const ev = evaluate(i, { combo: true });
  expect(ev.sheet.total.ap).toBe(65);
  return ev.combo!;
}
const row = (r: ReturnType<typeof combo>, source: string) => r.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Swain', () => {
  it("Death's Hand: first bolt full, each further bolt 25%", () => {
    const first = 180 + 0.45 * 65;
    expect(row(combo(['Q'], { qBolts: 1 }), "Q · Death's Hand")!.raw).toBeCloseTo(first, 6);
    expect(row(combo(['Q'], { qBolts: 5 }), "Q · Death's Hand")!.raw).toBeCloseTo(2 * first, 6);
  });

  it('Vision of Empire and Nevermove at rank 5', () => {
    const r = combo(['W', 'E']);
    expect(row(r, 'W · Vision of Empire')!.raw).toBeCloseTo(250 + 0.6 * 65, 6);
    expect(row(r, 'E · Nevermove')!.raw).toBeCloseTo(250 + 0.7 * 65, 6);
  });

  it('Demonflare recast pressed early waits for the 2 s unlock', () => {
    // 5 s form: the automatic Demonflare at the end is still on its 8 s cooldown.
    const r = combo(['R', 'R'], { rDuration: 5 });
    const flare = row(r, 'R · Demonflare')!;
    expect(flare.count).toBe(1);
    expect(flare.raw).toBeCloseTo(350 + 0.4 * 65, 6);
    expect(r.duration).toBeGreaterThanOrEqual(2.25 - 1e-9);
    // 10 s form: a second, automatic Demonflare when it ends, 8 s after the first.
    expect(row(combo(['R', 'R'], { rDuration: 10 }), 'R · Demonflare')!.count).toBe(2);
  });

  it('Soul Fragments add 15 health each', () => {
    const a = evaluate(setup({ fragments: 0 }), {}).sheet.total.health;
    const b = evaluate(setup({ fragments: 20 }), {}).sheet.total.health;
    expect(b - a).toBeCloseTo(300, 6);
  });
});
