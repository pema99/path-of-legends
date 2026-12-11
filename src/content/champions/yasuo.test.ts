import { describe, expect, it } from 'vitest';
import { bonus, type StatSheet } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { autoRanks } from '../../model/ranks';
import type { CalcInput } from '../../model/types';
import { kits } from './index';
import { flowShield, qCastTime, qCooldown } from './yasuo';

const ID = 'kit:Yasuo';

function input(items: number[] = [], options: Record<string, number | boolean | string> = {}): CalcInput {
  const i = defaultInput();
  const kit = kits.Yasuo;
  return {
    ...i,
    champion: 'Yasuo',
    level: 11,
    ranks: autoRanks(11, kit.defaultMaxOrder, kit),
    items,
    runes: { ...i.runes, keystone: 0, primary: [], secondary: [] },
    options: { [ID]: options },
  };
}
const combo = (i: CalcInput, actions: string[]) => {
  i.scenario.combo = actions as never;
  return evaluate(i, { combo: true });
};
const row = (ev: ReturnType<typeof combo>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');
const sheetWithBonusAs = (attackSpeed: number) => ({ total: { attackSpeed } }) as unknown as StatSheet;

describe('Yasuo kit', () => {
  it('Steel Tempest rank 5: 120 + 100% AD (no crit chance)', () => {
    const ev = combo(input(), ['Q']);
    expect(ev.sheet.total.critChance).toBe(0);
    expect(row(ev, 'Q · Steel Tempest')!.raw).toBeCloseTo(120 + ev.sheet.total.ad, 6);
  });

  it('Way of the Wanderer: doubled crit chance capped at 100%, excess to AD, 95% crit damage', () => {
    const two = evaluate(input([3031, 3046]), {}).sheet; // 25% + 25% → 100%
    const three = evaluate(input([3031, 3046, 3094]), {}).sheet; // 75% → 150%: 50% excess
    expect(two.total.critChance).toBeCloseTo(100, 6);
    expect(three.total.critChance).toBeCloseTo(100, 6);
    expect(three.total.ad - two.total.ad).toBeCloseTo(25, 6);
    // Infinity Edge +30%: (200 + 30) × 0.95 = 218.5% total → +18.5% over 200%.
    expect(two.total.critDamage).toBeCloseTo(18.5, 6);
    expect(flowShield(1)).toBeCloseTo(125, 6);
    expect(flowShield(18)).toBeCloseTo(600, 6);
  });

  it('Steel Tempest cooldown and cast time scale with bonus attack speed (wiki caps)', () => {
    expect(qCooldown(sheetWithBonusAs(0))).toBeCloseTo(4, 6);
    expect(qCooldown(sheetWithBonusAs(105))).toBeCloseTo(1.485, 3);
    expect(qCooldown(sheetWithBonusAs(200))).toBeCloseTo(qCooldown(sheetWithBonusAs(1000 / 9)), 9);
    expect(qCastTime(sheetWithBonusAs(13.72))).toBeCloseTo(0.33, 3);
    expect(qCastTime(sheetWithBonusAs(300))).toBeCloseTo(0.175, 6);
    expect(qCastTime(sheetWithBonusAs(300), true)).toBeCloseTo(0.28, 6); // whirlwind: −20% cap
  });

  it('Last Breath needs the whirlwind knock-up; Sweeping Blade stacks', () => {
    const without = combo(input(), ['Q', 'R']);
    expect(row(without, 'R · Last Breath')).toBeUndefined();
    const withStorm = combo(input([], { qStartStacks: 2 }), ['Q', 'R']);
    expect(row(withStorm, 'Q · Whirlwind')).toBeDefined();
    const r = row(withStorm, 'R · Last Breath')!;
    expect(r.raw).toBeCloseTo(350 + 1.5 * bonus(withStorm.sheet, 'ad'), 6); // level 11: R rank 2

    // After R, crits ignore 60% bonus armor: expected value over crit / non-crit attacks.
    const pen = (actions: string[]) => {
      const i = input([3046], { qStartStacks: 2 }); // 25% → 50% crit
      i.enemy.bonusArmor = 100;
      return combo(i, actions);
    };
    const before = pen(['Q', 'AA']);
    const after = pen(['Q', 'R', 'AA']);
    const c = 0.5;
    const cd = 2 * 0.95;
    const mit = (armor: number) => 100 / (100 + armor);
    const armor = before.target.armor;
    expect(row(after, 'Basic Attack')!.total / row(before, 'Basic Attack')!.total).toBeCloseTo(
      (1 - c + c * cd * (mit(armor - 60) / mit(armor))) / (1 - c + c * cd),
      9,
    );

    const e0 = row(combo(input(), ['E']), 'E · Sweeping Blade')!.raw;
    const e4 = row(combo(input([], { eStacks: 4 }), ['E']), 'E · Sweeping Blade')!.raw;
    expect(e4).toBeCloseTo(2 * e0, 6);
  });
});
