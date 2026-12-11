import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Sett, max ranks, no items/runes/shards: no bonus AD, nothing crits. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Sett';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Sett': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Sett kit', () => {
  it('basic attacks alternate Left and Right Punch (+5 per level + 55% bonus AD)', () => {
    const ev = run(input(['AA', 'AA', 'AA']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'Basic Attack')!.count).toBe(2);
    const right = row(ev, 'Passive · Right Punch')!;
    expect(right.count).toBe(1);
    expect(right.raw).toBeCloseTo(ad + 90, 6);
  });

  it('Knuckle Down rank 5: two attacks with 50 + 1% (+3% per 100 AD) max health, Left then Right', () => {
    const ev = run(input(['AA', 'Q', 'AA', 'AA']));
    const ad = ev.sheet.total.ad;
    const bonusDmg = 50 + (0.01 + 0.0003 * ad) * ev.target.maxHealth;
    const q = row(ev, 'Q · Knuckle Down')!;
    expect(q.count).toBe(2);
    // Q resets Pit Grit: its first attack is a Left Punch even after a Left Punch.
    expect(q.raw).toBeCloseTo(2 * (ad + bonusDmg) + 90, 6);
  });

  it('Haymaker rank 5: 160 + 25% of expended Grit, true in the center', () => {
    const ev = run(input(['W'], { grit: 100 }));
    const grit = 0.5 * ev.sheet.total.health;
    const w = row(ev, 'W · Haymaker')!;
    expect(w.raw).toBeCloseTo(160 + 0.25 * grit, 6);
    expect(w.total).toBeCloseTo(w.raw, 6);
    expect(ev.ehp!.shield).toBeCloseTo(grit, 6);
    const side = row(run(input(['W'], { grit: 100, wCenter: false })), 'W · Haymaker')!;
    expect(side.total).toBeLessThan(side.raw);
  });

  it("The Show Stopper rank 3: 400 + 120% bonus AD + 60% of the target's bonus health", () => {
    const i = input(['R']);
    i.enemy = { ...i.enemy, bonusHealth: 1000 };
    const ev = run(i);
    expect(row(ev, 'R · The Show Stopper')!.raw).toBeCloseTo(400 + 0.6 * 1000, 3);
  });
});

describe('Sett: Heart of the Half-Beast', () => {
  it('regenerates 0.4 health per second per 1% missing health at level 16+, nothing at full health', () => {
    const regen = (selfHealthPct: number) => {
      const i = input([]);
      i.settings = { ...i.settings, selfHealthPct };
      i.scenario.priority = ['AA'];
      const d = evaluate(i, { dps: true }).dps!;
      const r = d.breakdown.find((b) => b.type === 'heal' && b.source === 'P · Heart of the Half-Beast');
      return r ? r.total / d.duration : 0;
    };
    expect(regen(50)).toBeCloseTo(20, 1);
    expect(regen(100)).toBe(0);
  });
});
