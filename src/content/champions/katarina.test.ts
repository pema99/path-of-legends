import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Katarina, max ranks, no items/runes/shards: no AP, no bonus AD. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Katarina';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Katarina': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Katarina kit', () => {
  it('Bouncing Blade rank 5: 220 magic; its Dagger is picked up for Sinister Steel (240 at level 18)', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Bouncing Blade')!.raw).toBeCloseTo(220, 6);
    expect(row(ev, 'P · Sinister Steel')!.raw).toBeCloseTo(240.015, 3);
    expect(row(run(input(['Q'], { pickup: false })), 'P · Sinister Steel')).toBeUndefined();
  });

  it('Shunpo rank 5: 60 + 40% AD magic', () => {
    const ev = run(input(['E']));
    expect(row(ev, 'E · Shunpo')!.raw).toBeCloseTo(60 + 0.4 * ev.sheet.total.ad, 6);
  });

  it('Death Lotus rank 3: 15 daggers of 50 magic over the full channel', () => {
    const e = row(run(input(['R'])), 'R · Death Lotus')!;
    expect(e.count).toBe(15);
    expect(e.raw).toBeCloseTo(750, 6);
    expect(row(run(input(['R'], { rChannel: 1 })), 'R · Death Lotus')!.count).toBe(6);
  });

  it('Picking up a Dagger refunds 96% of Shunpo at level 18', () => {
    const ev = run(input(['E', 'W', 'E']));
    const es = ev.combo!.timeline.filter((x) => x.action === 'E');
    expect(es).toHaveLength(2);
    // The W Dagger lands at ~1.25 s; without the refund the second E would wait ~8 s.
    expect(es[1].t).toBeLessThan(2);
    const noPickup = run(input(['E', 'W', 'E'], { pickup: false })).combo!.timeline.filter((x) => x.action === 'E');
    expect(noPickup[1].t).toBeGreaterThan(7);
  });
});
