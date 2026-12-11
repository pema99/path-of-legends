import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { wolfAttackSpeed } from './kindred';

/** Level 18 Kindred, max ranks, no items/runes/shards: no bonus AD, no crit. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Kindred';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Kindred': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Kindred kit', () => {
  it('Dance of Arrows rank 5: 140 physical', () => {
    expect(row(run(input(['Q'])), 'Q · Dance of Arrows')!.raw).toBeCloseTo(140, 6);
  });

  it("Wolf's Frenzy rank 5: bites of 45 + (1.5% + 1% per Mark) current health for 8.5 s", () => {
    const ev = run(input(['W'], { marks: 4 }));
    const w = row(ev, "W · Wolf's Frenzy")!;
    const aps = wolfAttackSpeed(ev.sheet);
    expect(aps).toBeCloseTo(0.558 * (1 + (0.25 * ev.sheet.total.attackSpeed) / 100), 9);
    expect(w.count).toBe(1 + Math.floor((8.5 - 0.5) * aps + 1e-9));
    const maxHp = ev.target.maxHealth;
    expect(w.raw).toBeLessThanOrEqual(w.count * (45 + 0.055 * maxHp) + 1e-6);
    expect(w.raw).toBeGreaterThanOrEqual(w.count * (45 + 0.055 * (maxHp - ev.combo!.total)) - 1e-6);
  });

  it('Mounting Dread pounces on the 2nd attack (the cast is the 1st stack): 200 + (5% + 0.5% per Mark) missing health', () => {
    expect(row(run(input(['E', 'AA'])), 'E · Mounting Dread')).toBeUndefined();
    const ev = run(input(['E', 'AA', 'AA'], { marks: 0 }));
    const e = row(ev, 'E · Mounting Dread')!;
    expect(e.count).toBe(1);
    const dealtBefore = ev.combo!.breakdown.filter((b) => b.source === 'Basic Attack').reduce((a, b) => a + b.total, 0);
    expect(e.raw).toBeCloseTo(200 + 0.05 * dealtBefore, 6);
  });

  it("Dance of Arrows' cooldown drops to 2 s inside Wolf's Frenzy", () => {
    const qs = run(input(['W', 'Q', 'Q'])).combo!.timeline.filter((x) => x.action === 'Q');
    expect(qs[1].t - qs[0].t).toBeLessThan(2.5);
    const out = run(input(['W', 'Q', 'Q'], { stayInZone: false })).combo!.timeline.filter((x) => x.action === 'Q');
    expect(out[1].t - out[0].t).toBeGreaterThan(8);
  });
});
