import { describe, expect, it } from 'vitest';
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
    };
    const without = computeEhp(s, [], settings).ehp;
    const withShield = computeEhp(s, [{ magicShield: 300 }], settings);
    expect(withShield.ehp).toBeCloseTo(without);
    expect(withShield.ehpMagic).toBeGreaterThan(computeEhp(s, [], settings).ehpMagic + 299);
    expect(without).toBeCloseTo(640 * (1 + s.total.armor / 100));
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
