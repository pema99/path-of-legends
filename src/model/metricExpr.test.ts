import { describe, expect, it } from 'vitest';
import { compile, isMonotone, parse } from './metricExpr';
import { defaultInput } from './defaults';
import { evaluate } from './evaluate';
import { ALL_METRICS_WANT, metricDef, metricVar, metricValue, moveSpeedOf } from './metrics';

const VARS = ['a', 'b', 'c'];
const run = (src: string, v: Record<string, number>) => compile<Record<string, number>>(parse(src, VARS), (n) => (x) => x[n])(v);
const mono = (src: string) => isMonotone(parse(src, VARS));

describe('metric expressions', () => {
  it('evaluates arithmetic, powers and functions', () => {
    const v = { a: 4, b: 2, c: 9 };
    expect(run('a * pow(b, 2)', v)).toBe(16);
    expect(run('a + b * c', v)).toBe(22);
    expect(run('(a + b) * c', v)).toBe(54);
    expect(run('a ^ 0.5 + sqrt(c)', v)).toBe(5);
    expect(run('-a + max(b, c) - min(a, b, c)', v)).toBe(3);
    expect(run('a × b', v)).toBe(8);
    expect(run('2 ^ 3 ^ 2', v)).toBe(512); // right-associative
    expect(run('1.5e2 / a', v)).toBe(37.5);
  });

  it('rejects bad input with a message', () => {
    expect(() => parse('a * ', VARS)).toThrow('Incomplete');
    expect(() => parse('a * d', VARS)).toThrow('Unknown variable d');
    expect(() => parse('foo(a)', VARS)).toThrow('Unknown function foo');
    expect(() => parse('pow(a)', VARS)).toThrow('pow takes 2');
    expect(() => parse('(a + b', VARS)).toThrow('Missing ")"');
    expect(() => parse('a $ b', VARS)).toThrow('Unexpected');
  });

  it('knows when pruning stays exact (never decreases as a variable grows)', () => {
    for (const ok of ['a', 'a * b', 'pow(a, 0.6) * pow(b, 0.4)', 'a + 2 * b', 'sqrt(a) + log(b)', 'min(a, b) + max(b, c)', 'a / 2', 'a ^ 2', '3 - 1 + a'])
      expect(mono(ok), ok).toBe(true);
    for (const bad of ['a - b', 'a / b', '-a', 'pow(a, -1)', 'a ^ b', 'abs(a - b)', '-2 * a', 'sqrt(a) * log(b)'])
      expect(mono(bad), bad).toBe(false);
  });
});

describe('metric definitions', () => {
  const ev = evaluate(defaultInput(), ALL_METRICS_WANT);

  it('presets compile to the variable getters themselves (no overhead)', () => {
    expect(metricDef('combo').get).toBe(metricVar('combo')!.get);
    expect(metricDef('ehp').get).toBe(metricVar('ehp')!.get);
    expect(metricDef('dps * ehp').get(ev)).toBeCloseTo(ev.dps!.dps * ev.ehp!.ehp, 6);
    // Old ids still work.
    expect(metricDef('comboEhp').id).toBe('combo * ehp');
  });

  it('custom expressions read results and stats', () => {
    expect(metricValue(ev, 'combo * pow(ehp, 2)', false)).toBeCloseTo(ev.combo!.total * ev.ehp!.ehp ** 2, 3);
    expect(metricValue(ev, 'armor + mr', false)).toBeCloseTo(ev.sheet.total.armor + ev.sheet.total.mr, 6);
    expect(metricDef('armor + mr').kind).toBe('stats');
    expect(metricDef('armor + mr').want).toEqual({});
    expect(metricDef('combo - ehp').monotone).toBe(false);
    expect(metricDef('combo +').error).toBeTruthy();
    expect(metricDef('sehp').want).toEqual({ ehp: true, dps: true });
  });

  it('movement speed soft caps', () => {
    expect(moveSpeedOf(335, 0)).toBe(335);
    expect(moveSpeedOf(450, 0)).toBeCloseTo(450 * 0.8 + 83, 9);
    expect(moveSpeedOf(600, 0)).toBeCloseTo(530, 9);
    expect(moveSpeedOf(200, 0)).toBe(210);
  });
});
