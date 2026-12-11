import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Miss Fortune, max ranks, no items/runes/shards: 0 AP, no crit. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'MissFortune';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:MissFortune': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Miss Fortune kit', () => {
  it('Double Up rank 5: 120 + 100% AD; the bounce after a kill crits for 150% (200% base crit)', () => {
    const ev = run(input(['Q']));
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'Q · Double Up')!.raw).toBeCloseTo(120 + ad, 6);
    const kill = run(input(['Q'], { qMode: 'bounceKill' }));
    expect(row(kill, 'Q · Double Up (bounce)')!.raw).toBeCloseTo((120 + ad) * 1.5, 6);
    // No crit chance: an ordinary bounce doesn't crit.
    expect(row(run(input(['Q'], { qMode: 'bounce' })), 'Q · Double Up (bounce)')!.raw).toBeCloseTo(120 + ad, 6);
  });

  it('Love Tap at level 18: 100% AD on the first hit; the bounce re-applies it', () => {
    const ev = run(input(['AA', 'AA', 'Q']));
    const lt = row(ev, 'P · Love Tap')!;
    expect(lt.count).toBe(1);
    expect(lt.raw).toBeCloseTo(ev.sheet.total.ad, 6);
    expect(row(run(input(['AA', 'AA'], { loveTap: 'always' })), 'P · Love Tap')!.count).toBe(2);
    expect(row(run(input(['AA', 'Q', 'AA'], { qMode: 'bounce' })), 'P · Love Tap')!.count).toBe(2);
  });

  it('Make It Rain rank 5: 210 magic over 8 waves', () => {
    const e = row(run(input(['E', 'AA', 'AA', 'AA'])), 'E · Make It Rain')!;
    expect(e.count).toBe(8);
    expect(e.raw).toBeCloseTo(210, 6);
  });

  it('Bullet Time rank 3: 18 waves of 40 + 60% AD over 3 s; 12 waves in the default 2 s', () => {
    const full = run(input(['R'], { rSeconds: 3 }));
    const ad = full.sheet.total.ad;
    expect(row(full, 'R · Bullet Time')!.count).toBe(18);
    expect(row(full, 'R · Bullet Time')!.raw).toBeCloseTo(18 * (40 + 0.6 * ad), 6);
    expect(row(run(input(['R'])), 'R · Bullet Time')!.count).toBe(12);
  });
});
