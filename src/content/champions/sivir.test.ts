import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { qCast } from './sivir';

/** Level 18 Sivir, max ranks, no runes or shards. */
function input(combo: string[], items: number[] = [], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Sivir';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Sivir': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Sivir kit', () => {
  it('Boomerang Blade rank 5: 160 + 70% bonus AD per pass, both ways, +40% × crit chance', () => {
    const ev = run(input(['Q'], [1036]));
    const q = row(ev, 'Q · Boomerang Blade')!;
    expect(q.count).toBe(2);
    expect(q.raw).toBeCloseTo(2 * (160 + 0.7 * 10), 6);
    expect(row(run(input(['Q'], [1036], { qPasses: '1' })), 'Q · Boomerang Blade')!.raw).toBeCloseTo(167, 6);
    // Cloak of Agility: 15% crit at 200% crit damage → ×(1 + 0.4 × 0.15 × 1).
    const crit = run(input(['Q'], [1018]));
    expect(row(crit, 'Q · Boomerang Blade')!.raw).toBeCloseTo(2 * 160 * 1.06, 6);
    // Cast time: 0.25 s, −50% of bonus attack speed, at most −60%.
    expect(qCast(crit.sheet)).toBeCloseTo(0.25 * (1 - Math.min(0.6, (0.5 * crit.sheet.total.attackSpeed) / 100)), 9);
  });

  it('Ricochet: +40% attack speed and one 50% AD bounce per attack on the target', () => {
    const ev = run(input(['W', 'AA', 'AA']));
    const b = row(ev, 'W · Ricochet bounce')!;
    expect(b.count).toBe(2);
    expect(b.raw).toBeCloseTo(2 * 0.5 * ev.sheet.total.ad, 6);
    expect(row(run(input(['W', 'AA'], [], { wBounce: false })), 'W · Ricochet bounce')).toBeUndefined();
    const t = (e: ReturnType<typeof run>) => e.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
    const [a1, a2] = t(ev);
    const [p1, p2] = t(run(input(['AA', 'AA'])));
    expect(a2 - a1).toBeLessThan(p2 - p1); // attack speed steroid
  });

  it('On The Hunt: each attack takes 0.5 s off basic ability cooldowns', () => {
    const qAt = (combo: string[]) => {
      const tl = run(input(combo)).combo!.timeline.filter((x) => x.action === 'Q');
      return tl[tl.length - 1].t;
    };
    const plain = qAt(['Q', 'AA', 'AA', 'AA', 'AA', 'Q']);
    const hunted = qAt(['R', 'Q', 'AA', 'AA', 'AA', 'AA', 'Q']);
    expect(plain - hunted).toBeCloseTo(4 * 0.5, 6);
  });
});
