import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Evelynn, max ranks, no items/runes: AP is 0. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Evelynn';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Evelynn': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Evelynn kit', () => {
  it('Hate Spike rank 5: dart + 3 spikes of 45, the spikes consume 3 marks of 55 (wiki total 345)', () => {
    const ev = run(input(['Q', 'Q', 'Q', 'Q']));
    expect(row(ev, 'Q · Hate Spike')!.raw).toBeCloseTo(4 * 45, 6);
    const mark = row(ev, 'Q · Hate Spike mark')!;
    expect(mark.count).toBe(3);
    expect(mark.raw).toBeCloseTo(165, 6);
    // Spikes that miss leave the marks for attacks.
    const ev2 = run(input(['Q', 'Q', 'Q', 'Q', 'AA'], { spikes: 1 }));
    expect(row(ev2, 'Q · Hate Spike')!.count).toBe(2);
    expect(row(ev2, 'Q · Hate Spike mark')!.count).toBe(2);
  });

  it('Hate Spike: up to 3 recasts, one spike each, 0.5 s apart (barrage cooldown)', () => {
    const ev = run(input(['Q', 'Q', 'Q', 'Q', 'Q']));
    const qs = ev.combo!.timeline.filter((x) => x.action === 'Q').map((x) => x.t);
    expect(qs[2] - qs[1]).toBeCloseTo(0.5, 6);
    expect(qs[3] - qs[2]).toBeCloseTo(0.5, 6);
    // A 4th press is a new dart once Q is off cooldown (4 s after the first).
    expect(qs[4]).toBeCloseTo(qs[0] + 4, 6);
  });

  it('Whiplash rank 5: 180 + 3% max health; empowered from Demon Shade 240 + 4%', () => {
    const plain = run(input(['E'], { demonShade: false }));
    expect(row(plain, 'E · Whiplash')!.raw).toBeCloseTo(180 + 0.03 * plain.target.maxHealth, 6);
    const emp = run(input(['E', 'E']));
    expect(row(emp, 'E · Whiplash (empowered)')!.raw).toBeCloseTo(240 + 0.04 * emp.target.maxHealth, 6);
    expect(row(emp, 'E · Whiplash')!.count).toBe(1); // only the first is empowered
  });

  it('Allure shreds 45% magic resist for the consuming hit when empowered', () => {
    const base = row(run(input(['E'], { demonShade: false })), 'E · Whiplash')!;
    const shred = row(run(input(['W', 'E'], { demonShade: false })), 'E · Whiplash')!;
    const quick = row(run(input(['W', 'E'], { demonShade: false, allureEmpowered: false })), 'E · Whiplash')!;
    expect(shred.total).toBeGreaterThan(base.total);
    expect(quick.total).toBeCloseTo(base.total, 6); // consumed before 2.5 s: no shred
  });

  it('Last Caress rank 3: 375 magic, ×2.4 below 30% health', () => {
    expect(row(run(input(['R'])), 'R · Last Caress')!.raw).toBeCloseTo(375, 6);
    const low = input(['R']);
    low.enemy = { ...low.enemy, startHealthPct: 20 };
    expect(row(run(low), 'R · Last Caress')!.raw).toBeCloseTo(900, 6);
  });
});
