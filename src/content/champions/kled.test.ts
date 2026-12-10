import { describe, expect, it } from 'vitest';
import type { ActionId } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { kled } from './kled';

/** Kled (max ranks), Pickaxe (25 bonus AD), no runes or shards. */
function setup(combo: ActionId[], options: Record<string, unknown> = {}, level = 18) {
  const i = defaultInput();
  i.champion = 'Kled';
  i.level = level;
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1037];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.options = { 'kit:Kled': options as never };
  i.scenario.combo = combo;
  return evaluate(i, { combo: true, ehp: true });
}
const rows = (ev: ReturnType<typeof setup>, source: string) => ev.combo!.breakdown.filter((b) => b.source === source);
const row = (ev: ReturnType<typeof setup>, source: string) => rows(ev, source)[0];

describe('Kled', () => {
  it('Bear Trap on a Rope rank 5: 130 (+60% bonus AD), yank for double', () => {
    const ev = setup(['Q']);
    expect(row(ev, 'Q · Bear Trap on a Rope').raw).toBeCloseTo(130 + 0.6 * 25, 6);
    expect(row(ev, 'Q · Bear Trap yank').raw).toBeCloseTo(2 * (130 + 0.6 * 25), 6);
    expect(rows(setup(['Q'], { qYank: false }), 'Q · Bear Trap yank')).toHaveLength(0);
  });

  it('Violent Tendencies: 4 fast attacks, the 4th deals 60 + (6.5% + 2% per 100 bonus AD) max health', () => {
    const ev = setup(['AA', 'AA', 'AA', 'AA', 'AA']);
    const w = row(ev, 'W · Violent Tendencies');
    expect(w.count).toBe(1);
    expect(w.raw).toBeCloseTo(60 + (0.065 + 0.0002 * 25) * ev.target.maxHealth, 6);
    const t = ev.combo!.timeline.map((x) => x.t);
    expect(t[1] - t[0]).toBeLessThan(0.7); // second attack already uses the +150% attack speed
  });

  it('Chaaaaaaaarge!!! rank 3: 8% (+3% per 100 bonus AD) max health, +8% per 0.16 s of charge', () => {
    const pct = 0.08 + 0.0003 * 25;
    const ev = setup(['R']);
    expect(row(ev, 'R · Chaaaaaaaarge!!!').raw).toBeCloseTo(pct * 1.96 * ev.target.maxHealth, 6);
    expect(row(setup(['R'], { rCharge: 4 }), 'R · Chaaaaaaaarge!!!').raw).toBeCloseTo(pct * 3 * ev.target.maxHealth, 6);
    expect(row(setup(['R'], { rCharge: 0 }), 'R · Chaaaaaaaarge!!!').raw).toBeCloseTo(pct * ev.target.maxHealth, 6);
  });

  it('dismounted: Pocket Pistol, no Jousting/ultimate, weaker attacks, no Skaarl in eHP; remounts with Courage', () => {
    const ev = setup(['Q', 'E', 'R'], { startForm: 'dismounted', pellets: 5 });
    expect(row(ev, 'Q · Pocket Pistol').raw).toBeCloseTo((95 + 0.65 * 25) * 1.8, 6);
    expect(ev.combo!.notes.filter((n) => n.includes('cast condition'))).toHaveLength(2);
    // Level 1: dismounted attacks deal 85% to champions.
    const lvl1 = (o: Record<string, unknown>) => row(setup(['AA'], o, 1), 'Basic Attack').raw;
    expect(lvl1({ startForm: 'dismounted' }) / lvl1({})).toBeCloseTo(0.85, 6);
    // Skaarl: 1400 health at level 18 (plus the R shield when counted).
    const mounted = setup([], { rShieldEhp: false }).ehp!;
    expect(mounted.shield).toBeCloseTo(1400, 6);
    expect(setup([], { startForm: 'dismounted' }).ehp!.shield).toBe(0);
    // 5 pellets (25 Courage) + 5 attacks (75): remounted, so Bear Trap is back.
    const re = setup(['Q', 'AA', 'AA', 'AA', 'AA', 'AA', 'Q'], { startForm: 'dismounted', pellets: 5 });
    expect(row(re, 'Q · Bear Trap on a Rope').count).toBe(1);
    expect(kled.abilities.Q.forms).toHaveLength(2);
  });
});
