import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { autoRanks } from '../../model/ranks';
import { soraka } from './soraka';

/** Level 18 Soraka, max ranks, Needlessly Large Rod (65 AP), no runes or AP shards. */
function combo(actions: string[], options: Record<string, unknown> = {}) {
  const i = defaultInput();
  i.champion = 'Soraka';
  i.level = 18;
  i.ranks = autoRanks(18, soraka.defaultMaxOrder, soraka);
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: ['abilityHaste', 'healthScaling', 'health'] };
  i.options = { 'kit:Soraka': options as never };
  i.scenario.combo = actions as never;
  const ev = evaluate(i, { combo: true });
  expect(ev.sheet.total.ap).toBe(65);
  return ev.combo!;
}
const row = (r: ReturnType<typeof combo>, source: string) => r.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Soraka', () => {
  it('Starcall at rank 5 with 65 AP', () => {
    expect(row(combo(['Q']), 'Q · Starcall')!.raw).toBeCloseTo(225 + 0.35 * 65, 6);
  });

  it('Equinox hits on cast and again on eruption', () => {
    const r = combo(['E']);
    expect(row(r, 'E · Equinox')!.raw).toBeCloseTo(170 + 0.4 * 65, 6);
    expect(row(r, 'E · Equinox eruption')!.raw).toBeCloseTo(170 + 0.4 * 65, 6);
  });

  it('Equinox eruption can be turned off', () => {
    const r = combo(['E'], { eRoot: false });
    expect(row(r, 'E · Equinox')).toBeDefined();
    expect(row(r, 'E · Equinox eruption')).toBeUndefined();
  });

  it('Astral Infusion and Wish deal no damage', () => {
    expect(soraka.abilities.W.targetsEnemy).toBe(false);
    expect(soraka.abilities.R.targetsEnemy).toBe(false);
  });
});
