import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Trundle, max ranks, no items/runes/shards. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Trundle';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Trundle': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Trundle kit', () => {
  it('Chomp rank 5: +90 + 55% AD on the next attack, then +40 AD for 5 s', () => {
    const ev = run(input(['Q', 'AA', 'AA']));
    const ad = ev.sheet.total.ad;
    const q = row(ev, 'Q · Chomp')!;
    expect(q.count).toBe(1);
    expect(q.raw).toBeCloseTo(90 + 0.55 * ad, 6);
    // First attack at base AD, second with +40 AD.
    expect(row(ev, 'Basic Attack')!.raw).toBeCloseTo(ad + (ad + 40), 6);
  });

  it('Subjugate rank 3: 30% max health magic damage, half on cast, half over 4 ticks', () => {
    const ev = run(input(['R']));
    const r = row(ev, 'R · Subjugate')!;
    expect(r.count).toBe(5);
    expect(r.raw).toBeCloseTo(0.3 * ev.target.maxHealth, 6);
    // Trundle heals for the same % of max health, before the target's magic resist.
    expect(r.total).toBeLessThan(r.raw);
    expect(ev.combo!.breakdown.find((b) => b.type === 'heal' && b.source === 'R · Subjugate')!.total).toBeCloseTo(r.raw, 6);
  });

  it('Subjugate shreds 20% armor on cast, 40% after the drain', () => {
    const plain = row(run(input(['AA'])), 'Basic Attack')!.total;
    const now = row(run(input(['R', 'AA'])), 'Basic Attack')!.total;
    expect(now).toBeGreaterThan(plain);
    // Waiting through the drain (W and E are free casts) shreds more.
    const later = row(run(input(['R', 'W', 'Q', 'AA', 'AA', 'AA', 'AA', 'AA', 'AA'])), 'Basic Attack')!;
    expect(later.total / later.count).toBeGreaterThan(now);
  });

  it('Frozen Domain: +110% attack speed; stolen resists count in eHP', () => {
    const base = run(input([])).ehp!.ehp;
    expect(run(input([], { rStolen: 40 })).ehp!.ehp).toBeGreaterThan(base);
    const w = run(input(['W', 'AA', 'AA']));
    const ts = w.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
    const plain = run(input(['AA', 'AA']));
    const tp = plain.combo!.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
    expect(ts[1] - ts[0]).toBeLessThan(tp[1] - tp[0]);
  });
});
