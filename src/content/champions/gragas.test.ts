import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Gragas, max ranks, no items/runes/shards: 0 AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Gragas';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Gragas': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Gragas kit', () => {
  it('Barrel Roll rank 5: 240 magic, 360 after 2 s of fermenting', () => {
    expect(row(run(input(['Q'])), 'Q · Barrel Roll')!.raw).toBeCloseTo(240, 6);
    expect(row(run(input(['Q'], { qFerment: '2' })), 'Q · Barrel Roll')!.raw).toBeCloseTo(360, 6);
  });

  it('Drunken Rage rank 5: next attack +140 + 7% target max health magic; 26% damage reduction', () => {
    const ev = run(input(['W', 'AA']));
    expect(row(ev, 'W · Drunken Rage')!.raw).toBeCloseTo(140 + 0.07 * ev.target.maxHealth, 6);
    expect(row(ev, 'Basic Attack')!.count).toBe(1);
    const off = run(input([], { wReduction: false })).ehp!;
    expect(ev.ehp!.ehp).toBeCloseTo(off.ehp / (1 - 0.26), 3);
  });

  it('Body Slam rank 5: 260 magic, 40% cooldown refund on hit', () => {
    const ev = run(input(['E', 'E']));
    const e = row(ev, 'E · Body Slam')!;
    expect(e.raw).toBeCloseTo(520, 6);
    const casts = ev.combo!.timeline.filter((x) => x.action === 'E');
    expect(casts[1].t - casts[0].t).toBeCloseTo(12 * 0.6, 6);
  });

  it('Explosive Cask rank 3: 400 magic', () => {
    expect(row(run(input(['R'])), 'R · Explosive Cask')!.raw).toBeCloseTo(400, 6);
  });
});
