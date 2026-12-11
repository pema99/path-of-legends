import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Rammus, max ranks, Needlessly Large Rod (65 AP), no runes or shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Rammus';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Rammus': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Rammus kit', () => {
  it('Spiked Shell: bonus AD = 15% armor + 15% MR', () => {
    const s = run(input([])).sheet;
    expect(s.total.ad - s.base.ad).toBeCloseTo(0.15 * (s.total.armor + s.total.mr), 6);
  });

  it('Powerball rank 5 and Soaring Slam rank 3 with 65 AP', () => {
    const ev = run(input(['Q', 'R']));
    expect(row(ev, 'Q · Powerball')!.raw).toBeCloseTo(240 + 65, 6);
    expect(row(ev, 'R · Soaring Slam')!.raw).toBeCloseTo(350 + 0.6 * 65, 6);
  });

  it('Defensive Ball Curl rank 5: (resist + flat) × 1.5, which raises Spiked Shell AD', () => {
    const ev = run(input(['W', 'AA']));
    const a = ev.sheet.total.armor;
    const m = ev.sheet.total.mr;
    expect(ev.ehp!.armor).toBeCloseTo(a + 45 * 1.5 + 0.5 * a, 6);
    expect(ev.ehp!.mr).toBeCloseTo(m + 40 * 1.5 + 0.5 * m, 6);
    const curled = 1.5 * (a + 45) + 1.5 * (m + 40);
    expect(row(ev, 'Basic Attack')!.raw).toBeCloseTo(ev.sheet.base.ad + 0.15 * curled, 6);
    // Powerball ends the curl.
    expect(row(run(input(['W', 'Q', 'AA'])), 'Basic Attack')!.raw).toBeCloseTo(ev.sheet.total.ad, 6);
  });

  it('A taunted enemy attacking into Ball Curl takes 15 + 10% armor + 10% MR per attack', () => {
    const ev = run(input(['E', 'W']));
    const s = ev.sheet;
    const curled = 1.5 * (s.total.armor + 45) + 1.5 * (s.total.mr + 40);
    const r = row(ev, 'W · Ball Curl return')!;
    expect(r.count).toBe(2); // 2 s taunt, 1 attack per second
    expect(r.raw).toBeCloseTo(2 * (15 + 0.1 * curled), 6);
    expect(row(run(input(['E', 'W'], { tauntReturn: false })), 'W · Ball Curl return')).toBeUndefined();
  });
});
