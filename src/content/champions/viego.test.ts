import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Viego, max ranks, no items/runes/shards: no bonus AD, nothing crits. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Viego';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Viego': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Viego kit', () => {
  it('Q rank 5: thrust 85 + 70% AD; on-hit 6% of current health', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Blade of the Ruined King')!.raw).toBeCloseTo(85 + 0.7 * ev.sheet.total.ad, 6);
    const aa = run(input(['AA']));
    expect(row(aa, 'Q · on-hit')!.raw).toBeCloseTo(0.06 * aa.target.maxHealth, 6);
  });

  it('An ability mark makes the next attack strike again for 20% AD (applying the on-hit again)', () => {
    const ev = run(input(['Q', 'AA', 'AA']));
    const second = row(ev, 'Q · Second strike')!;
    expect(second.raw).toBeCloseTo(0.2 * ev.sheet.total.ad, 6);
    expect(second.count).toBe(1);
    expect(row(ev, 'Q · on-hit')!.count).toBe(3);
    expect(row(run(input(['AA', 'AA'])), 'Q · Second strike')).toBeUndefined();
  });

  it('Heartbreaker rank 3: 120% AD + 20% missing health, applies on-hit', () => {
    const i = input(['R']);
    i.enemy = { ...i.enemy, startHealthPct: 40 };
    const ev = run(i);
    const max = ev.target.maxHealth;
    expect(row(ev, 'R · Heartbreaker')!.raw).toBeCloseTo(1.2 * ev.sheet.total.ad + 0.2 * 0.6 * max, 6);
    expect(row(ev, 'Q · on-hit')!.raw).toBeCloseTo(0.06 * 0.4 * max, 6);
  });

  it('Harrowed Path speeds up attacks only when fighting in the Mist; W resets the attack', () => {
    const gap = (ev: ReturnType<typeof run>) => {
      const t = ev.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
      return t[1] - t[0];
    };
    const plainEv = run(input(['AA', 'AA']));
    const s = plainEv.sheet;
    const plain = gap(plainEv);
    expect(plain).toBeCloseTo(1 / (s.baseAttackSpeed + s.attackSpeedRatio * (s.total.attackSpeed / 100)), 6);
    // Rank 5: +50% bonus attack speed.
    const mist = 1 / (s.baseAttackSpeed + s.attackSpeedRatio * ((s.total.attackSpeed + 50) / 100));
    expect(gap(run(input(['E', 'AA', 'AA'])))).toBeCloseTo(mist, 6);
    expect(gap(run(input(['E', 'AA', 'AA'], { inMist: false })))).toBeCloseTo(plain, 6);
    // Spectral Maw resets the attack timer: the next attack follows right after the dash.
    expect(gap(run(input(['AA', 'W', 'AA'])))).toBeLessThan(plain);
  });
});
