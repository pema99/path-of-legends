import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Lulu, max ranks, Needlessly Large Rod (65 AP), no runes or shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Lulu';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Lulu': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Lulu kit', () => {
  it('Glitterlance 200 (+50% AP), Pix’s bolt for half; Help, Pix! 230 (+50% AP)', () => {
    const ev = run(input(['Q', 'E']));
    expect(ev.sheet.total.ap).toBe(65);
    const q = 200 + 0.5 * 65;
    expect(row(ev, 'Q · Glitterlance')!.raw).toBeCloseTo(q, 6);
    expect(row(ev, 'Q · Glitterlance (Pix)')!.raw).toBeCloseTo(0.5 * q, 6);
    expect(row(ev, 'E · Help, Pix!')!.raw).toBeCloseTo(230 + 0.5 * 65, 6);
    expect(row(run(input(['Q'], { qBothBolts: false })), 'Q · Glitterlance (Pix)')).toBeUndefined();
  });

  it('Pix fires 3 bolts of 39 (+5% AP) per attack at level 18', () => {
    const p = row(run(input(['AA'])), 'P · Pix')!;
    expect(p.count).toBe(3);
    expect(p.raw).toBeCloseTo(3 * (39 + 0.05 * 65), 6);
  });

  it('Whimsy on self grants attack speed; on the enemy it does not', () => {
    const atk = (wTarget: string) => {
      const ev = run(input(['W', 'AA', 'AA', 'AA', 'AA'], { wTarget }));
      return ev.combo!.duration;
    };
    expect(atk('self')).toBeLessThan(atk('enemy'));
  });
});
