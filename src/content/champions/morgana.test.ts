import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Morgana, max ranks, no items/runes: 0 AP, no haste. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Morgana';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Morgana': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Morgana kit', () => {
  it('Dark Binding rank 5: 300 magic damage', () => {
    expect(row(run(input(['Q'])), 'Q · Dark Binding')!.raw).toBeCloseTo(300, 6);
  });

  it('Soul Shackles rank 3: 350 on cast and 350 more when the tether holds', () => {
    const ev = run(input(['R']));
    expect(row(ev, 'R · Soul Shackles')!.raw).toBeCloseTo(350, 6);
    expect(row(ev, 'R · Soul Shackles stun')!.raw).toBeCloseTo(350, 6);
    expect(row(run(input(['R'], { rTether: false })), 'R · Soul Shackles stun')).toBeUndefined();
  });

  it('Tormented Shadow rank 5: 35 per tick at full health, up to double by missing health', () => {
    const ev = run(input(['W'], { wTicks: 10 }));
    const w = row(ev, 'W · Tormented Shadow')!;
    expect(w.count).toBe(10);
    expect(w.raw).toBeGreaterThan(350);
    expect(w.raw).toBeLessThan(700);
    const low = input(['W'], { wTicks: 1 });
    low.enemy = { ...low.enemy, startHealthPct: 50 };
    expect(row(run(low), 'W · Tormented Shadow')!.raw).toBeCloseTo(35 * 1.5, 6);
  });

  it('Soul Siphon: each tick refunds 5% of Tormented Shadow’s cooldown', () => {
    const ev = run(input(['W', 'W'], { wTicks: 10 }));
    const casts = ev.combo!.timeline.filter((x) => x.action === 'W');
    // 10 ticks refund 6 s of the 12 s cooldown; the last tick lands at 4.75 s.
    expect(casts[1].t).toBeCloseTo(6, 6);
  });
});
