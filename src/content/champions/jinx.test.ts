import { describe, expect, it } from 'vitest';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { revdUpAttackSpeed, rocketScale, zapCastTime } from './jinx';

function input(level = 18, options: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  return {
    ...i,
    champion: 'Jinx',
    level,
    ranks: { Q: 5, W: 5, E: 5, R: 3 },
    items: [],
    runes: { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] },
    enemy: { ...i.enemy, level },
    options: { 'kit:Jinx': options as never },
  };
}
const combo = (i: CalcInput, actions: string[]) => {
  i.scenario.combo = actions as never;
  return evaluate(i, { combo: true });
};
const raw = (r: ReturnType<typeof combo>, source: string) =>
  r.combo!.breakdown.filter((b) => b.source === source).reduce((a, b) => a + b.raw, 0);

describe('Jinx kit', () => {
  it('Zap! rank 5: 210 + 140% AD, cast time 0.6 → 0.4 s over 250% bonus AS', () => {
    const r = combo(input(), ['W']);
    expect(raw(r, 'W · Zap!')).toBeCloseTo(210 + 1.4 * r.sheet.total.ad, 6);
    const sheet = r.sheet;
    expect(zapCastTime({ ...sheet, total: { ...sheet.total, attackSpeed: 0 } })).toBeCloseTo(0.6, 9);
    expect(zapCastTime({ ...sheet, total: { ...sheet.total, attackSpeed: 125 } })).toBeCloseTo(0.5, 9);
    expect(zapCastTime({ ...sheet, total: { ...sheet.total, attackSpeed: 400 } })).toBeCloseTo(0.4, 9);
  });

  it('Super Mega Death Rocket! rank 3: 500 (+120% bonus AD) at 1500+ units, 10% at 0, plus 35% missing health', () => {
    const half = input();
    half.items = [3031]; // Infinity Edge: bonus AD
    half.enemy.startHealthPct = 50;
    const r = combo(half, ['R']);
    const bonusAd = bonus(r.sheet, 'ad');
    expect(raw(r, 'R · Super Mega Death Rocket!')).toBeCloseTo(500 + 1.2 * bonusAd + 0.35 * 0.5 * r.target.maxHealth, 6);

    const close = input(18, { rDistance: 0 });
    close.items = [3031];
    expect(raw(combo(close, ['R']), 'R · Super Mega Death Rocket!')).toBeCloseTo(50 + 0.12 * bonusAd, 6);
    expect(rocketScale(750)).toBeCloseTo(0.55, 9);
  });

  it("Pow-Pow: Rev'd up ramps to 30–130% bonus AS over 3 attacks", () => {
    expect(revdUpAttackSpeed(5, 1)).toBe(65);
    expect(revdUpAttackSpeed(5, 2)).toBe(97.5);
    expect(revdUpAttackSpeed(5, 3)).toBe(130);
    expect(revdUpAttackSpeed(1, 3)).toBe(30);
    const r = combo(input(), ['AA', 'AA', 'AA', 'AA', 'AA']);
    const t = r.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
    const s = r.sheet;
    // After 3 landed attacks the interval is 1 / (base + ratio × (bonus + 130%)).
    expect(t[4] - t[3]).toBeCloseTo(1 / Math.min(2.5, s.baseAttackSpeed + s.attackSpeedRatio * ((s.total.attackSpeed + 130) / 100)), 6);
  });

  it('Fishbones: attacks deal 110% AD and lose 10% of bonus attack speed', () => {
    const minigun = combo(input(), []).sheet;
    const r = combo(input(18, { weapon: 'rockets' }), ['AA', 'AA', 'AA']);
    expect(raw(r, 'Fishbones') / 3).toBeCloseTo(1.1 * r.sheet.total.ad, 6);
    // The penalty is a stat modifier: it shows on the sheet.
    const s = r.sheet;
    expect(s.total.attackSpeed).toBeCloseTo(0.9 * minigun.total.attackSpeed, 6);
    const t = r.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
    expect(t[2] - t[1]).toBeCloseTo(1 / (s.baseAttackSpeed + s.attackSpeedRatio * (s.total.attackSpeed / 100)), 6);
  });
});
