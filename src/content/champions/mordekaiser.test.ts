import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { auraPerSecond } from './mordekaiser';

/** Level 18 Mordekaiser, max ranks, no items/runes: 0 AP, 0 bonus AD. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Mordekaiser';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Mordekaiser': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Mordekaiser kit', () => {
  it('Obliterate rank 5 at level 18: (220 + 63) × 150% isolated', () => {
    expect(row(run(input(['Q'])), 'Q · Obliterate')!.raw).toBeCloseTo(283 * 1.5, 6);
    expect(row(run(input(['Q'], { qIsolated: false })), 'Q · Obliterate')!.raw).toBeCloseTo(283, 6);
  });

  it('Death’s Grasp rank 5: 140 magic damage and 15% magic penetration', () => {
    const ev = run(input(['E']));
    expect(row(ev, 'E · Death’s Grasp')!.raw).toBeCloseTo(140, 6);
    expect(ev.sheet.total.magicPenPct).toBeCloseTo(15, 6);
  });

  it('Darkness Rise starts after 3 hits: 5 + 5% max health per second at 18', () => {
    expect(row(run(input(['AA', 'AA'])), 'Passive · Darkness Rise aura')).toBeUndefined();
    const ev = run(input(['E', 'Q', 'AA', 'AA', 'AA']));
    const aura = row(ev, 'Passive · Darkness Rise aura')!;
    expect(aura.count).toBeGreaterThan(0);
    expect(auraPerSecond(ev.sheet, ev.target.maxHealth)).toBeCloseTo(5 + 0.05 * ev.target.maxHealth, 6);
    expect(aura.raw / aura.count).toBeCloseTo(0.25 * (5 + 0.05 * ev.target.maxHealth), 6);
  });

  it('Realm of Death makes the target lose 10% resists; Indestructible shield in eHP', () => {
    const after = row(run(input(['R', 'AA'])), 'Basic Attack')!;
    const plain = row(run(input(['AA'])), 'Basic Attack')!;
    expect(after.total).toBeGreaterThan(plain.total);
    const ev = run(input([], { wShield: 30 }));
    expect(ev.ehp!.shield).toBeCloseTo(0.3 * ev.sheet.total.health, 6);
  });
});
