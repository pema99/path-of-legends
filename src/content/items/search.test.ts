import { describe, expect, it } from 'vitest';
import { buildableItems, matchesItemQuery } from './index';

const find = (q: string) => buildableItems.filter((i) => matchesItemQuery(i, q)).map((i) => i.data.name);

describe('item search', () => {
  it('matches names case-insensitively', () => {
    expect(find('heartsteel')).toEqual(['Heartsteel']);
  });
  it('matches unique groups (Lifeline)', () => {
    const r = find('lifeline');
    for (const n of ["Sterak's Gage", 'Maw of Malmortius', 'Immortal Shieldbow', 'Protoplasm Harness']) expect(r).toContain(n);
  });
  it('matches shop categories (mage, marksman, tank)', () => {
    expect(find('mage')).toContain("Luden's Echo");
    expect(find('marksman')).toContain('Kraken Slayer');
    expect(find('tank')).toContain('Heartsteel');
  });
  it('requires every word to match', () => {
    expect(find('mage lifeline')).toContain("Archangel's Staff");
    expect(find('mage lifeline')).not.toContain("Sterak's Gage");
  });
  it('matches nicknames and passive names', () => {
    expect(find('boy band')).toContain('Heartsteel');
    expect(find('energized')).toContain('Statikk Shiv');
  });
});

describe('buildable items', () => {
  it("don't include un-upgraded Boots", () => {
    expect(buildableItems.some((i) => i.isBoots && i.data.tier < 2)).toBe(false);
    expect(buildableItems.some((i) => i.id === 1001)).toBe(false);
  });
});

describe('Dark Seal', () => {
  it('is buildable, shares the Glory group with Mejai\'s, and gives 4 AP per stack', async () => {
    const { itemInfo } = await import('./index');
    const { evaluate } = await import('../../model/evaluate');
    const { defaultInput } = await import('../../model/defaults');
    expect(itemInfo.get(1082)?.groups).toContain('glory');
    expect(itemInfo.get(3041)?.groups).toContain('glory');
    const input = defaultInput();
    input.items = [1082];
    const ap = (stacks: number) => {
      input.options['item:1082'] = { stacks };
      return evaluate(input, {}).sheet.total.ap;
    };
    expect(ap(10) - ap(0)).toBeCloseTo(40, 6);
  });
});
