import { describe, expect, it } from 'vitest';
import type { ActionId } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { autoRanks } from '../../model/ranks';
import { thresh } from './thresh';

/** Level 18 Thresh, max ranks, Needlessly Large Rod (65 AP), no runes or AP shards. */
function setup(combo: ActionId[], options: Record<string, unknown> = { soulMode: 'fixed', souls: 0 }) {
  const i = defaultInput();
  i.champion = 'Thresh';
  i.level = 18;
  i.ranks = autoRanks(18, thresh.defaultMaxOrder, thresh);
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: ['moveSpeed', 'healthScaling', 'health'] };
  i.options = { 'kit:Thresh': options as never };
  i.settings = { gameMinute: 20 };
  i.scenario.combo = combo;
  return evaluate(i, { combo: true, ehp: true });
}
const row = (ev: ReturnType<typeof setup>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield')!;

describe('Thresh', () => {
  it('Death Sentence, Flay and The Box at max rank with 65 AP', () => {
    const ev = setup(['Q', 'E', 'R']);
    expect(ev.sheet.total.ap).toBe(65);
    expect(row(ev, 'Q · Death Sentence').raw).toBeCloseTo(300 + 0.9 * 65, 6);
    expect(row(ev, 'E · Flay').raw).toBeCloseTo(245 + 0.6 * 65, 6);
    expect(row(ev, 'R · The Box').raw).toBeCloseTo(500 + 65, 6);
  });

  it('souls from game time: armor, AP and lantern shield', () => {
    const base = setup([]);
    const ev = setup([], {}); // default: 1.5 souls/min × 20 min = 30 souls
    expect(ev.sheet.total.ap - base.sheet.total.ap).toBe(30);
    expect(ev.sheet.total.armor - base.sheet.total.armor).toBe(30);
    expect(ev.ehp!.shield).toBe(130 + 2 * 30);
    expect(setup([], { soulMode: 'fixed', souls: 0, lanternShield: false }).ehp!.shield).toBe(0);
  });

  it('Flay: first attack fully charged, then charge from the time between attacks', () => {
    const ev = setup(['AA', 'AA'], { soulMode: 'fixed', souls: 10 });
    const ad = ev.sheet.total.ad;
    const flay = row(ev, 'E · Flay empowered attack');
    expect(flay.count).toBe(2);
    const aa = ev.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
    const second = 1.7 * 10 + ((aa[1] - aa[0]) / 10) * 2.1 * ad;
    expect(flay.raw).toBeCloseTo(1.7 * 10 + 2.1 * ad + second, 6);
    const cold = row(setup(['AA'], { soulMode: 'fixed', souls: 10, flayCharged: false }), 'E · Flay empowered attack');
    expect(cold.raw).toBeCloseTo(17, 6);
  });
});

describe('Thresh Shackled', () => {
  it('without the recast, no attacks for 1.5 s after Death Sentence hits', () => {
    const aaAfterQ = (opts: Record<string, unknown>) =>
      setup(['Q', 'AA'], { soulMode: 'fixed', souls: 0, ...opts }).combo!.timeline.find((x) => x.action === 'AA')!.t;
    expect(aaAfterQ({})).toBeCloseTo(0.5, 6);
    expect(aaAfterQ({ qRecast: false })).toBeCloseTo(2, 6);
  });
});
