import { describe, expect, it } from 'vitest';
import { kits } from '../content/champions';
import { passiveDamage } from '../content/champions/tahmKench';
import { champions } from '../data';
import { defaultInput } from '../model/defaults';
import { evaluate } from '../model/evaluate';
import { optimize } from '../model/optimizer';
import { autoRanks } from '../model/ranks';
import { effectiveResist, resistMultiplier } from './damage';
import { computeEhp } from './ehp';
import { baseSheet, resolveSheet } from './stats';

const tahm = champions.TahmKench;

describe('stats', () => {
  it('applies the level growth curve', () => {
    expect(baseSheet(tahm.stats, 1, 'ap').base.health).toBeCloseTo(640);
    // growth factor at 18 is exactly 17 × 1.0
    expect(baseSheet(tahm.stats, 18, 'ap').base.health).toBeCloseTo(640 + 103 * 17);
  });

  it('orders stages: conversion before multiplier', () => {
    const start = baseSheet(tahm.stats, 18, 'ap');
    const s = resolveSheet(start, [
      { stat: 'health', op: 'add', value: 1000 },
      { stat: 'ap', op: 'add', value: 100 },
      { stat: 'ap', op: 'add', stage: 3, value: (sh) => 0.02 * (sh.total.health - sh.base.health) },
      { stat: 'ap', op: 'mul', value: 1.3, stage: 4 },
    ]);
    expect(s.total.ap).toBeCloseTo((100 + 20) * 1.3);
  });

  it('resolves adaptive force by bonus stats, falling back to champion type', () => {
    const start = baseSheet(tahm.stats, 1, 'ap');
    expect(resolveSheet(start, [{ stat: 'adaptiveForce', op: 'add', value: 9 }]).total.ap).toBeCloseTo(9);
    const ad = resolveSheet(start, [
      { stat: 'adaptiveForce', op: 'add', value: 10 },
      { stat: 'ad', op: 'add', value: 20 },
    ]);
    expect(ad.adaptiveAs).toBe('ad');
    expect(ad.total.ad - ad.base.ad).toBeCloseTo(26);
  });
});

describe('damage', () => {
  it('applies reductions and penetration in order', () => {
    expect(effectiveResist(100, { flatReduction: 0, pctReduction: 0.3, pctPen: 0.4, flatPen: 10 })).toBeCloseTo(32);
    expect(effectiveResist(10, { flatReduction: 0, pctReduction: 0, pctPen: 0, flatPen: 30 })).toBe(0);
    expect(resistMultiplier(100)).toBeCloseTo(0.5);
    expect(resistMultiplier(-50)).toBeCloseTo(2 - 100 / 150);
  });
});

describe('Tahm Kench', () => {
  it('computes An Acquired Taste', () => {
    const start = baseSheet(tahm.stats, 11, 'ap');
    const s = resolveSheet(start, [
      { stat: 'health', op: 'add', value: 1000 },
      { stat: 'ap', op: 'add', value: 100 },
    ]);
    expect(passiveDamage(s)).toBeCloseTo(55 + 40 + 12.5);
    expect(passiveDamage(baseSheet(tahm.stats, 18, 'ap'))).toBeCloseTo(60); // flat after 12
  });

  it('combo reaches 3 stacks and devours', () => {
    const input = defaultInput();
    input.scenario.combo = ['AA', 'Q', 'AA', 'R'];
    const e = evaluate(input, { combo: true });
    const sources = e.combo!.breakdown.map((r) => r.source);
    expect(sources).toContain('R · Regurgitate');
    expect(e.combo!.notes).toEqual([]);
  });

  it('skips R without stacks and notes it', () => {
    const input = defaultInput();
    input.scenario.combo = ['R'];
    const e = evaluate(input, { combo: true });
    expect(e.combo!.total).toBe(0);
    expect(e.combo!.notes.length).toBe(1);
  });

  it('Bloodletter pre-applied deals more than simulated', () => {
    const input = defaultInput();
    input.items = [8010];
    const pre = evaluate(input, { combo: true }).combo!.total;
    input.options['item:8010'] = { mode: 'sim' };
    const sim = evaluate(input, { combo: true }).combo!.total;
    expect(pre).toBeGreaterThan(sim);
  });

  it('auto-levels abilities', () => {
    expect(autoRanks(18, ['Q', 'W', 'E'])).toEqual({ Q: 5, W: 5, E: 5, R: 3 });
    expect(autoRanks(6, ['Q', 'W', 'E'])).toEqual({ Q: 3, W: 1, E: 1, R: 1 });
  });
});

describe('steady-state DPS', () => {
  const builds = [
    [3047, 3084, 3068],
    [3047, 6653, 8010, 4633, 3089, 3115],
    [3047, 3748, 6662, 3084, 3068, 2502],
    [],
  ];
  for (const items of builds)
    it(`matches a very long fight (${items.join(',') || 'no items'})`, () => {
      const input = defaultInput();
      input.items = items;
      const fast = evaluate(input, { dps: true }).dps!.dps;
      // Brute force: the same rotation measured over ~3000 s.
      const slow = evaluate(input, { dps: { minWindow: 3000, maxHorizon: 4000 } }).dps!.dps;
      expect(Math.abs(fast - slow) / slow).toBeLessThan(0.01);
    });
});

describe('expression mode', () => {
  it('single ability: cast once per effective cooldown', () => {
    const input = defaultInput();
    input.items = [3047, 6653];
    input.scenario.priority = ['Q'];
    const ev = evaluate(input, { dps: true, mode: 'expr' });
    const haste = ev.sheet.total.abilityHaste + ev.sheet.total.basicAbilityHaste;
    const cd = (kits.TahmKench.abilities.Q.cooldown(input.ranks.Q) * 100) / (100 + haste);
    expect(ev.dps!.breakdown.find((r) => r.source === 'Q · Tongue Lash')!.count).toBeCloseTo(1 / cd, 6);
  });

  it('combo: the combo in order, ignoring only cast conditions', () => {
    const input = defaultInput();
    input.items = [3047, 2510, 6653];
    input.scenario.combo = ['W', 'AA', 'Q', 'AA', 'Q', 'AA'];
    const sim = evaluate(input, { combo: true }).combo!.total;
    expect(evaluate(input, { combo: true, mode: 'expr' }).combo!.total).toBeCloseTo(sim, 6);
  });

  // Effects that depend on several actions, internal cooldowns and target health: the
  // analytical DPS an item adds stays within 25% of what the simulation says it adds (a 60 s
  // window samples the beat between attacks and cooldowns: a few % noise on each DPS, more on
  // the difference of two).
  const marginal = (item: number, mode: 'sim' | 'expr') => {
    const input = defaultInput();
    input.runes = { ...input.runes, keystone: 0, primary: [], secondary: [] };
    input.items = [3047, 3084];
    const base = evaluate(input, { dps: true, mode }).dps!.dps;
    input.items = [3047, 3084, item];
    return evaluate(input, { dps: true, mode }).dps!.dps - base;
  };
  for (const [id, name] of [
    [2510, 'Dusk and Dawn (Spellblade)'],
    [3078, 'Trinity Force (Spellblade)'],
    [3100, 'Lich Bane (Spellblade)'],
    [3153, 'Blade of the Ruined King (current health)'],
    [6653, "Liandry's Torment (burn refresh)"],
    [3068, 'Sunfire Aegis (periodic)'],
  ] as const)
    it(`item value close to the simulation: ${name}`, () => {
      const sim = marginal(id, 'sim');
      expect(Math.abs(marginal(id, 'expr') - sim) / sim).toBeLessThan(0.25);
    });

  // Ultimates whose effect outlasts the short window: Ragnarok kept up by attacks, Dragon Form
  // kept up by Fury. Before the long-cooldown term followed a persisting effect, these were
  // 17-20% low.
  for (const champion of ['Olaf', 'Shyvana'])
    it(`ultimate kept up for the whole fight: ${champion}`, () => {
      const kit = kits[champion];
      const input = defaultInput();
      input.champion = champion;
      input.level = 18;
      input.ranks = autoRanks(18, kit.defaultMaxOrder, kit);
      input.items = [];
      input.scenario.priority = [...kit.defaultPriority];
      const sim = evaluate(input, { dps: true }).dps!.dps;
      expect(Math.abs(evaluate(input, { dps: true, mode: 'expr' }).dps!.dps / sim - 1)).toBeLessThan(0.05);
    });

  // Long-cooldown item actives used on cooldown were cast only in the warmup (Redemption's heal
  // and damage missing), and two long cooldowns shared one averaged cooldown.
  it('long item actives and several long cooldowns, each at its own rate', () => {
    const input = defaultInput();
    input.champion = 'Galio';
    input.level = 9;
    input.ranks = autoRanks(9, kits.Galio.defaultMaxOrder, kits.Galio);
    input.items = [3190, 3107];
    input.scenario.priority = [...kits.Galio.defaultPriority];
    const rate = (mode: 'sim' | 'expr', source: string, type: string) => {
      const d = evaluate(input, { dps: true, mode }).dps!;
      return d.breakdown.filter((r) => r.source === source && r.type === type).reduce((s, r) => s + r.total, 0) / d.duration;
    };
    for (const [source, type] of [['Locket of the Iron Solari', 'shield'], ['Redemption', 'heal'], ['Redemption', 'true'], ["R · Hero's Entrance", 'shield']]) {
      const sim = rate('sim', source, type);
      expect(sim, source).toBeGreaterThan(0);
      expect(Math.abs(rate('expr', source, type) / sim - 1), `${source} ${type}`).toBeLessThan(0.05);
    }
  });

  it('abilities that can never be cast alone deal nothing in DPS, Analytical included', () => {
    const input = defaultInput();
    input.items = []; // no periodic items: only R can deal damage
    input.scenario.priority = ['R'];
    expect(evaluate(input, { dps: true }).dps!.dps).toBe(0); // no stacks without autos/Q
    // Analytical DPS honors cast conditions too (only Analytical combos ignore them).
    expect(evaluate(input, { dps: true, mode: 'expr' }).dps!.dps).toBe(0);
  });
});

describe('eHP', () => {
  it('ignores a magic shield against pure physical damage', () => {
    const s = baseSheet(tahm.stats, 1, 'ap');
    const settings = {
      physicalPct: 100,
      magicPct: 0,
      truePct: 0,
      enemyLethality: 0,
      enemyArmorPenPct: 0,
      enemyMagicPenFlat: 0,
      enemyMagicPenPct: 0,
      basicPct: 0,
      critPct: 0,
    };
    const without = computeEhp(s, [], settings).ehp;
    const withShield = computeEhp(s, [{ magicShield: 300 }], settings);
    expect(withShield.ehp).toBeCloseTo(without);
    expect(withShield.ehpMagic).toBeGreaterThan(computeEhp(s, [], settings).ehpMagic + 299);
    expect(without).toBeCloseTo(640 * (1 + s.total.armor / 100));
  });

  it('applies basic-attack and crit reductions to their shares of physical damage', () => {
    const s = baseSheet(tahm.stats, 1, 'ap');
    const settings = {
      physicalPct: 100,
      magicPct: 0,
      truePct: 0,
      enemyLethality: 0,
      enemyArmorPenPct: 0,
      enemyMagicPenFlat: 0,
      enemyMagicPenPct: 0,
      basicPct: 50,
      critPct: 40,
    };
    const without = computeEhp(s, [], settings).ehp;
    // Steelcaps: −10% on the 50% from basic attacks → 5% less physical damage.
    expect(computeEhp(s, [{ reduction: { basic: 0.1 } }], settings).ehp).toBeCloseTo(without / 0.95, 6);
    // Randuin's: −30% on crits, 40% of the 50% basic share → 6% less.
    expect(computeEhp(s, [{ reduction: { crit: 0.3 } }], settings).ehp).toBeCloseTo(without / 0.94, 6);
    // Both: the basic share keeps 0.9 × (0.6 + 0.4 × 0.7) = 0.792.
    expect(computeEhp(s, [{ reduction: { basic: 0.1 } }, { reduction: { crit: 0.3 } }], settings).ehp).toBeCloseTo(without / (0.5 + 0.5 * 0.792), 6);
    // No basic attacks: neither matters.
    const noBasic = { ...settings, basicPct: 0 };
    expect(computeEhp(s, [{ reduction: { basic: 0.1, crit: 0.3 } }], noBasic).ehp).toBeCloseTo(computeEhp(s, [], noBasic).ehp, 6);
  });
});

describe('optimizer pruning', () => {
  const pool = [3068, 6664, 3084, 3083, 3075, 3143, 3065, 3089, 6653, 3041, 2504, 6665, 3869, 3115];
  for (const metric of ['combo', 'dps', 'ehp', 'dpsEhp', 'comboEhp'] as const)
    for (const perGold of [false, true])
      it(`finds the same best build with and without pruning (${metric}${perGold ? ', per gold' : ''})`, () => {
        const req = { input: defaultInput(), pool, locked: [3047], slots: 4, metric, perGold, topK: 3 };
        const off = optimize({ ...req, pruning: false });
        const on = optimize(req);
        expect(on.results[0].value).toBeCloseTo(off.results[0].value, 6);
        expect(on.evaluated).toBeLessThanOrEqual(off.evaluated);
      });
});

// Pruning must be exact for every kit, not just Tahm Kench: champions whose kits read armor,
// MR, mana, move speed or AP/AD in shields, with stat-only items that differ in those stats.
describe('optimizer pruning across champions', () => {
  const statItems = [3102, 3157, 3065, 3742, 3110, 3075, 3027, 6665, 3116, 4401, 3165, 3020, 3006, 3047];
  for (const champion of ['Malphite', 'Galio', 'Lux', 'Hecarim'])
    for (const metric of ['combo', 'ehp'] as const)
      it(`${champion} ${metric}: same best build with and without pruning`, async () => {
        const { kits } = await import('../content/champions');
        const { autoRanks } = await import('../model/ranks');
        const kit = kits[champion];
        const input = { ...defaultInput(), champion, ranks: autoRanks(11, kit.defaultMaxOrder, kit) };
        input.scenario = { ...input.scenario, combo: [...kit.defaultCombo], priority: [...kit.defaultPriority] };
        const req = { input, pool: statItems, locked: [], slots: 2, metric, perGold: false, topK: 1 };
        const off = optimize({ ...req, pruning: false });
        const on = optimize(req);
        expect(on.results[0].value).toBeCloseTo(off.results[0].value, 6);
      });

  it("does not prune Rod of Ages under Rylai's for eHP (item stats counted once)", () => {
    const req = { input: defaultInput(), pool: [3116, 6657], locked: [], slots: 1, metric: 'ehp' as const, perGold: false, topK: 2 };
    expect(optimize(req).results[0].value).toBeCloseTo(optimize({ ...req, pruning: false }).results[0].value, 6);
  });

  it('Malphite combo: armor items are not pruned by items with less armor', async () => {
    const { kits } = await import('../content/champions');
    const { autoRanks } = await import('../model/ranks');
    const kit = kits.Malphite;
    const input = { ...defaultInput(), champion: 'Malphite', ranks: autoRanks(11, kit.defaultMaxOrder, kit) };
    input.scenario = { ...input.scenario, combo: [...kit.defaultCombo], priority: [...kit.defaultPriority] };
    const req = { input, pool: [6333, 6665, 3143, 3075, 3065, 3742, 3110, 3068], locked: [], slots: 1, metric: 'combo' as const, perGold: false, topK: 1 };
    expect(optimize(req).results[0].value).toBeCloseTo(optimize({ ...req, pruning: false }).results[0].value, 6);
  });

  it('keeps one of two items with identical stats', () => {
    // Banshee's Veil and Zhonya's Hourglass used to prune each other out for combo.
    const res = optimize({ input: defaultInput(), pool: [3102, 3157], locked: [], slots: 1, metric: 'combo', perGold: false, topK: 2 });
    expect(res.results.length).toBeGreaterThan(0);
  });
});

describe('optimizer', () => {
  it('respects unique groups and locks', () => {
    const input = defaultInput();
    const res = optimize({
      input,
      pool: [3068, 6664, 3084, 3083, 3075],
      locked: [3047],
      slots: 3,
      metric: 'combo',
      perGold: false,
      topK: 20,
    });
    expect(res.results.length).toBeGreaterThan(0);
    for (const r of res.results) {
      expect(r.items).toContain(3047);
      expect(r.items.includes(3068) && r.items.includes(6664)).toBe(false);
    }
    // results sorted descending
    for (let i = 1; i < res.results.length; i++) expect(res.results[i - 1].value).toBeGreaterThanOrEqual(res.results[i].value);
  });
});

describe('target dummy', () => {
  it('has 1000 health, 0 armor, 0 MR plus the bonus fields, and never dies', async () => {
    const { TARGET_DUMMY } = await import('../data');
    const { targetProfile } = await import('../model/evaluate');
    const input = defaultInput();
    input.enemy = { ...input.enemy, champion: TARGET_DUMMY, bonusHealth: 0, bonusArmor: 0, bonusMr: 0, startHealthPct: 100 };
    const p = targetProfile(input);
    expect([p.maxHealth, p.armor, p.mr]).toEqual([1000, 0, 0]);
    // A huge combo can't take it below 1 health, and damage is unmitigated.
    input.items = [3047, 3084, 3068, 6653, 4645, 3089];
    input.scenario.combo = ['AA', 'Q', 'AA', 'R', 'W', 'AA', 'Q', 'AA'];
    const r = evaluate(input, { combo: true }).combo!;
    expect(r.total).toBeGreaterThan(1000);
    const basic = r.breakdown.find((b) => b.source === 'Basic Attack')!;
    expect(basic.total).toBeGreaterThanOrEqual(basic.raw - 1e-6); // no mitigation (amps from items still apply)
  });
});

describe('shield strength (audit)', () => {
  it('every self-shield is multiplied by heal & shield power and shielding received (Spirit Visage)', () => {
    const s = baseSheet(tahm.stats, 11, 'ap');
    const settings = { physicalPct: 50, magicPct: 50, truePct: 0, enemyLethality: 0, enemyArmorPenPct: 0, enemyMagicPenFlat: 0, enemyMagicPenPct: 0, basicPct: 0, critPct: 0 };
    expect(computeEhp(s, [{ shield: 100 }], settings).shield).toBeCloseTo(100, 6);
    s.total.shieldReceived = 25;
    s.total.healShieldPower = 20;
    expect(computeEhp(s, [{ shield: 100, magicShield: 10 }], settings).shield).toBeCloseTo(100 * 1.25 * 1.2, 6);
    // Bonus health (Mega Gnar, Dominus, Wild Growth) isn't a shield: neither scales it.
    expect(computeEhp(s, [{ shield: 100, health: 300 }], settings).shield).toBeCloseTo(100 * 1.25 * 1.2 + 300, 6);
  });

  it('Spirit Visage adds 25% shielding received', () => {
    const input = defaultInput();
    input.items = [3065];
    expect(evaluate(input, {}).sheet.total.shieldReceived).toBe(25);
  });
});

describe('penetration stacking (audit)', () => {
  it('percentage magic penetration stacks multiplicatively (Void Staff 40% + another 40% = 64%)', () => {
    const input = defaultInput();
    input.items = [3135];
    expect(evaluate(input, {}).sheet.total.magicPenPct).toBeCloseTo(40, 6);
    input.items = [3135, 3135];
    expect(evaluate(input, {}).sheet.total.magicPenPct).toBeCloseTo(64, 6);
  });
});
