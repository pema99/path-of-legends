import { describe, expect, it } from 'vitest';
import { ANY_BOOTS, ANY_SUPPORT, defaultPool, itemInfo, recommendedPool } from '../content/items';
import { defaultInput } from './defaults';
import { contextMetrics, MAX_CANDIDATES, optimize, planSearch, planSearchWith, scoreBuilds } from './optimizer';

describe('recommended pool', () => {
  it("contains what players build on Tahm Kench, within the modeled, buyable items", () => {
    const pool = recommendedPool('TahmKench', true);
    expect(pool).toContain(3084); // Heartsteel
    expect(pool).toContain(3047); // Plated Steelcaps
    expect(pool).not.toContain(1001); // un-upgraded Boots aren't buildable at all
    expect(pool.length).toBeGreaterThan(10);
    for (const id of pool) {
      expect(itemInfo.get(id)?.behavior).toBeDefined();
      expect(itemInfo.get(id)?.rangedOnly).toBe(false);
    }
  });

  it('falls back to every buyable item for champions not in the snapshot', () => {
    expect(recommendedPool('NotAChampion', true).length).toBeGreaterThan(MAX_CANDIDATES);
  });
});

describe('screening', () => {
  const base = { input: defaultInput(), pool: defaultPool, locked: [3047], perGold: false };

  it('caps the candidates so 6-item searches stay exhaustive', () => {
    const plan = planSearch({ ...base, slots: 6, metric: 'combo' });
    expect(plan.candidates.length).toBeLessThanOrEqual(MAX_CANDIDATES);
    expect(plan.screened).toBeGreaterThan(0);
    expect(plan.total).toBeLessThanOrEqual(250_000);
  });

  it('plans the same with the screening scored in parallel shares (as the workers do)', async () => {
    const req = { ...base, slots: 5, metric: 'combo' };
    const parallel = await planSearchWith(req, async (builds) => {
      const parts = [0, 1, 2].map((i) => scoreBuilds(req, builds.filter((_, j) => j % 3 === i)));
      return builds.map((_, j) => parts[j % 3][Math.floor(j / 3)]);
    });
    expect(parallel.screened).toBeGreaterThan(0);
    expect(parallel).toEqual(planSearch(req));
  }, 60_000);

  for (const metric of ['combo', 'ehp'] as const)
    it(`finds the same best ${metric} build as an unscreened exhaustive search (4 items, full pool)`, () => {
      const req = { ...base, slots: 4, metric, topK: 1 };
      const screened = optimize(req);
      const full = optimize({ ...req, screening: false });
      expect(full.method).toBe('exhaustive');
      expect(screened.results[0].value).toBeCloseTo(full.results[0].value, 9);
    }, 120_000);
});

describe('progress', () => {
  it('rises steadily and ends at 100%, even when pruning skips most builds', () => {
    const req = { input: defaultInput(), pool: defaultPool, locked: [3047], perGold: false, slots: 3, metric: 'combo' as const, topK: 1 };
    const fractions: number[] = [];
    const res = optimize(req, (done, total) => fractions.push(done / total));
    expect(res.method).toBe('exhaustive');
    // Pruning: far fewer builds evaluated than the tree holds, so evaluated / total alone would stop short.
    expect(res.evaluated).toBeLessThan(planSearch(req).total);
    expect(fractions.length).toBeGreaterThan(10);
    for (let i = 1; i < fractions.length; i++) expect(fractions[i]).toBeGreaterThanOrEqual(fractions[i - 1]);
    expect(fractions.at(-1)).toBe(1);
  }, 60_000);
});

describe('recommended runes', () => {
  it("map Lolalytics' most-played page onto the rune trees", async () => {
    const { recommendedRunes, initialInput } = await import('./defaults');
    const page = recommendedRunes('TahmKench')!;
    expect(page).toBeDefined();
    expect(page.keystone).toBe(8437); // Grasp of the Undying
    expect(page.primaryTree).toBe(8400); // Resolve
    expect(page.primary).toHaveLength(3);
    expect(page.secondary).toHaveLength(2);
    expect(page.shards).toHaveLength(3);
    expect(initialInput().runes).toEqual(page);
    expect(recommendedRunes('NotAChampion')).toBeUndefined();
  });
});

describe('small pools', () => {
  it('fill as many slots as the pool and unique groups allow', () => {
    const input = defaultInput();
    // One candidate beside a locked item, six slots: the two-item build.
    const two = optimize({ input, pool: [3068], locked: [3084], slots: 6, metric: 'combo', perGold: false, topK: 5 });
    expect(two.error).toBeUndefined();
    expect(two.results[0].items.sort()).toEqual([3068, 3084].sort());
    // Only boots in the pool: one of them.
    const boots = optimize({ input, pool: [3047, 3111, 3006], locked: [], slots: 3, metric: 'ehp', perGold: false, topK: 5 });
    expect(boots.results.length).toBe(3);
    for (const r of boots.results) expect(r.items.length).toBe(1);
  });
});

describe('pseudo-items', () => {
  const boots = (ids: number[]) => ids.filter((id) => itemInfo.get(id)?.isBoots).length;
  const pool = [3047, 3111, 3006, 3068, 3084, 3075, 3143, 3065, 3869, 3870];

  it('"Any boots" puts exactly one pair of boots in every build', () => {
    const res = optimize({ input: defaultInput(), pool, locked: [ANY_BOOTS], slots: 3, metric: 'ehp', perGold: false, topK: 10 });
    expect(res.error).toBeUndefined();
    expect(res.results.length).toBe(10);
    for (const r of res.results) {
      expect(r.items).toHaveLength(3);
      expect(boots(r.items)).toBe(1);
    }
    // Best builds first, across every boots choice.
    for (let i = 1; i < res.results.length; i++) expect(res.results[i].value).toBeLessThanOrEqual(res.results[i - 1].value);
  });

  it('"Any support item" too, and both together', () => {
    const res = optimize({ input: defaultInput(), pool, locked: [ANY_BOOTS, ANY_SUPPORT], slots: 3, metric: 'ehp', perGold: false, topK: 5 });
    for (const r of res.results) {
      expect(boots(r.items)).toBe(1);
      expect(r.items.filter((id) => id === 3869 || id === 3870)).toHaveLength(1);
    }
  });

  it('is already met by locked boots; no boots for Cassiopeia; an error without any in the pool', () => {
    const met = optimize({ input: defaultInput(), pool, locked: [ANY_BOOTS, 3047], slots: 3, metric: 'ehp', perGold: false, topK: 3 });
    for (const r of met.results) expect(r.items).toContain(3047);
    const cass = defaultInput();
    cass.champion = 'Cassiopeia';
    const c = optimize({ input: cass, pool, locked: [ANY_BOOTS], slots: 3, metric: 'combo', perGold: false, topK: 3 });
    for (const r of c.results) expect(boots(r.items)).toBe(0);
    const none = optimize({ input: defaultInput(), pool: [3068, 3084], locked: [ANY_BOOTS], slots: 2, metric: 'ehp', perGold: false, topK: 3 });
    expect(none.error).toMatch(/boots/i);
  });
});

describe('context metrics after the search', () => {
  it('noContext leaves them out; contextMetrics fills the same values', () => {
    const req = { input: defaultInput(), pool: [3068, 3084, 3075, 3143, 3065], locked: [3047], slots: 3, metric: 'combo' as const, perGold: false, topK: 4 };
    const full = optimize(req);
    const bare = optimize({ ...req, noContext: true });
    expect(bare.results.map((r) => r.items)).toEqual(full.results.map((r) => r.items));
    expect(bare.results.map((r) => r.cost)).toEqual(full.results.map((r) => r.cost));
    for (const r of bare.results) expect(r.metrics).toEqual({});
    expect(contextMetrics(req, bare.results.map((r) => r.items))).toEqual(full.results.map((r) => r.metrics));
  });
});
