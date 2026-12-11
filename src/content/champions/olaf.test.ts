import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { rageMaxAS, wShield } from './olaf';

/** Level 18 Olaf, max ranks, no items/runes/shards: no bonus AD. */
function input(combo: string[], opts: Record<string, unknown> = {}, selfHealthPct = 100): CalcInput {
  const i = defaultInput();
  i.champion = 'Olaf';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Olaf': opts as never };
  i.settings = { ...i.settings, selfHealthPct };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Olaf kit', () => {
  it('Undertow 270 physical (no bonus AD), Reckless Swing 250 + 50% AD true', () => {
    expect(row(run(input(['Q'])), 'Q · Undertow')!.raw).toBeCloseTo(270, 6);
    const ev = run(input(['E']));
    expect(row(ev, 'E · Reckless Swing')!.total).toBeCloseTo(250 + 0.5 * ev.sheet.total.ad, 6);
  });

  it('Berserker Rage: 50% → 100% attack speed by level, full at 30% health', () => {
    expect(rageMaxAS(1)).toBeCloseTo(50, 9);
    expect(rageMaxAS(18)).toBeCloseTo(100, 9);
    const full = run(input([])).sheet.total.attackSpeed;
    expect(run(input([], {}, 30)).sheet.total.attackSpeed - full).toBeCloseTo(100, 6);
    expect(run(input([], {}, 65)).sheet.total.attackSpeed - full).toBeCloseTo(50, 6);
  });

  it('Undertow shreds 20% armor; Ragnarok adds 30 + 25% AD bonus AD (game data: FlatAD + 0.25 × AD); attacks lower E cooldown', () => {
    const after = row(run(input(['Q', 'AA', 'AA'])), 'Basic Attack')!.total;
    const plain = row(run(input(['AA', 'AA'])), 'Basic Attack')!.total;
    expect(after).toBeGreaterThan(plain);
    const base = run(input(['AA']));
    const r = run(input(['R', 'AA']));
    expect(row(r, 'Basic Attack')!.raw).toBeCloseTo(base.sheet.total.ad * 1.25 + 30, 6);
    // E (7 s) then two attacks: the second E comes earlier than 7 s.
    const e = run(input(['E', 'AA', 'AA', 'AA', 'E']));
    const ts = e.combo!.timeline.filter((x) => x.action === 'E').map((x) => x.t);
    expect(ts[1] - ts[0]).toBeLessThan(7 - 2.5);
  });

  it('Tough It Out shield: 130 + 17.5% missing health (capped at 70% missing); Ragnarok resists', () => {
    expect(wShield(5, 2000, 100)).toBeCloseTo(130, 9);
    expect(wShield(5, 2000, 50)).toBeCloseTo(130 + 0.175 * 1000, 9);
    expect(wShield(5, 2000, 10)).toBeCloseTo(130 + 0.175 * 1400, 9);
    const ev = run(input([]));
    expect(ev.ehp!.shield).toBeCloseTo(130, 6);
    expect(ev.sheet.total.armor - ev.sheet.base.armor).toBeCloseTo(20, 6);
  });
});
