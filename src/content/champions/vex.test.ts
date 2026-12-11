import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { doomCooldown, doomFear } from './vex';

/** Level 18 Vex, max ranks, no items/runes/shards: 0 AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Vex';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Vex': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');
const GLOOM = "P · Doom 'n Gloom";

describe('Vex kit', () => {
  it('rank 5 Q 250, W 240, E 130 and R 175 + recast 350 magic damage at 0 AP', () => {
    const ev = run(input(['Q', 'W', 'E', 'R', 'R']));
    expect(ev.sheet.total.ap).toBe(0);
    expect(row(ev, 'Q · Mistral Bolt')!.raw).toBeCloseTo(250, 6);
    expect(row(ev, 'W · Personal Space')!.raw).toBeCloseTo(240, 6);
    expect(row(ev, 'E · Looming Darkness')!.raw).toBeCloseTo(130, 6);
    expect(row(ev, 'R · Shadow Surge')!.raw).toBeCloseTo(175, 6);
    expect(row(ev, 'R · Shadow Surge (recast)')!.raw).toBeCloseTo(350, 6);
  });

  it('Looming Darkness applies Gloom, which Mistral Bolt detonates (150 at level 18)', () => {
    expect(row(run(input(['Q'])), GLOOM)).toBeUndefined();
    const ev = run(input(['E', 'Q']));
    expect(row(ev, GLOOM)!.raw).toBeCloseTo(150, 6);
    expect(row(ev, GLOOM)!.count).toBe(1);
    // E alone can't detonate it.
    expect(row(run(input(['E'])), GLOOM)).toBeUndefined();
    // A target that dashed in is already marked; a basic attack detonates it too.
    expect(row(run(input(['Q'], { gloomStart: true })), GLOOM)!.count).toBe(1);
    expect(row(run(input(['AA'], { gloomStart: true })), GLOOM)!.count).toBe(1);
  });

  it('Doom cooldown and fear by level', () => {
    expect([1, 6, 11, 16].map(doomCooldown)).toEqual([25, 22, 19, 16]);
    expect([1, 6, 9, 13].map(doomFear)).toEqual([0.75, 1, 1.25, 1.5]);
  });

  it('Personal Space shield (150 at rank 5, 0 AP) counts in eHP', () => {
    const on = run(input([])).ehp!;
    const off = run(input([], { wShield: false })).ehp!;
    expect(on.shield).toBeCloseTo(150, 6);
    expect(on.ehp).toBeGreaterThan(off.ehp);
  });

  it('W · Personal Space shields as much as its eHP shield, marked inEhp', () => {
    const ev = run(input(['W']));
    const sh = ev.combo!.breakdown.find((b) => b.type === 'shield' && b.source === 'W · Personal Space')!;
    expect(sh.total).toBeCloseTo(ev.ehp!.shield, 6);
    expect(sh.inEhp).toBe(true);
  });
});
