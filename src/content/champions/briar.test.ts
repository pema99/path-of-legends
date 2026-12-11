import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { bleedTick } from './briar';

function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Briar';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Briar': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Briar kit', () => {
  it('Head Rush rank 5: 160 physical (no bonus AD/AP) and shreds 20% armor', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Head Rush')!.raw).toBeCloseTo(160, 6);
    const after = row(run(input(['Q', 'AA'])), 'Basic Attack')!.total;
    const plain = row(run(input(['AA'])), 'Basic Attack')!.total;
    expect(after / plain).toBeGreaterThan(1.05);
  });

  it('Crimson Curse: 1 stack bleeds 10 ticks of 5 at level 18 (no bonus AD); stacks add 25% each', () => {
    const ev = evaluate(input(['AA']), { combo: true });
    expect(bleedTick(ev.sheet)).toBeCloseTo(5, 6);
    const i = input(['AA']);
    i.settings = { ...i.settings, dotTail: true };
    const b = row(evaluate(i, { combo: true }), 'Passive · Crimson Curse bleed')!;
    expect(b.count).toBe(10);
    expect(b.raw).toBeCloseTo(50, 6);
  });

  it('Snack Attack rank 5: next attack +65 + 5% AD + 9% missing health; Blood Frenzy gives 95% AS', () => {
    const i = input(['W', 'W', 'AA']);
    i.enemy = { ...i.enemy, startHealthPct: 50 };
    const ev = run(i);
    const ad = ev.sheet.total.ad;
    // The empowered attack itself (100% AD) + bonus.
    expect(row(ev, 'W · Snack Attack')!.raw).toBeCloseTo(ad + 65 + 0.05 * ad + 0.09 * 0.5 * ev.target.maxHealth, 6);
    // It heals 5% max health + 40% of the damage dealt (full health: no passive amplification).
    const healed = ev.combo!.breakdown.find((b) => b.type === 'heal' && b.source === 'W · Snack Attack')!;
    expect(healed.total).toBeCloseTo(0.05 * ev.sheet.total.health + 0.4 * row(ev, 'W · Snack Attack')!.total, 6);
    const t = (e: ReturnType<typeof run>) => e.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
    const frenzy = t(run(input(['W', 'AA', 'AA'])));
    const plain = t(run(input(['AA', 'AA'])));
    expect(frenzy[1] - frenzy[0]).toBeLessThan((plain[1] - plain[0]) / 1.5);
  });

  it('Chilling Scream rank 5: 220 full charge, +380 into a wall; Certain Death rank 3: 350', () => {
    expect(row(run(input(['E'])), 'E · Chilling Scream')!.raw).toBeCloseTo(220, 6);
    expect(row(run(input(['E'], { eWall: true })), 'E · Chilling Scream')!.raw).toBeCloseTo(600, 6);
    expect(row(run(input(['R'])), 'R · Certain Death')!.raw).toBeCloseTo(350, 6);
  });
});
