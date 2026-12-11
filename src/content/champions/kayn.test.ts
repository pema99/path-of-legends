import { describe, expect, it } from 'vitest';
import type { ActionId } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { autoRanks } from '../../model/ranks';
import { kayn } from './kayn';

/** Level 18 Kayn (Q/W/E rank 5, R rank 3), Pickaxe (25 bonus AD), no runes, no AD shards. */
function setup(combo: ActionId[], options: Record<string, unknown> = {}) {
  const i = defaultInput();
  i.champion = 'Kayn';
  i.level = 18;
  i.ranks = autoRanks(18, kayn.defaultMaxOrder, kayn);
  i.items = [1037];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: ['moveSpeed', 'healthScaling', 'health'] };
  i.options = { 'kit:Kayn': options as never };
  i.scenario.combo = combo;
  return evaluate(i, { combo: true });
}
type Ev = ReturnType<typeof setup>;
const row = (ev: Ev, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Kayn', () => {
  it('base form: Reaping Slash hits twice, Umbral Trespass at rank 3', () => {
    const ev = setup(['Q', 'R'], { form: 'base' });
    expect(row(ev, 'Q · Reaping Slash (dash)')!.raw).toBeCloseTo(195 + 0.85 * 25, 6);
    expect(row(ev, 'Q · Reaping Slash (swing)')!.raw).toBeCloseTo(195 + 0.85 * 25, 6);
    expect(row(ev, 'R · Umbral Trespass')!.raw).toBeCloseTo(350 + 1.5 * 25, 6);
    expect(row(ev, 'Passive · Shadow Assassin')).toBeUndefined();
  });

  it('Rhaast: % max health Reaping Slash and Umbral Trespass', () => {
    const ev = setup(['Q', 'R'], { form: 'darkin' });
    const hp = ev.target.maxHealth;
    expect(row(ev, 'Q · Reaping Slash (dash)')!.raw).toBeCloseTo(0.65 * ev.sheet.total.ad + (0.06 + 0.035 * 0.25) * hp, 6);
    expect(row(ev, 'R · Umbral Trespass')!.raw).toBeCloseTo((0.15 + 0.1 * 0.25) * hp, 6);
    // Umbral Trespass heals 75% of its raw damage, on top of the passive's 25% of damage dealt.
    const r = ev.combo!.breakdown.find((b) => b.type === 'heal' && b.slot === 'R')!;
    expect(r.total).toBeCloseTo(0.75 * (0.15 + 0.1 * 0.25) * hp, 6);
  });

  it('Umbral Trespass needs a recent hit on the target', () => {
    expect(setup(['R']).combo!.notes.some((n) => n.startsWith('R skipped'))).toBe(true);
    expect(row(setup(['W', 'R']), 'R · Umbral Trespass')).toBeDefined();
  });

  it('Shadow Assassin: 40% bonus magic damage for 3 s at level 18, re-armed by Umbral Trespass', () => {
    const ev = setup(['Q'], { form: 'assassin' });
    const q = row(ev, 'Q · Reaping Slash (dash)')!.total + row(ev, 'Q · Reaping Slash (swing)')!.total;
    expect(row(ev, 'Passive · Shadow Assassin')!.raw).toBeCloseTo(0.4 * q, 6);
    // W hits at 0.55 s (no cast time for the Assassin), then autos past the 3 s window, then R.
    const long = setup(['W', 'AA', 'AA', 'AA', 'AA', 'AA', 'R'], { form: 'assassin' });
    const procs = row(long, 'Passive · Shadow Assassin')!;
    const r = row(long, 'R · Umbral Trespass')!;
    const w = row(long, "W · Blade's Reach")!;
    expect(long.combo!.timeline[1].t).toBe(0); // no W cast time
    expect(procs.raw).toBeGreaterThan(0.4 * (w.total + r.total) - 1e-6);
    const noReset = setup(['W', 'AA', 'AA', 'AA', 'AA', 'AA', 'R'], { form: 'assassin', assassinOpener: false });
    expect(row(noReset, 'Passive · Shadow Assassin')!.raw).toBeCloseTo(0.4 * row(noReset, 'R · Umbral Trespass')!.total, 6);
  });
});
