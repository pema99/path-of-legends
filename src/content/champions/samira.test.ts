import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { samira } from './samira';

/** Level 18 Samira, max ranks, no items/runes: nothing crits. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Samira';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Samira': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Samira kit', () => {
  it('Flair rank 5: 20 + 110% AD physical; the slash adds the blade bonus', () => {
    const shot = run(input(['Q'], { melee: false }));
    expect(row(shot, 'Q · Flair')!.raw).toBeCloseTo(20 + 1.1 * shot.sheet.total.ad, 6);
    expect(row(shot, 'Q · Daredevil Impulse')).toBeUndefined();
    const slash = run(input(['Q']));
    // Level 18 blade bonus: 19 + 10.5% AD (game data), +1% per 1% missing health (after the slash).
    const missing = row(slash, 'Q · Flair (slash)')!.total / slash.target.maxHealth;
    expect(row(slash, 'Q · Daredevil Impulse')!.raw).toBeCloseTo((19 + 0.105 * slash.sheet.total.ad) * (1 + missing), 6);
  });

  it('Blade Whirl rank 5: 2 × (80 + 50% bonus AD); Wild Rush 90 + 20% bonus AD magic', () => {
    const ev = run(input(['W', 'E'], { melee: false }));
    const bad = bonus(ev.sheet, 'ad');
    const w = row(ev, 'W · Blade Whirl')!;
    expect(w.count).toBe(2);
    expect(w.raw).toBeCloseTo(2 * (80 + 0.5 * bad), 6);
    expect(row(ev, 'E · Wild Rush')!.raw).toBeCloseTo(90 + 0.2 * bad, 6);
  });

  it('Inferno Trigger needs 6 Style: 10 shots × (60 + 30% AD)', () => {
    expect(row(run(input(['R'])), 'R · Inferno Trigger')).toBeUndefined();
    const ev = run(input(['R'], { startStyle: 6 }));
    const r = row(ev, 'R · Inferno Trigger')!;
    expect(r.count).toBe(10);
    expect(r.raw).toBeCloseTo(10 * (60 + 0.3 * ev.sheet.total.ad), 6);
  });

  it('the default combo builds Style through unique hits and casts Inferno Trigger', () => {
    const ev = run(input([...samira.defaultCombo]));
    expect(row(ev, 'R · Inferno Trigger')!.count).toBe(10);
    // Repeating the same source gives no Style.
    expect(row(run(input(['AA', 'AA', 'AA', 'AA', 'AA', 'AA', 'R'])), 'R · Inferno Trigger')).toBeUndefined();
  });
});
