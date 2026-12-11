import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Yuumi, max ranks (Q has 6), no items/runes/shards: no AP. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Yuumi';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 6, W: 1, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Yuumi': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Yuumi kit', () => {
  it('Prowling Projectile rank 6: 355 enhanced while attached, 235 otherwise', () => {
    expect(row(run(input(['Q'])), 'Q · Prowling Projectile')!.raw).toBeCloseTo(355, 6);
    expect(row(run(input(['Q'], { qEnhanced: false })), 'Q · Prowling Projectile')!.raw).toBeCloseTo(235, 6);
    expect(row(run(input(['Q'], { attached: false })), 'Q · Prowling Projectile')!.raw).toBeCloseTo(235, 6);
  });

  it('Final Chapter rank 3: 175 first wave, 25% after (350 for 5 waves)', () => {
    const r = row(run(input(['R'])), 'R · Final Chapter')!;
    expect(r.count).toBe(5);
    expect(r.raw).toBeCloseTo(175 * 2, 6);
    expect(row(run(input(['R'], { rWaves: 1 })), 'R · Final Chapter')!.raw).toBeCloseTo(175, 6);
  });

  it('attached: no basic attacks and no Zoomies shield; detached: both', () => {
    expect(row(run(input(['AA'])), 'Basic Attack')).toBeUndefined();
    expect(row(run(input(['AA'], { attached: false })), 'Basic Attack')).toBeDefined();
    expect(run(input([])).ehp!.shield).toBeCloseTo(0, 6);
    expect(run(input([], { attached: false })).ehp!.shield).toBeCloseTo(165, 6);
  });

  it('Zoomies shields the ally while attached, Yuumi when detached', () => {
    const shields = (o: Record<string, unknown>) => run(input(['E'], o)).combo!.breakdown.filter((b) => b.type === 'shield');
    // Attached to her Best Friend: +4% heal and shield power at W rank 1.
    expect(shields({}).map((b) => [b.total, !!b.ally])).toEqual([[165 * 1.04, true]]);
    expect(shields({ bestFriend: false }).map((b) => [b.total, !!b.ally])).toEqual([[165, true]]);
    expect(shields({ attached: false }).map((b) => [b.total, !!b.ally])).toEqual([[165, false]]);
  });

  it('Best Friend: 4–8% heal and shield power by W rank, and on-hit healing on the ally', () => {
    const i = input([], { allyAttacks: 2 });
    i.ranks = { ...i.ranks, W: 5 };
    expect(run(i).sheet.total.healShieldPower).toBeCloseTo(8, 6);
    i.options = { 'kit:Yuumi': { allyAttacks: 2, attached: false } as never };
    expect(run(i).sheet.total.healShieldPower).toBeCloseTo(0, 6);
    // 2 attacks per second for 10 s: 20 heals of 7 (no AP), with her 8% power.
    const j = input([], { allyAttacks: 2 });
    j.ranks = { ...j.ranks, W: 5 };
    j.scenario.priority = ['AA'];
    const dps = evaluate(j, { dps: true }).dps!;
    const onHit = dps.breakdown.find((b) => b.type === 'heal' && b.source === 'W · Best Friend')!;
    expect(onHit.ally).toBe(true);
    expect(onHit.total / dps.duration).toBeCloseTo(2 * 7 * 1.08, 1);
  });

  it('Feline Friendship: attached, a Prowling Projectile hit heals Yuumi and her ally', () => {
    const heals = run(input(['Q'], { bestFriend: false })).combo!.breakdown.filter((b) => b.source === 'P · Feline Friendship');
    expect(heals.map((b) => [b.total, !!b.ally])).toEqual([
      [110, false],
      [110, true],
    ]);
  });

  it('Feline Friendship: a detached attack heals 110 at level 18, then 8 s cooldown', () => {
    const heals = run(input(['AA', 'AA'], { attached: false })).combo!.breakdown.filter((b) => b.type === 'heal');
    expect(heals.map((b) => [b.total, b.count])).toEqual([[110, 1]]);
  });
});
