import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { qFlat } from './shen';

/** Level 18 Shen, max ranks, no items/runes/shards: no AP, no bonus health. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Shen';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Shen': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Shen kit', () => {
  it('Twilight Assault flat on-hit: 10 at level 1, +6 at 4/7/10/13/16 (40 at 18)', () => {
    expect([1, 3, 4, 10, 16, 18].map(qFlat)).toEqual([10, 10, 16, 28, 40, 40]);
  });

  it('Twilight Assault rank 5 empowers 3 attacks: 40 + 7% max health through a champion, 4% otherwise', () => {
    const ev = run(input(['Q', 'AA', 'AA', 'AA', 'AA']));
    const q = row(ev, 'Q · Twilight Assault')!;
    expect(q.count).toBe(3);
    expect(q.raw).toBeCloseTo(3 * (40 + 0.07 * ev.target.maxHealth), 6);
    const plain = run(input(['Q', 'AA', 'AA', 'AA'], { qHitsChampion: false }));
    expect(row(plain, 'Q · Twilight Assault')!.raw).toBeCloseTo(3 * (40 + 0.04 * ev.target.maxHealth), 6);
    // +50% attack speed only when empowered: the three attacks finish sooner.
    const end = (e: typeof ev) => Math.max(...e.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t));
    expect(end(ev)).toBeLessThan(end(run(input(['Q', 'AA', 'AA', 'AA', 'AA'], { qHitsChampion: false }))));
  });

  it('Shadow Dash rank 5: 160 + 11% bonus health physical', () => {
    const i = input(['E']);
    i.items = [3083]; // Warmog's Armor: bonus health
    const ev = run(i);
    const bonusHp = ev.sheet.total.health - ev.sheet.base.health;
    expect(bonusHp).toBeGreaterThan(0);
    expect(row(ev, 'E · Shadow Dash')!.raw).toBeCloseTo(160 + 0.11 * bonusHp, 6);
  });

  it('Ki Barrier at level 18: 120 (+13% bonus health) shield in eHP', () => {
    expect(run(input([])).ehp!.shield).toBeCloseTo(120, 6);
    expect(run(input([], { kiBarrier: false })).ehp!.shield).toBeCloseTo(0, 6);
  });
});
