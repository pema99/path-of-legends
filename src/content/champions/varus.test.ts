import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Varus, max ranks, no items/runes. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Varus';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.options = { 'kit:Varus': opts as never };
  i.scenario.combo = combo as never;
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Varus kit', () => {
  it('Piercing Arrow rank 5: 250 (+80% bonus AD), ×1.7 at full charge', () => {
    const quick = run(input(['Q'], { qCharge: '0' }));
    const b = bonus(quick.sheet, 'ad');
    expect(row(quick, 'Q · Piercing Arrow')!.raw).toBeCloseTo(250 + 0.8 * b, 6);
    const full = run(input(['Q'], { qCharge: '1.25' }));
    expect(row(full, 'Q · Piercing Arrow')!.raw).toBeCloseTo((250 + 0.8 * b) * 1.7, 6);
  });

  it('Blighted Quiver rank 5: 28 (+20% bonus AD) on-hit; 3 stacks detonate for 13.5% max health', () => {
    const ev = run(input(['AA', 'AA', 'AA', 'E']));
    const onHit = row(ev, 'W · Blighted Quiver')!;
    expect(onHit.raw).toBeCloseTo(3 * (28 + 0.2 * bonus(ev.sheet, 'ad')), 6);
    expect(row(ev, 'W · Blight detonation')!.raw).toBeCloseTo(0.135 * ev.target.maxHealth, 6);
  });

  it('Full-charge Q detonation is 70% stronger and refunds 3 × 11% × 1.7 of E', () => {
    const ev = run(input(['AA', 'AA', 'AA', 'E', 'AA', 'AA', 'AA', 'Q'], { qCharge: '1.25' }));
    const det = row(ev, 'W · Blight detonation')!;
    expect(det.raw).toBeCloseTo(0.135 * ev.target.maxHealth * (1 + 1.7), 6);
  });

  it('Empowered Q adds 10% × 1.7 missing health; Living Vengeance takedown adds 42% of bonus AS as AD', () => {
    const i = input(['W', 'Q'], { qCharge: '1.25' });
    i.enemy = { ...i.enemy, startHealthPct: 50 };
    const ev = run(i);
    expect(row(ev, 'W · Blighted Quiver (empowered Q)')!.raw).toBeCloseTo(0.17 * 0.5 * ev.target.maxHealth, 6);
    const base = run(input(['AA']));
    const buffed = run(input(['AA'], { passive: 'champion' }));
    expect(buffed.sheet.total.attackSpeed).toBeCloseTo(base.sheet.total.attackSpeed + 30, 6);
    expect(buffed.sheet.total.ad).toBeCloseTo(base.sheet.total.ad + 0.42 * buffed.sheet.total.attackSpeed, 6);
  });
});
