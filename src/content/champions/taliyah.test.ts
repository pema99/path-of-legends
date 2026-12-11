import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { autoRanks } from '../../model/ranks';
import { taliyah } from './taliyah';

/** Level 18 Taliyah, max ranks, Needlessly Large Rod (65 AP), no runes or AP shards. */
function combo(actions: string[], options: Record<string, unknown> = {}) {
  const i = defaultInput();
  i.champion = 'Taliyah';
  i.level = 18;
  i.ranks = autoRanks(18, taliyah.defaultMaxOrder, taliyah);
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: ['abilityHaste', 'healthScaling', 'health'] };
  i.options = { 'kit:Taliyah': options as never };
  i.scenario.combo = actions as never;
  const ev = evaluate(i, { combo: true });
  expect(ev.sheet.total.ap).toBe(65);
  return ev.combo!;
}
const row = (r: ReturnType<typeof combo>, source: string) => r.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Taliyah', () => {
  it('Threaded Volley: all five shards = 260% of one rock (325 + 130% AP at rank 5)', () => {
    expect(row(combo(['Q'], { qShards: 5 }), 'Q · Threaded Volley')!.raw).toBeCloseTo(325 + 1.3 * 65, 6);
    expect(row(combo(['Q'], { qShards: 1 }), 'Q · Threaded Volley')!.raw).toBeCloseTo(125 + 0.5 * 65, 6);
  });

  it('Worked Ground boulder deals 180%', () => {
    expect(row(combo(['Q'], { qGround: 'worked' }), 'Q · Boulder')!.raw).toBeCloseTo(225 + 0.9 * 65, 6);
    const r = combo(['Q', 'Q'], { qGround: 'alternate' });
    expect(row(r, 'Q · Threaded Volley')).toBeDefined();
    expect(row(r, 'Q · Boulder')).toBeDefined();
  });

  it('Unraveled Earth, and Seismic Shove throwing the target through its stones', () => {
    const r = combo(['E', 'W'], { stones: 4 });
    expect(row(r, 'E · Unraveled Earth')!.raw).toBeCloseTo(250 + 0.7 * 65, 6);
    expect(row(r, 'E · Stone detonation')!.raw).toBeCloseTo(2.5 * (90 + 0.3 * 65), 6);
    expect(row(combo(['W', 'E']), 'E · Stone detonation')!.raw).toBeCloseTo(1.75 * (90 + 0.3 * 65), 6);
    expect(row(combo(['E']), 'E · Stone detonation')).toBeUndefined();
  });
});
