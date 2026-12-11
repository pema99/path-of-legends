import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { headshotRatio } from './caitlyn';

function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Caitlyn';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Caitlyn': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Caitlyn kit', () => {
  it('Piltover Peacemaker rank 5: 230 + 205% AD; Ace in the Hole rank 3: 650 (no crit)', () => {
    const ev = run(input(['Q']));
    expect(row(ev, 'Q · Piltover Peacemaker')!.raw).toBeCloseTo(230 + 2.05 * ev.sheet.total.ad, 6);
    expect(row(run(input(['R'])), 'R · Ace in the Hole')!.raw).toBeCloseTo(650, 6);
  });

  it('Headshot every 6th attack for +80% AD at level 18 (no crit)', () => {
    const ev = run(input(['AA', 'AA', 'AA', 'AA', 'AA', 'AA']));
    expect(headshotRatio(ev.sheet)).toBeCloseTo(0.8, 6);
    expect(row(ev, 'Basic Attack')!.count).toBe(5);
    expect(row(ev, 'Headshot')!.raw).toBeCloseTo(1.8 * ev.sheet.total.ad, 6);
    expect(row(run(input(['AA', 'AA', 'AA'], { startStacks: 5 })), 'Headshot')!.count).toBe(1);
  });

  it('Net and trap grant extra Headshots; the trap one adds 215 + 30% bonus AD', () => {
    const net = run(input(['E', 'AA']));
    expect(row(net, 'Headshot')!.count).toBe(1);
    expect(row(net, 'E · 90 Caliber Net')!.raw).toBeCloseTo(280, 6);
    const trap = run(input(['W', 'AA', 'AA']));
    const ad = trap.sheet.total.ad;
    expect(row(trap, 'Headshot (trap)')!.raw).toBeCloseTo(1.8 * ad + 215, 6);
    expect(row(run(input(['W', 'AA', 'AA'], { trapHits: false })), 'Headshot (trap)')).toBeUndefined();
  });
});
