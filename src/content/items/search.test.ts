import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { buildableItems, itemInfo, matchesItemQuery } from './index';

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
  it('is buildable, shares the Glory group with Mejai\'s, and gives 4 AP per stack', () => {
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

describe('item data (audit)', () => {
  it('Edge of Night and Banshee\'s Veil share the Annul group; Zhonya\'s is Stasis', () => {
    expect(itemInfo.get(3814)?.groups).toContain('annul');
    expect(itemInfo.get(3102)?.groups).toContain('annul');
    expect(itemInfo.get(3157)?.groups).toContain('stasis');
  });

  it('Manamune is buildable; Muramana and other transform-only items are not', () => {
    const ids = new Set(buildableItems.map((i) => i.id));
    expect(ids.has(3004)).toBe(true);
    for (const id of [3042, 3040, 3121, 2530]) expect(ids.has(id), String(id)).toBe(false);
  });

  it('Manamune: AD from 2% max mana; transformed (Muramana) adds Shock on-hit', () => {
    const input = defaultInput();
    input.items = [3004];
    const ev = evaluate(input, {});
    expect(ev.sheet.total.mana).toBeCloseTo(ev.sheet.base.mana + 1000, 6); // Muramana's 1000 mana
    input.scenario.combo = ['AA'];
    const rows = evaluate(input, { combo: true }).combo!.breakdown;
    expect(rows.find((r) => r.source === 'Muramana')!.raw).toBeCloseTo(0.012 * ev.sheet.total.mana, 6);
  });
});
