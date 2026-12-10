import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { autoRanks } from '../../model/ranks';
import { rMultiplier, veigar } from './veigar';

/** Level 18 Veigar, max ranks, Needlessly Large Rod (65 AP), no runes or AP shards. */
function setup(options: Record<string, unknown> = { stackMode: 'fixed', stacks: 0 }) {
  const i = defaultInput();
  i.champion = 'Veigar';
  i.level = 18;
  i.ranks = autoRanks(18, veigar.defaultMaxOrder, veigar);
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: ['abilityHaste', 'healthScaling', 'health'] };
  i.options = { 'kit:Veigar': options as never };
  return i;
}
const row = (r: { breakdown: { source: string; raw: number }[] }, source: string) => r.breakdown.find((b) => b.source === source)!;

describe('Veigar', () => {
  it('Baleful Strike and Dark Matter at rank 5 with 65 AP', () => {
    const i = setup();
    i.scenario.combo = ['Q', 'W'];
    const ev = evaluate(i, { combo: true });
    expect(ev.sheet.total.ap).toBe(65);
    expect(row(ev.combo!, 'Q · Baleful Strike').raw).toBeCloseTo(240 + 0.7 * 65, 6);
    expect(row(ev.combo!, 'W · Dark Matter').raw).toBeCloseTo(305 + 1.1 * 65, 6);
  });

  it('stacks from game time give AP and shorten Dark Matter', () => {
    const i = setup({});
    i.settings = { gameMinute: 25 };
    const ev = evaluate(i, {});
    // 8 stacks per minute × 25 minutes = 200 AP; 4 sets of 50 → 8 × 0.9^4 s.
    expect(ev.sheet.total.ap).toBe(265);
    expect(veigar.abilities.W.cooldown(5, ev.sheet)).toBeCloseTo(8 * 0.9 ** 4, 6);
    expect(veigar.abilities.W.cooldown(5)).toBe(8);
  });

  it('Primordial Burst scales with missing health at hit time', () => {
    expect(rMultiplier(1)).toBe(1);
    expect(rMultiplier(0.5)).toBeCloseTo(1.75, 9);
    expect(rMultiplier(0.2)).toBe(2);
    const i = setup();
    i.enemy = { ...i.enemy, startHealthPct: 50 };
    i.scenario.combo = ['R'];
    const ev = evaluate(i, { combo: true });
    expect(row(ev.combo!, 'R · Primordial Burst').raw).toBeCloseTo((325 + 0.75 * 65) * 1.75, 6);
  });
});
