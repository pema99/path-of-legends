import { describe, expect, it } from 'vitest';
import { attacksPerSecond } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { emmLevelPct, jhinAttackSpeed } from './jhin';

/** Level 18 Jhin, max ranks, no items/runes/shards (no crit chance). */
function input(combo: string[], opts: Record<string, unknown> = {}, items: number[] = []): CalcInput {
  const i = defaultInput();
  i.champion = 'Jhin';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Jhin': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Jhin kit', () => {
  it('Every Moment Matters: 44% at 18 (+0.3% per bonus AS); fixed attack speed', () => {
    expect(emmLevelPct(1)).toBe(4);
    expect(emmLevelPct(9)).toBe(12);
    expect(emmLevelPct(11)).toBe(16);
    expect(emmLevelPct(18)).toBe(44);
    const ev = run(input([]));
    const s = ev.sheet;
    expect(s.total.ad).toBeCloseTo(s.base.ad * (1 + (44 + 0.3 * s.total.attackSpeed) / 100), 6);
    expect(attacksPerSecond(s)).toBeCloseTo(jhinAttackSpeed(18), 6);
    // Attack speed items don't change the attack rate (Berserker's Greaves).
    expect(attacksPerSecond(run(input([], {}, [3006])).sheet)).toBeCloseTo(jhinAttackSpeed(18), 6);
  });

  it('Deadly Flourish 210 (+50% AD); Dancing Grenade 144 (+74% AD), +35% per kill', () => {
    const ev = run(input(['W', 'Q']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'W · Deadly Flourish')!.raw).toBeCloseTo(210 + 0.5 * ad, 6);
    expect(row(ev, 'Q · Dancing Grenade')!.raw).toBeCloseTo(144 + 0.74 * ad, 6);
    expect(row(run(input(['Q'], { qKills: 3 })), 'Q · Dancing Grenade')!.raw).toBeCloseTo((144 + 0.74 * ad) * 2.05, 6);
  });

  it('the 4th shot crits for 150% (200% × 0.75) plus 25% missing health, then reloads 2.5 s', () => {
    const ev = run(input(['AA', 'AA', 'AA', 'AA', 'AA']));
    const ad = ev.sheet.total.ad;
    const fourth = row(ev, 'Passive · Fourth shot')!;
    expect(fourth.count).toBe(1);
    const basic = row(ev, 'Basic Attack')!;
    expect(basic.count).toBe(4);
    const missingBefore4th = 3 * (basic.total / 4);
    expect(fourth.raw).toBeCloseTo(ad * 1.5 + 0.25 * missingBefore4th, 4);
    const t = ev.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
    expect(t[4] - t[3]).toBeGreaterThan(2.5);
  });

  it('Curtain Call: 4 shots of 192 (+25% AD), the 4th ×2, amplified by missing health', () => {
    const ev = run(input(['R']));
    const shot = 192 + 0.25 * ev.sheet.total.ad;
    const r = row(ev, 'R · Curtain Call')!;
    expect(r.count).toBe(3);
    // The first shot hits a full-health target.
    expect(r.raw).toBeGreaterThan(3 * shot);
    const fourth = row(ev, 'R · Curtain Call (4th shot)')!;
    expect(fourth.raw).toBeGreaterThan(2 * shot);
    expect(row(run(input(['R'], { rShots: 2 })), 'R · Curtain Call')!.count).toBe(2);
    const single = run(input(['R'], { rShots: 1 }));
    expect(row(single, 'R · Curtain Call')!.raw).toBeCloseTo(shot, 6);
  });
});
