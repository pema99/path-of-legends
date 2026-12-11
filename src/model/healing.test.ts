import { describe, expect, it } from 'vitest';
import { restoreTotals } from '../engine/sim';
import { defaultInput } from './defaults';
import { evaluate } from './evaluate';
import { ALL_METRICS_WANT, metricValue } from './metrics';
import type { CalcInput } from './types';

/** Level 18 Tahm Kench, max ranks, no runes; `items`, `options` and `settings` as given. */
function input(items: number[], opts: { options?: CalcInput['options']; settings?: CalcInput['settings']; combo?: string[]; keystone?: number } = {}): CalcInput {
  const i = defaultInput();
  i.level = 18;
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = items;
  i.runes = { ...i.runes, keystone: opts.keystone ?? 0, primary: [], secondary: [] };
  i.options = opts.options ?? {};
  i.settings = { selfHealthPct: 50, ...opts.settings };
  if (opts.combo) i.scenario.combo = opts.combo as never;
  return i;
}
const totals = (i: CalcInput) => restoreTotals(evaluate(i, ALL_METRICS_WANT).combo!.breakdown);
const row = (i: CalcInput, source: string, ally = false) =>
  evaluate(i, ALL_METRICS_WANT).combo!.breakdown.find((r) => r.source === source && r.type === 'heal' && !!r.ally === ally);

describe('healing and shielding', () => {
  it('Tongue Lash heals 50 + 7% missing health at rank 5', () => {
    const i = input([], { combo: ['Q'] });
    const ev = evaluate(i, ALL_METRICS_WANT);
    const heal = ev.combo!.breakdown.find((r) => r.source === 'Q · Tongue Lash' && r.type === 'heal')!;
    expect(heal.total).toBeCloseTo(50 + 0.07 * 0.5 * ev.sheet.total.health, 6);
    // Damage totals ignore heal rows.
    expect(ev.combo!.total).toBeCloseTo(
      ev.combo!.breakdown.filter((r) => r.type !== 'heal' && r.type !== 'shield').reduce((s, r) => s + r.total, 0),
      6,
    );
  });

  it('life steal heals a share of basic attack damage; omnivamp of all damage', () => {
    const ls = input([3072], { combo: ['AA', 'AA'] }); // Bloodthirster: 15% life steal
    const ev = evaluate(ls, ALL_METRICS_WANT);
    const attacks = ev.combo!.breakdown.filter((r) => r.source === 'Basic Attack' || r.source === 'Passive · on-hit').reduce((s, r) => s + r.total, 0);
    expect(row(ls, 'Life steal')!.total).toBeCloseTo((ev.sheet.total.lifeSteal / 100) * attacks, 6);
  });

  it('Grasp heals 1.3% max health (melee) on proc, scaled by heal and shield received', () => {
    const grasp = input([], { combo: ['AA'], keystone: 8437 });
    const ev = evaluate(grasp, ALL_METRICS_WANT);
    expect(row(grasp, 'Grasp of the Undying')!.total).toBeCloseTo(0.013 * ev.sheet.total.health, 6);
    const sv = input([3065], { combo: ['AA'], keystone: 8437 }); // Spirit Visage: +25% received
    const ev2 = evaluate(sv, ALL_METRICS_WANT);
    expect(row(sv, 'Grasp of the Undying')!.total).toBeCloseTo(0.013 * ev2.sheet.total.health * 1.25, 6);
  });

  it('Devour on an ally shields them for 950 + AP and deals no damage', () => {
    const i = input([], { combo: ['R'], options: { 'kit:TahmKench': { devourTarget: 'ally' } } });
    const ev = evaluate(i, ALL_METRICS_WANT);
    const t = totals(i);
    expect(t.allyShield).toBeCloseTo(950 + ev.sheet.total.ap, 6);
    expect(ev.combo!.total).toBe(0);
  });

  it('eHP + sustain adds your own healing per second × fight length to the pool', () => {
    const i = input([3072], { settings: { fightLength: 10 } });
    const ev = evaluate(i, ALL_METRICS_WANT);
    const t = restoreTotals(ev.dps!.breakdown);
    const hps = t.sustain / ev.dps!.duration;
    expect(hps).toBeGreaterThan(0);
    const pool = ev.ehp!.health * ev.ehp!.poolMultiplier + ev.ehp!.shield;
    expect(metricValue(ev, 'sehp', false)).toBeCloseTo((ev.ehp!.ehp * (pool + hps * 10)) / pool, 6);
    expect(metricValue(ev, 'hps', false)).toBeCloseTo((t.selfHeal + t.selfShield + t.allyHeal + t.allyShield) / ev.dps!.duration, 6);
    // Analytical mode measures the same heal rate (within its approximations).
    const expr = evaluate(i, { ...ALL_METRICS_WANT, mode: 'expr' });
    expect(metricValue(expr, 'hps', false)).toBeGreaterThan(0);
    expect(metricValue(expr, 'hps', false) / metricValue(ev, 'hps', false)).toBeGreaterThan(0.7);
    expect(metricValue(expr, 'hps', false) / metricValue(ev, 'hps', false)).toBeLessThan(1.3);
  });
});
