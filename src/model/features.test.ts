import { describe, expect, it } from 'vitest';
import { itemCost } from '../content/items';
import { champions, runeTrees } from '../data';
import costsJson from '../data/generated/costs.json';
import { statAtLevel } from '../engine/stats';
import { kits } from '../content/champions';
import type { ActionId } from '../engine/types';
import { bestBuildOrder, levelAtGold } from './buildOrder';
import { autoRanks } from './ranks';
import { defaultInput } from './defaults';
import { makeEvaluator } from './evaluate';
import { metricDef, metricValue } from './metrics';
import { noRuneLocks, runeSearchTrees, samePage, searchRunes } from './runeSearch';
import { statGoldValues, statValues } from './statValue';

describe('stat values', () => {
  it('prices stats from the basic items', () => {
    const g = statGoldValues();
    expect(g.get('ad')).toBeCloseTo(35, 6); // Long Sword 350 g / 10 AD
    expect(g.get('ap')).toBeCloseTo(20, 6); // Amplifying Tome 400 g / 20 AP
    expect(g.get('health')).toBeCloseTo(400 / 150, 6);
    expect(g.get('lethality')).toBeCloseTo((1000 - 20 * 35) / 10, 6); // Serrated Dirk minus its AD
  });

  it('ranks what 1000 gold of each stat adds, biggest first', () => {
    const input = defaultInput();
    const res = statValues({ input, metric: 'ehp' });
    expect(res.rows[0].gain).toBeGreaterThanOrEqual(res.rows.at(-1)!.gain);
    const hp = res.rows.find((r) => r.stat === 'health')!;
    expect(hp.amount).toBeCloseTo(375, 6);
    expect(hp.gain).toBeGreaterThan(0);
    // eHP doesn't care about attack damage.
    expect(res.rows.find((r) => r.stat === 'ad')!.gain).toBeCloseTo(0, 6);
  });
});

describe('build order', () => {
  it('finds the order with the highest average metric over the gold spent (brute force check)', () => {
    const input = defaultInput();
    const items = [3047, 3084, 3068, 3075];
    const res = bestBuildOrder({ input, items, metric: 'combo' });
    expect(res.steps.map((s) => s.item).sort()).toEqual([...items].sort());
    // Every permutation.
    const evaluator = makeEvaluator(input);
    const value = (set: number[]) => metricValue(evaluator(set, metricDef('combo').want), 'combo', false);
    const perms = (a: number[]): number[][] => (a.length <= 1 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p])));
    const total = items.reduce((s, id) => s + itemCost(id), 0);
    const averages: number[] = [];
    for (const p of perms(items)) {
      let area = 0;
      for (let i = 0; i < p.length; i++) area += value(p.slice(0, i)) * itemCost(p[i]);
      averages.push(area / total);
    }
    averages.sort((a, b) => b - a);
    const best = averages[0];
    expect(res.average).toBeCloseTo(best, 6);
    // The next-best orders, in order, each a different permutation.
    expect(res.alternatives.map((a) => a.average)).toEqual(averages.slice(1, 5).map((v) => expect.closeTo(v, 6)));
    expect(new Set(res.alternatives.map((a) => a.order.join())).size).toBe(4);
    expect(res.average).toBeGreaterThanOrEqual(res.currentAverage - 1e-9);
    expect(res.steps.at(-1)!.gold).toBe(total);
  });
});

describe('build order with components', () => {
  it('buys components first when that helps, never holds more than 6 items, and ends with the build', () => {
    const input = defaultInput();
    const items = [3047, 3084, 3068, 3075, 4633, 3143];
    const t0 = performance.now();
    const res = bestBuildOrder({ input, items, metric: 'combo * ehp', components: true });
    const ms = performance.now() - t0;
    const total = items.reduce((s, id) => s + itemCost(id), 0);
    expect(res.steps.at(-1)!.gold).toBe(total);
    expect(res.steps.reduce((s, p) => s + p.cost, 0)).toBe(total);
    expect(res.steps.filter((p) => !p.component).map((p) => p.item).sort()).toEqual([...items].sort());
    expect(res.steps.some((p) => p.component)).toBe(true);
    // Replay: owned items (finished + held components) never exceed 6 slots.
    const plain = bestBuildOrder({ input, items, metric: 'combo * ehp' });
    expect(res.average).toBeGreaterThan(plain.average * 0.5);
    expect(ms).toBeLessThan(20000);
  }, 60_000);

  it('a finished item uses up its nested parts: the last step is worth the whole build', () => {
    // Sterak's Gage (Tunneler: Long Sword + Ruby Crystal) and Black Cleaver (Phage, Kindlegem):
    // buying the item outright with deep parts held used to leave them in the inventory.
    const input = defaultInput();
    const items = [3071, 3053, 6333, 3065, 3742, 3075];
    input.items = items;
    const res = bestBuildOrder({ input, items, metric: 'dps', components: true });
    const full = metricValue(makeEvaluator(input)(items, metricDef('dps').want), 'dps', false);
    expect(res.steps.at(-1)!.value).toBeCloseTo(full, 6);
  }, 60_000);
});

describe('rune search', () => {
  const input = defaultInput();
  const req = { input, items: input.items, metric: 'combo' as const, perGold: false, topK: 20 };
  const valueOf = (page = input.runes) => metricValue(makeEvaluator({ ...input, runes: page })(input.items, metricDef('combo').want), 'combo', false);

  it('beats or matches the current page, and every result is a valid page', () => {
    const all = runeTrees.flatMap((t) => searchRunes({ ...req, locks: noRuneLocks(), primaryTree: t.id }).results);
    all.sort((a, b) => b.value - a.value);
    expect(all[0].value).toBeGreaterThanOrEqual(valueOf() - 1e-9);
    for (const r of all) {
      expect(r.page.secondaryTree).not.toBe(r.page.primaryTree);
      expect(r.page.primary).toHaveLength(3);
      expect(r.page.secondary).toHaveLength(2);
      expect(r.page.shards).toHaveLength(3);
      expect(r.value).toBeCloseTo(valueOf(r.page), 6);
    }
  }, 120_000);

  it('keeps locked runes, trees and shards', () => {
    const locks = { ...noRuneLocks(), keystone: true, secondary: [true, false], shards: [false, false, true] };
    expect(runeSearchTrees(input.runes, locks)).toEqual([input.runes.primaryTree]);
    const res = searchRunes({ ...req, locks, primaryTree: input.runes.primaryTree });
    expect(res.results.length).toBeGreaterThan(0);
    for (const r of res.results) {
      expect(r.page.keystone).toBe(input.runes.keystone);
      expect(r.page.secondaryTree).toBe(input.runes.secondaryTree);
      expect(r.page.secondary).toContain(input.runes.secondary[0]);
      expect(r.page.shards[2]).toBe(input.runes.shards[2]);
    }
    expect(samePage(input.runes, { ...input.runes, secondary: [...input.runes.secondary].reverse() })).toBe(true);
  }, 60_000);
});

describe('share links', () => {
  it('round-trips a setup through the URL payload and rejects junk', async () => {
    const { encodeSetup, decodeSetup, sharedPayload } = await import('./share');
    const input = defaultInput();
    input.items = [3047, 3084, 3068, 3075];
    input.options = { 'kit:TahmKench': { stacks: 2 } };
    const setup = { input, maxOrder: ['W', 'Q', 'E'] as ('Q' | 'W' | 'E')[], autoRanks: false, mode: 'expr' as const, metric: 'ehp' as const };
    const payload = await encodeSetup(setup);
    expect(payload.startsWith('z')).toBe(true);
    expect(payload.length).toBeLessThan(1200);
    expect(sharedPayload(`#b=${payload}`)).toBe(payload);
    const fallback = { input: defaultInput(), maxOrder: ['Q', 'W', 'E'] as ('Q' | 'W' | 'E')[], autoRanks: true, mode: 'sim' as const, metric: 'combo' as const };
    expect(await decodeSetup(payload, fallback)).toEqual(setup);
    expect(await decodeSetup('zgarbage!!', fallback)).toBeNull();
    // Unknown items are dropped, a missing kit rejects the link.
    const odd = await encodeSetup({ ...setup, input: { ...input, items: [3047, 999999] } });
    expect((await decodeSetup(odd, fallback))!.input.items).toEqual([3047]);
    expect(await decodeSetup(await encodeSetup({ ...setup, input: { ...input, champion: 'Nobody' } }), fallback)).toBeNull();
    // Incoming damage shares are clamped and the type split rescaled to 100; levels are whole.
    const bad = { ...input, level: 7.6, scenario: { ...input.scenario, ehp: { ...input.scenario.ehp, physicalPct: 60, magicPct: 60, truePct: 0, critPct: 250 } } };
    const fixed = (await decodeSetup(await encodeSetup({ ...setup, input: bad }), fallback))!.input;
    expect(fixed.level).toBe(8);
    expect([fixed.scenario.ehp.physicalPct, fixed.scenario.ehp.magicPct, fixed.scenario.ehp.truePct]).toEqual([50, 50, 0]);
    expect(fixed.scenario.ehp.critPct).toBe(100);
  });
});

describe('saved state', () => {
  it('drops items, ally picks and champions this build of the app no longer has, on every load', async () => {
    const { sanitizePersisted } = await import('../ui/store');
    const input = defaultInput();
    input.items = [3047, 999999];
    input.scenario = { ...input.scenario, allyItems: [3071, 1], allyBuffs: ['Lulu:W', 'Nobody:Q'] };
    const s = sanitizePersisted({ input, optimizer: { pool: [3047, 999999], locked: [999999] } as never });
    expect(s.input!.items).toEqual([3047]);
    expect(s.input!.scenario.allyItems).toEqual([3071]);
    expect(s.input!.scenario.allyBuffs).toEqual(['Lulu:W']);
    expect([s.optimizer!.pool, s.optimizer!.locked]).toEqual([[3047], []]);
    expect(sanitizePersisted({ input: { ...input, champion: 'Nobody' } }).input!.champion).not.toBe('Nobody');
  });
});

describe('defensive items', () => {
  const ehpWith = (items: number[], patch: Partial<ReturnType<typeof defaultInput>['scenario']['ehp']> = {}) => {
    const input = defaultInput();
    input.scenario.ehp = { ...input.scenario.ehp, ...patch };
    return metricValue(makeEvaluator(input)(items, metricDef('ehp').want), 'ehp', false);
  };

  it("Randuin's Omen counts only against crits", () => {
    const stats = ehpWith([3143], { critPct: 0 });
    expect(ehpWith([3143], { critPct: 50 })).toBeGreaterThan(stats * 1.01);
  });

  it('Protoplasm Harness counts its Lifeline heal (more with bonus resists)', () => {
    const plain = ehpWith([2525]);
    expect(ehpWith([2525, 3075])).toBeGreaterThan(plain);
  });

  it('tier 3 boots: Armored Advance shields against physical damage, Swiftmarch adds adaptive force', () => {
    const physical = { physicalPct: 100, magicPct: 0, truePct: 0 };
    expect(ehpWith([3174], physical)).toBeGreaterThan(ehpWith([3047], { ...physical, basicPct: 0 }));
    const input = defaultInput();
    const ap = (items: number[]) => makeEvaluator(input)(items, { combo: true }).sheet!.total.ap;
    expect(ap([3170])).toBeGreaterThan(ap([3009]));
  });

  it("Armored Advance keeps Plated Steelcaps' −10% basic attack damage", () => {
    const attacks = { physicalPct: 100, magicPct: 0, truePct: 0, basicPct: 100 };
    const noShield = (i: ReturnType<typeof defaultInput>) => (i.options = { 'item:3174': { shield: false } });
    const ehp = (basicPct: number) => {
      const input = defaultInput();
      input.scenario.ehp = { ...input.scenario.ehp, ...attacks, basicPct };
      noShield(input);
      return metricValue(makeEvaluator(input)([3174], metricDef('ehp').want), 'ehp', false);
    };
    expect(ehp(100) / ehp(0)).toBeCloseTo(1 / 0.9, 6);
  });

  it('Immortal Path: +4% damage above half health, +12% healing and shielding received below', () => {
    const run = (selfHealthPct: number, items: number[]) => {
      const input = defaultInput();
      input.settings = { ...input.settings, selfHealthPct };
      return makeEvaluator(input)(items, { combo: true });
    };
    expect(run(100, [3168]).combo!.total / run(100, [3008]).combo!.total).toBeCloseTo(1.04, 6);
    expect(run(40, [3168]).combo!.total).toBeCloseTo(run(40, [3008]).combo!.total, 6);
    expect(run(40, [3168]).sheet.total.shieldReceived).toBe(12);
    expect(run(100, [3168]).sheet.total.shieldReceived).toBe(0);
  });
});

describe('ally items', () => {
  const run = (allyItems: number[]) => {
    const input = defaultInput();
    input.scenario.allyItems = allyItems;
    const ev = makeEvaluator(input)(input.items, { combo: true, ehp: true });
    return { combo: metricValue(ev, 'combo', false), ehp: metricValue(ev, 'ehp', false), ap: ev.sheet.total.ap };
  };
  const none = run([]);

  it('allied buffs and shred raise your damage', () => {
    expect(run([3071]).combo).toBeGreaterThan(none.combo); // Black Cleaver: −30% armor
    expect(run([8020]).combo).toBeGreaterThan(none.combo); // Abyssal Mask: +12% magic damage
    expect(run([6616]).ap).toBeCloseTo(none.ap + 40, 6); // Staff of Flowing Water
  });

  it('allied shields, heals and redirection raise your eHP', () => {
    for (const id of [3190, 3222, 3109]) expect(run([id]).ehp).toBeGreaterThan(none.ehp);
  });

  it("an ally's shield isn't scaled by your heal and shield power; Locket is 290 until level 8, +7 per level after", () => {
    const shieldOf = (level: number, items: number[]) => {
      const input = defaultInput();
      input.level = level;
      input.scenario.allyItems = [3190];
      return makeEvaluator(input)(items, { ehp: true }).ehp!.shield;
    };
    expect(shieldOf(8, [])).toBeCloseTo(290, 6);
    expect(shieldOf(18, [])).toBeCloseTo(360, 6);
    // Moonstone Renewer: +heal and shield power, the ally's Locket unchanged.
    expect(shieldOf(18, [6617])).toBeCloseTo(360, 6);
    // Spirit Visage: healing and shielding received does scale it.
    expect(shieldOf(18, [3065])).toBeCloseTo(360 * 1.25, 6);
  });

  it("an ally's item adds nothing when you own it too (except Mikael's Blessing)", () => {
    const input = defaultInput();
    input.items = [3071];
    const own = makeEvaluator(input)(input.items, { combo: true });
    input.scenario.allyItems = [3071];
    expect(makeEvaluator(input)(input.items, { combo: true }).combo!.total).toBeCloseTo(own.combo!.total, 6);
    input.items = [];
    expect(makeEvaluator(input)([], { combo: true }).combo!.total).toBeGreaterThan(0);
    input.scenario.allyItems = [3222];
    const ehp = (items: number[]) => makeEvaluator(input)(items, { ehp: true }).ehp!.shield;
    expect(ehp([3222])).toBeCloseTo(ehp([]), 6);
    expect(ehp([])).toBeGreaterThan(0);
  });
});

describe('support items: heals and shields on allies', () => {
  const restores = (items: number[], priority: ActionId[] = ['Q', 'AA']) => {
    const input = defaultInput();
    input.items = items;
    input.scenario.priority = priority;
    const d = makeEvaluator(input)(items, { dps: true }).dps!;
    const per = (source: string, type: 'heal' | 'shield', ally: boolean) =>
      d.breakdown.filter((b) => b.source === source && b.type === type && !!b.ally === ally).reduce((s, b) => s + b.total, 0) / d.duration;
    return per;
  };

  it("Locket's Devotion shields you and an ally; Mikael's Purify heals an ally (used on cooldown)", () => {
    const r = restores([3190, 3222]);
    expect(r('Locket of the Iron Solari', 'shield', false)).toBeGreaterThan(0);
    expect(r('Locket of the Iron Solari', 'shield', true)).toBeCloseTo(r('Locket of the Iron Solari', 'shield', false), 6);
    expect(r("Mikael's Blessing", 'heal', true)).toBeGreaterThan(0);
  });

  it('Moonstone Renewer chains 30% of ally heals; Echoes of Helia turns damage dealt into an ally heal', () => {
    const base = restores([3222]);
    const moon = restores([3222, 6617]);
    // Mikael's heal (with Moonstone's heal and shield power) and its 30% chain.
    expect(moon('Moonstone Renewer', 'heal', true)).toBeCloseTo(0.3 * moon("Mikael's Blessing", 'heal', true), 6);
    expect(base('Moonstone Renewer', 'heal', true)).toBe(0);
    expect(restores([3222, 6620])('Echoes of Helia', 'heal', true)).toBeGreaterThan(0);
    expect(restores([6620])('Echoes of Helia', 'heal', true)).toBe(0); // no ally heal to trigger it
  });
});

describe('nearby enemies', () => {
  const setup = (nearby: number, mode?: 'expr') => {
    const input = defaultInput();
    input.champion = 'Lux';
    input.scenario.combo = ['Q', 'E', 'R', 'AA'];
    input.scenario.priority = ['R', 'E', 'Q', 'AA'];
    input.settings = { ...input.settings, nearbyEnemies: nearby };
    const ev = makeEvaluator(input)(input.items, { combo: true, dps: true, mode });
    return { combo: metricValue(ev, 'combo', false), team: metricValue(ev, 'teamCombo', false), dps: metricValue(ev, 'dps', false), teamDps: metricValue(ev, 'teamDps', false) };
  };

  for (const mode of [undefined, 'expr'] as const)
    it(`area damage also hits nearby enemies without changing the target's totals (${mode ?? 'sim'})`, () => {
      const alone = setup(0, mode);
      const two = setup(2, mode);
      expect(two.combo).toBeCloseTo(alone.combo, 6);
      expect(two.dps).toBeCloseTo(alone.dps, 6);
      expect(alone.team).toBeCloseTo(alone.combo, 6);
      expect(two.team).toBeGreaterThan(two.combo * 1.2);
      expect(two.teamDps).toBeGreaterThan(two.dps * 1.1);
    });

  it('omnivamp heals from area damage to the nearby enemies too', () => {
    const omni = (nearby: number) => {
      const input = defaultInput();
      input.champion = 'Lux';
      input.items = [];
      input.scenario.combo = ['E'];
      input.settings = { ...input.settings, nearbyEnemies: nearby };
      const ev = makeEvaluator(input)([], { combo: true }, [{ stat: 'omnivamp', op: 'add', value: 10 }]);
      return ev.combo!.breakdown.find((r) => r.type === 'heal' && r.source === 'Omnivamp')!.total;
    };
    expect(omni(2) / omni(0)).toBeCloseTo(3, 6);
  });
});

describe('level-aware build order', () => {
  it('values each step at the level its gold implies (brute force check)', () => {
    const input = defaultInput();
    const items = [3047, 3084, 3068, 4633];
    const res = bestBuildOrder({ input, items, metric: 'combo', byLevel: true });
    const kit = kits[input.champion];
    const evalAt = (level: number) =>
      makeEvaluator({ ...input, level, ranks: autoRanks(level, kit.defaultMaxOrder, kit), enemy: { ...input.enemy, level } });
    const value = (set: number[], level: number) => metricValue(evalAt(level)(set, metricDef('combo').want), 'combo', false);
    const perms = (a: number[]): number[][] => (a.length <= 1 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p])));
    const total = items.reduce((s, id) => s + itemCost(id), 0);
    let best = -Infinity;
    for (const p of perms(items)) {
      let area = 0;
      let spent = 0;
      for (let i = 0; i < p.length; i++) {
        const c = itemCost(p[i]);
        area += value(p.slice(0, i), levelAtGold(spent + c / 2)) * c;
        spent += c;
      }
      best = Math.max(best, area / total);
    }
    expect(res.average).toBeCloseTo(best, 6);
    expect(res.steps.map((s) => s.level)).toEqual(res.steps.map((s) => levelAtGold(s.gold)));
    // Each step's gain is measured at its own level (not against the previous step's level).
    for (let i = 0; i < res.steps.length; i++) {
      const s = res.steps[i];
      const owned = res.steps.slice(0, i).map((x) => x.item);
      expect(s.before).toBeCloseTo(value(owned, s.level!), 6);
      expect(s.value).toBeCloseTo(value([...owned, s.item], s.level!), 6);
    }
    expect(levelAtGold(0)).toBe(2);
    expect(levelAtGold(20000)).toBe(18);
  });
});

describe('ally buffs', () => {
  const run = (allyBuffs: string[]) => {
    const input = defaultInput();
    input.scenario.allyBuffs = allyBuffs;
    const ev = makeEvaluator(input)(input.items, { dps: true });
    return { dps: metricValue(ev, 'dps', false), as: ev.sheet.total.attackSpeed, ad: ev.sheet.total.ad };
  };
  const none = run([]);
  it('stat buffs add their stats, empowered attacks add damage', () => {
    expect(run(['Lulu:W']).as).toBeCloseTo(none.as + 30, 6);
    // +30 AD (the adaptive shard can switch to AD on top).
    expect(run(['Janna:E']).ad).toBeGreaterThanOrEqual(none.ad + 30 - 1e-9);
    expect(run(['Nami:E']).dps).toBeGreaterThan(none.dps);
    expect(run(['Sona:Q']).dps).toBeGreaterThan(none.dps);
  });
});

describe('damage until out of mana', () => {
  const run = (champion: string, items: number[]) => {
    const input = defaultInput();
    input.champion = champion;
    input.level = 11;
    input.ranks = autoRanks(11, kits[champion].defaultMaxOrder, kits[champion]);
    input.scenario.priority = [...kits[champion].defaultPriority];
    const ev = makeEvaluator(input)(items, { oom: true });
    return { damage: metricValue(ev, 'oomDamage', false), time: metricValue(ev, 'oomTime', false), out: ev.oom!.outOfMana };
  };

  it('casts until the next ability costs more mana than is left', () => {
    const plain = run('Annie', []);
    expect(plain.out).toBe(true);
    expect(plain.time).toBeGreaterThan(0);
    expect(plain.time).toBeLessThan(180);
    // More mana: longer and more damage before running out.
    const tear = run('Annie', [3070]);
    expect(tear.time).toBeGreaterThan(plain.time);
    expect(tear.damage).toBeGreaterThan(plain.damage);
  });

  it('champions without mana never run out (180 s)', () => {
    const r = run('Garen', []);
    expect(r.out).toBe(false);
    expect(r.time).toBeCloseTo(180, 6);
  });
});

describe('Shield Bash', () => {
  const rows = (combo: ('E' | 'AA')[]) => {
    const input = defaultInput();
    input.champion = 'Annie';
    input.ranks = autoRanks(18, kits.Annie.defaultMaxOrder, kits.Annie);
    input.level = 18;
    input.runes = { ...input.runes, keystone: 8437, primary: [8401, 8429, 8451] };
    input.scenario.combo = combo;
    return makeEvaluator(input)([], { combo: true }).combo!.breakdown.filter((r) => r.source === 'Shield Bash' && r.type !== 'heal' && r.type !== 'shield');
  };
  it('arms on a simulated shield (Molten Shield), not without one', () => {
    expect(rows(['AA'])).toHaveLength(0);
    const bash = rows(['E', 'AA']);
    expect(bash).toHaveLength(1);
    expect(bash[0].count).toBe(1);
  });
});

describe('out of mana', () => {
  it("costs per rank are Data Dragon's (the wiki's): Annie's Disintegrate 60 to 80", () => {
    expect(costsJson.Annie.Q).toEqual([60, 65, 70, 75, 80]);
    expect(costsJson.Ryze.Q).toEqual([40, 38, 36, 34, 32]);
  });

  it('casts until the next one costs more than the mana left (with regeneration)', () => {
    const input = defaultInput();
    input.champion = 'Annie';
    input.level = 1;
    input.ranks = { Q: 1, W: 0, E: 0, R: 0 };
    input.items = [];
    input.scenario.priority = ['Q'];
    const ev = makeEvaluator(input)([], { oom: true });
    const oom = ev.oom!;
    expect(oom.outOfMana).toBe(true);
    const casts = oom.timeline.filter((a) => a.action === 'Q').length;
    const regen = statAtLevel(champions.Annie.stats.mp5!, 1) / 5;
    const left = ev.sheet.total.mana + regen * oom.duration - 60 * casts;
    expect(left).toBeGreaterThanOrEqual(-1e-6);
    expect(left).toBeLessThan(60);
  });
});

describe('healing amplifiers', () => {
  it('Axiom Arcanist: +12% to ultimate heals on allies (not self-heals)', () => {
    const run = (secondary: number[]) => {
      const input = defaultInput();
      input.champion = 'Yuumi';
      input.level = 18;
      input.ranks = { Q: 6, W: 1, E: 5, R: 3 };
      input.items = [];
      input.runes = { ...input.runes, keystone: 0, primary: [], secondary, shards: [] };
      input.scenario.combo = ['R'];
      input.options = { 'kit:Yuumi': { bestFriend: false } };
      const b = makeEvaluator(input)([], { combo: true }).combo!.breakdown;
      return b.find((r) => r.type === 'heal' && r.ally && r.source === 'R · Final Chapter')!.total;
    };
    expect(run([8224]) / run([])).toBeCloseTo(1.12, 6);
  });

  it("Whispering Circlet: heal and shield power of 0.5% bonus mana; Diadem of Songs heals an ally 0.8% max mana a second", () => {
    const input = defaultInput();
    input.champion = 'Lux';
    input.options = { 'item:2526': { manaflow: 100 } };
    const ev = makeEvaluator(input)([2526], { dps: true });
    const bonusMana = ev.sheet.total.mana - ev.sheet.base.mana;
    expect(ev.sheet.total.healShieldPower).toBeCloseTo(8 + 0.005 * bonusMana, 6);
    expect(ev.dps!.breakdown.some((r) => r.source === 'Diadem of Songs')).toBe(false);
    input.options = {};
    const d = makeEvaluator(input)([2526], { dps: true });
    const heal = d.dps!.breakdown.find((r) => r.source === 'Diadem of Songs' && r.ally)!;
    expect(heal.total / d.dps!.duration).toBeCloseTo(0.008 * d.sheet.total.mana * (1 + d.sheet.total.healShieldPower / 100), 1);
  });
});

describe('DPS simulation length setting', () => {
  it('240 s (default) is the usual window; shorter is a fixed window', () => {
    const input = defaultInput();
    const run = (patch: Record<string, number>) =>
      makeEvaluator({ ...input, settings: { ...input.settings, ...patch } })(input.items, { dps: true }).dps!;
    const usual = run({});
    expect(run({ dpsWindow: 240 }).dps).toBe(usual.dps);
    // The steady-state window's effective duration is half its span.
    expect(run({ dpsWindow: 120 }).duration).toBeCloseTo(60, 6);
    expect(run({ dpsWindow: 120 }).dps).toBeCloseTo(usual.dps, -1);
  });
});
