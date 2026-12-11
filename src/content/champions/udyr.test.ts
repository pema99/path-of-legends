import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { autoRanks, rankIssues } from '../../model/ranks';
import type { CalcInput } from '../../model/types';
import { udyr } from './udyr';

/** Level 18 Udyr, rank 6 everywhere is too many points: Q/R 6, W 5, E 1. No items, runes or shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Udyr';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 6, W: 5, E: 1, R: 6 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Udyr': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Udyr kit', () => {
  it('ranks: all four abilities rank 6, one rank per two levels from level 1', () => {
    expect(rankIssues(18, { Q: 6, W: 5, E: 1, R: 6 }, udyr)).toEqual([]);
    expect(rankIssues(1, { Q: 0, W: 0, E: 0, R: 1 }, udyr)).toEqual([]);
    expect(rankIssues(3, { Q: 0, W: 0, E: 0, R: 3 }, udyr)).not.toEqual([]);
    const r = autoRanks(18, udyr.defaultMaxOrder, udyr);
    expect(r.Q + r.W + r.E + r.R).toBe(18);
    expect(r.R).toBe(6);
  });

  it('Wilding Claw rank 6: 8% max health on 2 attacks, 36 on-hit; Awakened: 12% and 6 × 3% lightning', () => {
    const ev = run(input(['Q', 'AA', 'AA', 'AA'], { awakenStance: 'Q' }));
    const hp = ev.target.maxHealth;
    expect(row(ev, 'Q · Claw attack')!.count).toBe(2);
    expect(row(ev, 'Q · Claw attack')!.raw).toBeCloseTo(2 * 0.08 * hp, 6);
    expect(row(ev, 'Q · Wilding Claw on-hit')!.raw).toBeCloseTo(3 * 36, 6);
    expect(row(ev, 'Q · Lightning')).toBeUndefined();
    const aw = run(input(['Q', 'Q', 'AA', 'AA'], { awakenStance: 'Q' }));
    expect(row(aw, 'Q · Claw attack')!.raw).toBeCloseTo(2 * 0.12 * hp, 6);
    expect(row(aw, 'Q · Lightning')!.count).toBe(12);
    expect(row(aw, 'Q · Lightning')!.raw).toBeCloseTo(12 * 0.03 * hp, 6);
  });

  it('Wingborne Storm rank 6: blizzard 8 × 50; Awakened storm replaces it and adds 14% max health', () => {
    const ev = run(input(['R']));
    expect(row(ev, 'R · Blizzard')!.raw).toBeCloseTo(400, 6);
    const aw = run(input(['R', 'R']));
    expect(row(aw, 'R · Blizzard')).toBeUndefined();
    expect(row(aw, 'R · Awakened storm')!.raw).toBeCloseTo(400, 6);
    expect(row(aw, 'R · Awakened storm (% health)')!.raw).toBeCloseTo(0.14 * aw.target.maxHealth, 6);
  });

  it('Awakened Spirit is shared and casts incur a 1.5 s global cooldown', () => {
    const ev = run(input(['R', 'R', 'Q', 'Q', 'AA'], { awakenStance: 'any' }));
    expect(row(ev, 'Q · Lightning')).toBeUndefined();
    expect(ev.combo!.timeline.find((x) => x.action === 'Q')!.t).toBeGreaterThanOrEqual(1.5 - 1e-9);
    // Only the chosen Stance is Awakened.
    expect(row(run(input(['R', 'R'], { awakenStance: 'Q' })), 'R · Awakened storm')).toBeUndefined();
  });
});

describe('Udyr: default rotation', () => {
  it('casts Mantle Stance in the gaps: its shield counts, and damage doesn’t drop', () => {
    const i = input([]);
    i.scenario.priority = [...udyr.defaultPriority];
    expect(i.scenario.priority).toContain('W');
    const d = evaluate(i, { dps: true }).dps!;
    expect(d.breakdown.some((b) => b.type === 'shield' && b.source === 'W · Iron Mantle')).toBe(true);
    i.scenario.priority = udyr.defaultPriority.filter((a) => a !== 'W');
    expect(d.dps).toBeGreaterThanOrEqual(evaluate(i, { dps: true }).dps!.dps);
  });
});
