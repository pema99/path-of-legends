import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { eStrikes, lavenderPerStack, qCooldown, rOnHit } from './belveth';

/** Level 18 Bel'Veth, max ranks, Needlessly Large Rod (65 AP), no runes or shards: no crits. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Belveth';
  i.level = 18;
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Belveth': { lavender: 20, ...opts } as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield')!;

describe("Bel'Veth kit", () => {
  it('Void Surge rank 5 is 20 + 105% AD; Above and Below rank 5 is 320 + 150% AP', () => {
    const ev = run(input(['Q', 'W']));
    expect(row(ev, 'Q · Void Surge').raw).toBeCloseTo(20 + 1.05 * ev.sheet.total.ad, 6);
    expect(row(ev, 'W · Above and Below').raw).toBeCloseTo(320 + 1.5 * 65, 6);
  });

  it('Lavender: 0.1% → 2% bonus AS per stack by level; Void Surge uses a quarter of the per-direction cooldown', () => {
    expect(lavenderPerStack(1)).toBeCloseTo(0.1, 9);
    expect(lavenderPerStack(10)).toBeCloseTo(0.8, 9);
    expect(lavenderPerStack(18)).toBeCloseTo(2, 9);
    const ev = run(input([]));
    expect(ev.sheet.total.attackSpeed).toBeCloseTo(40, 6); // 20 stacks × 2%, no AS growth
    expect(qCooldown(5)).toBe(3);
    expect(qCooldown(1)).toBe(4);
  });

  it('Endless Banquet on-hit grows by one step per hit on the same target, up to the chosen cap', () => {
    const ev = run(input(['AA', 'AA', 'AA']));
    const step = rOnHit(3, ev.sheet);
    expect(row(ev, 'R · Endless Banquet (on-hit)').raw).toBeCloseTo(6 * step, 6);
    const capped = run(input(['AA', 'AA', 'AA'], { rStackCap: 2 }));
    expect(row(capped, 'R · Endless Banquet (on-hit)').raw).toBeCloseTo(5 * step, 6);
  });

  it('Royal Maelstrom: 6 (+1 per ~42% bonus AS) strikes of 18 + 12% AD, up to doubled by missing health', () => {
    const ev = run(input(['E']));
    expect(eStrikes(ev.sheet)).toBe(6);
    const e = row(ev, 'E · Royal Maelstrom');
    expect(e.count).toBe(6);
    const base = 6 * (18 + 0.12 * ev.sheet.total.ad);
    // The target starts at full health and loses some as the strikes land.
    expect(e.raw).toBeGreaterThan(base);
    expect(e.raw).toBeLessThan(1.1 * base);
    const low = run({ ...input(['E']), enemy: { ...input([]).enemy, startHealthPct: 50 } });
    expect(row(low, 'E · Royal Maelstrom').raw).toBeGreaterThan(1.5 * base);
  });
});
