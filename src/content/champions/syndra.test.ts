import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { autoRanks } from '../../model/ranks';
import { splinters, syndra } from './syndra';

/** Level 18 Syndra, max ranks, no runes or AP shards. */
function setup(options: Record<string, unknown>, items = [1058]) {
  const i = defaultInput();
  i.champion = 'Syndra';
  i.level = 18;
  i.ranks = autoRanks(18, syndra.defaultMaxOrder, syndra);
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: ['abilityHaste', 'healthScaling', 'health'] };
  i.options = { 'kit:Syndra': options as never };
  return i;
}
function combo(actions: string[], options: Record<string, unknown> = {}) {
  const i = setup(options);
  i.scenario.combo = actions as never;
  return evaluate(i, { combo: true }).combo!;
}
const row = (r: ReturnType<typeof combo>, source: string) => r.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Syndra', () => {
  it('Dark Sphere and Force of Will (with its 60-Splinter true damage) at rank 5, 65 AP', () => {
    const r = combo(['Q', 'W'], { champSplinters: 0 });
    expect(row(r, 'Q · Dark Sphere')!.raw).toBeCloseTo(230 + 0.7 * 65, 6);
    const w = 190 + 0.65 * 65;
    expect(row(r, 'W · Force of Will')!.raw).toBeCloseTo(w, 6);
    expect(row(r, 'W · Force of Will (true)')!.raw).toBeCloseTo(w * (0.12 + 0.02 * 0.65), 6);
  });

  it('Unleashed Power uses 3 spheres plus those on the field', () => {
    const per = 160 + 0.2 * 65;
    expect(row(combo(['R'], { champSplinters: 0 }), 'R · Unleashed Power')!.raw).toBeCloseTo(3 * per, 6);
    const r = combo(['Q', 'Q', 'R'], { champSplinters: 0 }); // upgraded Q: two charges
    expect(row(r, 'R · Unleashed Power')!.count).toBe(5);
  });

  it('Splinters: 5 per level plus champion hits, capped at 120, where AP is increased by 15%', () => {
    expect(splinters(18, 0)).toBe(85);
    expect(splinters(18, 100)).toBe(120);
    expect(evaluate(setup({ champSplinters: 34 }), {}).sheet.total.ap).toBe(65);
    expect(evaluate(setup({ champSplinters: 35 }), {}).sheet.total.ap).toBeCloseTo(65 * 1.15, 6);
  });

  it('Unleashed Power executes below 15% with 100 Splinters', () => {
    const i = setup({ champSplinters: 15 });
    i.enemy = { ...i.enemy, startHealthPct: 35 };
    i.scenario.combo = ['R'];
    const r = evaluate(i, { combo: true }).combo!;
    expect(row(r, 'R · Execute')).toBeDefined();
    const j = setup({ champSplinters: 0 });
    j.enemy = { ...j.enemy, startHealthPct: 35 };
    j.scenario.combo = ['R'];
    expect(row(evaluate(j, { combo: true }).combo!, 'R · Execute')).toBeUndefined();
  });
});
