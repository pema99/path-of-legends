import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { qCastTime, qCooldown } from './kSante';

/** Level 18 K'Sante, max ranks, no runes/shards; items as given. */
function input(combo: string[], opts: Record<string, unknown> = {}, items: number[] = []): CalcInput {
  const i = defaultInput();
  i.champion = 'KSante';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:KSante': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe("K'Sante kit", () => {
  it('Ntofo Strikes 190 (+40% bonus armor and MR); cooldown and cast time shrink with bonus resists', () => {
    const ev = run(input(['Q'], {}, [3047])); // Plated Steelcaps: bonus armor
    const s = ev.sheet;
    const res = s.total.armor - s.base.armor + (s.total.mr - s.base.mr);
    expect(res).toBeGreaterThan(0);
    expect(row(ev, 'Q · Ntofo Strikes')!.raw).toBeCloseTo(190 + 0.4 * res, 6);
    expect(qCooldown(s)).toBeCloseTo(3.5 - 0.0125 * Math.min(120, res), 6);
    expect(qCastTime(s)).toBeCloseTo(0.45 - Math.min(120, res) / 1200, 6);
    expect(qCooldown(s, true)).toBeCloseTo((2 / 3) * qCooldown(s), 6);
  });

  it('Path Maker 205 + 8% max health; abilities mark for 12 + 2% max health on the next attack', () => {
    const ev = run(input(['W', 'AA']));
    expect(row(ev, 'W · Path Maker')!.raw).toBeCloseTo(205 + 0.08 * ev.target.maxHealth, 6);
    const p = row(ev, 'Passive · Dauntless Instinct')!;
    expect(p.count).toBe(1);
    expect(p.raw).toBeCloseTo(12 + 0.02 * ev.target.maxHealth, 6);
    expect(row(run(input(['AA'])), 'Passive · Dauntless Instinct')).toBeUndefined();
  });

  it('All Out: 150 damage, then +1% max health on attacks and true damage on Path Maker', () => {
    const ev = run(input(['R', 'AA', 'W']));
    expect(row(ev, 'R · All Out')!.raw).toBeCloseTo(150, 6);
    const hp = ev.target.maxHealth;
    // The attack consumes R's mark: both the attack and the mark get the All Out bonus.
    expect(row(ev, 'Basic Attack')!.raw).toBeCloseTo(ev.sheet.total.ad + 0.01 * hp, 6);
    expect(row(ev, 'Passive · Dauntless Instinct')!.raw).toBeCloseTo(12 + 0.03 * hp, 6);
    const w = 205 + 0.08 * hp;
    expect(row(ev, 'W · Path Maker')!.raw).toBeCloseTo(w + 0.01 * hp, 6);
    expect(row(ev, 'W · Path Maker (All Out)')!.raw).toBeCloseTo(0.1 * w, 6);
    const full = run(input(['R', 'W'], { wCharge: 'full' }));
    expect(row(full, 'W · Path Maker (All Out)')!.raw).toBeCloseTo(0.75 * w, 6);
    expect(row(run(input(['R'], { rWall: true })), 'R · All Out')!.raw).toBeCloseTo(300, 6);
    // 20% omnivamp afterwards (the R hit itself lands before All Out starts).
    const vamp = ev.combo!.breakdown.find((b) => b.source === 'Omnivamp')!.total;
    const after = ev.combo!.breakdown.filter((b) => b.type !== 'heal' && b.type !== 'shield' && b.source !== 'R · All Out').reduce((s, b) => s + b.total, 0);
    expect(vamp).toBeCloseTo(0.2 * after, 6);
  });

  it('eHP: Footwork shield counted; All Out lowers it', () => {
    const base = run(input([])).ehp!;
    expect(base.shield).toBeCloseTo(240, 6);
    expect(run(input([], { allOutEhp: true })).ehp!.ehp).toBeLessThan(base.ehp);
  });
});
