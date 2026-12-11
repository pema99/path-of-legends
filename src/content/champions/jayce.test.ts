import { describe, expect, it } from 'vitest';
import type { ActionId } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { autoRanks } from '../../model/ranks';
import { jayce } from './jayce';

/** Level 18 Jayce (Q/W/E rank 6), Pickaxe (25 bonus AD), no runes, no haste or AD shards. */
function setup(combo: ActionId[], options: Record<string, unknown> = {}) {
  const i = defaultInput();
  i.champion = 'Jayce';
  i.level = 18;
  i.ranks = autoRanks(18, jayce.defaultMaxOrder, jayce);
  i.items = [1037];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: ['moveSpeed', 'healthScaling', 'health'] };
  i.options = { 'kit:Jayce': options as never };
  i.scenario.combo = combo;
  return evaluate(i, { combo: true, ehp: true });
}
const rows = (ev: ReturnType<typeof setup>, source: string) => ev.combo!.breakdown.filter((b) => b.source === source);
const row = (ev: ReturnType<typeof setup>, source: string) => rows(ev, source)[0];

describe('Jayce', () => {
  it('ranks: 6-rank basics, R free from level 1', () => {
    expect(autoRanks(1, jayce.defaultMaxOrder, jayce)).toEqual({ Q: 1, W: 0, E: 0, R: 1 });
    expect(autoRanks(18, jayce.defaultMaxOrder, jayce)).toEqual({ Q: 6, W: 6, E: 6, R: 1 });
  });

  it('Shock Blast at rank 6, plain and through Acceleration Gate', () => {
    expect(row(setup(['Q']), 'Q · Shock Blast').raw).toBeCloseTo(285 + 1.3 * 25, 6);
    const gated = setup(['E', 'Q']);
    expect(row(gated, 'Q · Shock Blast (gate)').raw).toBeCloseTo((285 + 1.3 * 25) * 1.4, 6);
    expect(row(setup(['E', 'Q'], { gateQ: false }), 'Q · Shock Blast').raw).toBeCloseTo(317.5, 6);
  });

  it('Hammer spells at rank 6, empowered attack after Transform at level 18', () => {
    const ev = setup(['Q', 'W', 'E'], { startForm: 'hammer' });
    expect(row(ev, 'Q · To the Skies!').raw).toBeCloseTo(310 + 1.35 * 25, 6);
    expect(row(ev, 'E · Thundering Blow').raw).toBeCloseTo(0.22 * ev.target.maxHealth + 25, 6);
    // Cannon start: R into Hammer, next attack +130 (+30% bonus AD) magic.
    expect(row(setup(['R', 'AA']), 'R · Mercury Hammer empowered attack').raw).toBeCloseTo(130 + 0.3 * 25, 6);
    // Hammer Stance resists in eHP: 26 + 7.5% bonus AD.
    const noHammer = setup([], { hammerEhp: false }).ehp!;
    const hammer = setup([]).ehp!;
    expect(hammer.armor - noHammer.armor).toBeCloseTo(26 + 0.075 * 25, 6);
  });

  it('Transform to Cannon: next attack shreds 35% armor at level 18', () => {
    const ev = setup(['R', 'AA', 'Q'], { startForm: 'hammer' });
    const q = row(ev, 'Q · Shock Blast');
    expect(q.total / q.raw).toBeCloseTo(100 / (100 + ev.target.armor * 0.65), 6);
    const plain = row(setup(['Q']), 'Q · Shock Blast');
    expect(plain.total / plain.raw).toBeCloseTo(100 / (100 + ev.target.armor), 6);
  });

  it('each form keeps its own cooldowns across Transform', () => {
    // Shock Blast (8 s) at 0, R to Hammer, leap, R back after 6 s: Shock Blast waits until 8 s.
    const ev = setup(['Q', 'R', 'Q', 'R', 'Q']);
    expect(row(ev, 'Q · Shock Blast').count).toBe(2);
    expect(row(ev, 'Q · To the Skies!').count).toBe(1);
    const qs = ev.combo!.timeline.filter((x) => x.action === 'Q').map((x) => x.t);
    expect(qs[2]).toBeCloseTo(8, 6);
  });

  it('Hyper Charge: 3 fast attacks of 110% AD, Transform waits for them', () => {
    const ev = setup(['W', 'AA', 'AA', 'AA', 'AA']);
    const hc = row(ev, 'W · Hyper Charge attack');
    expect(hc.count).toBe(3);
    expect(hc.raw / 3).toBeCloseTo(1.1 * ev.sheet.total.ad, 6);
    expect(row(ev, 'Basic Attack').count).toBe(1);
    const aa = ev.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
    expect(aa[1] - aa[0]).toBeCloseTo(1 / 3.003, 6); // 3.003 attacks per second cap
    const early = setup(['W', 'R']);
    expect(early.combo!.notes.some((n) => n.startsWith('R skipped'))).toBe(true);
  });
});

describe('Jayce forms', () => {
  it('cast times follow the form; R is not an ability cast', () => {
    // Cannon E has no cast time, Hammer E 0.25 s; Hammer Q leaps 0.5 s, Cannon Q 0.2143 s.
    const cannon = setup(['E', 'Q', 'W']).combo!.timeline.map((x) => x.t);
    expect(cannon).toEqual([0, 0, expect.closeTo(0.2143, 6)]);
    const hammer = setup(['E', 'Q', 'W'], { startForm: 'hammer' }).combo!.timeline.map((x) => x.t);
    expect(hammer).toEqual([0, expect.closeTo(0.25, 6), expect.closeTo(0.75, 6)]);
    expect(jayce.abilities.R.isCast).toBe(false);
  });
});
