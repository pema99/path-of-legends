import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Fiddlesticks, max ranks, no items/runes: AP is 0. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Fiddlesticks';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Fiddlesticks': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Fiddlesticks kit', () => {
  it('Reap rank 5: 210 magic; Terrify rank 5: 6% current health, min 120', () => {
    const ev = run(input(['E']));
    expect(row(ev, 'E · Reap')!.raw).toBeCloseTo(210, 6);
    const q = run(input(['Q'], { unseen: false }));
    expect(row(q, 'Q · Terrify')!.raw).toBeCloseTo(Math.max(120, 0.06 * q.target.maxHealth), 6);
  });

  it('Terrify deals double damage after the unseen fear from another ability', () => {
    const ev = run(input(['E', 'Q']));
    const e = row(ev, 'E · Reap')!;
    const hp = ev.target.maxHealth - e.total;
    expect(row(ev, 'Q · Terrify (feared)')!.raw).toBeCloseTo(2 * Math.max(120, 0.06 * hp), 6);
    expect(row(run(input(['E', 'Q'], { unseen: false })), 'Q · Terrify (feared)')).toBeUndefined();
  });

  it('Bountiful Harvest rank 5: 8 ticks of 45, the last + 22% missing health', () => {
    const ev = run(input(['E', 'W'], { unseen: false }));
    const e = row(ev, 'E · Reap')!;
    const m = e.total / e.raw; // magic mitigation
    const w = row(ev, 'W · Bountiful Harvest')!;
    expect(w.count).toBe(8);
    expect(w.raw).toBeCloseTo(360 + 0.22 * (e.total + 7 * 45 * m), 4);
  });

  it('Crowstorm rank 3: 87.5 per 0.25 s for the chosen time', () => {
    const r = row(run(input(['R'])), 'R · Crowstorm')!;
    expect(r.count).toBe(12);
    expect(r.raw).toBeCloseTo(12 * 87.5, 6);
    expect(row(run(input(['R'], { rSeconds: 5 })), 'R · Crowstorm')!.raw).toBeCloseTo(1750, 6);
  });
});
