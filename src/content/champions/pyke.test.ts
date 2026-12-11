import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Pyke, max ranks, no runes. */
function input(combo: string[], items: number[] = []): CalcInput {
  const i = defaultInput();
  i.champion = 'Pyke';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Pyke kit', () => {
  it('Bone Skewer rank 5: 300 + 75% bonus AD; Phantom Undertow rank 5: 300 + 100% bonus AD', () => {
    const ev = run(input(['Q', 'E']));
    const bad = bonus(ev.sheet, 'ad');
    expect(row(ev, 'Q · Bone Skewer')!.raw).toBeCloseTo(300 + 0.75 * bad, 6);
    expect(row(ev, 'E · Phantom Undertow')!.raw).toBeCloseTo(300 + bad, 6);
  });

  it('Gift of the Drowned Ones: bonus health becomes 1 bonus AD per 14', () => {
    const plain = evaluate(input([]), {}).sheet;
    const ruby = evaluate(input([], [1028]), {}).sheet; // Ruby Crystal: +150 health
    expect(ruby.total.health).toBeCloseTo(plain.total.health, 6);
    expect(ruby.total.ad - plain.total.ad).toBeCloseTo(150 / 14, 6);
  });

  it('Death from Below at level 18: 50% of 550 (+80% bonus AD) above the threshold, execute below', () => {
    const ev = run(input(['R']));
    const threshold = 550 + 0.8 * bonus(ev.sheet, 'ad') + 1.5 * ev.sheet.total.lethality;
    expect(row(ev, 'R · Death from Below')!.raw).toBeCloseTo(0.5 * threshold, 6);
    const low = input(['R']);
    low.enemy = { ...low.enemy, startHealthPct: 10 };
    const exec = run(low);
    expect(row(exec, 'R · Death from Below (execute)')!.total).toBeCloseTo(0.1 * exec.target.maxHealth, 6);
  });
});
