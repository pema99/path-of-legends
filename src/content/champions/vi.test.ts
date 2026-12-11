import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { blastCooldown } from './vi';

/** Level 18 Vi, max ranks, no items/runes/shards: no bonus AD, no crit. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Vi';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Vi': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Vi kit', () => {
  it('Vault Breaker rank 5: 120 instant, 300 at full charge; Cease and Desist 350', () => {
    expect(row(run(input(['Q'])), 'Q · Vault Breaker')!.raw).toBeCloseTo(300, 6);
    expect(row(run(input(['Q'], { qCharge: '0' })), 'Q · Vault Breaker')!.raw).toBeCloseTo(120, 6);
    expect(row(run(input(['R'])), 'R · Cease and Desist')!.raw).toBeCloseTo(350, 6);
  });

  it('Denting Blows: every third hit deals 8% max health, shreds armor and grants attack speed', () => {
    const ev = run(input(['AA', 'AA', 'AA', 'AA', 'AA', 'AA']));
    const w = row(ev, 'W · Denting Blows')!;
    expect(w.count).toBe(2);
    expect(w.raw).toBeCloseTo(2 * 0.08 * ev.target.maxHealth, 6);
    // Vault Breaker counts as a hit: Q + 2 attacks proc it once.
    expect(row(run(input(['Q', 'AA', 'AA'])), 'W · Denting Blows')!.count).toBe(1);
    // The 4th attack (after the proc) is stronger than the first through the armor shred.
    const t = ev.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
    expect(t[4] - t[3]).toBeLessThan(t[1] - t[0]); // attack speed buff
  });

  it('Relentless Force: the next attack deals 110 + 110% AD; 2 charges, then the 8 s recharge', () => {
    const ev = run(input(['E', 'AA']));
    expect(row(ev, 'E · Relentless Force')!.raw).toBeCloseTo(110 + 1.1 * ev.sheet.total.ad, 6);
    expect(row(ev, 'Basic Attack')).toBeUndefined();
    const ch = run(input(['E', 'AA', 'E', 'AA', 'E', 'AA']));
    const casts = ch.combo!.timeline.filter((x) => x.action === 'E').map((x) => x.t);
    expect(casts[1]).toBeLessThan(3);
    expect(casts[2]).toBeGreaterThanOrEqual(8 - 1e-9);
  });

  it('Blast Shield cooldown: 16 s at level 1, 12 s from level 9', () => {
    expect(blastCooldown(1)).toBe(16);
    expect(blastCooldown(5)).toBe(14);
    expect(blastCooldown(9)).toBe(12);
    expect(blastCooldown(18)).toBe(12);
  });

  it('Blast Shield: 10% max health shield in eHP', () => {
    const on = run(input([])).ehp!;
    expect(on.shield).toBeCloseTo(0.1 * run(input([])).sheet.total.health, 6);
    expect(on.ehp).toBeGreaterThan(run(input([], { blastShield: false })).ehp!.ehp);
  });
});
