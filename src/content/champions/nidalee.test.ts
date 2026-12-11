import { describe, expect, it } from 'vitest';
import type { ActionId } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { autoRanks } from '../../model/ranks';
import { javelinMult, nidalee } from './nidalee';

/** Level 18 Nidalee (Q/W/E rank 5, R rank 4), Pickaxe (25 bonus AD), no runes or haste. Enemy at full health. */
function setup(combo: ActionId[], options: Record<string, unknown> = {}) {
  const i = defaultInput();
  i.champion = 'Nidalee';
  i.level = 18;
  i.ranks = autoRanks(18, nidalee.defaultMaxOrder, nidalee);
  i.items = [1037];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: ['moveSpeed', 'healthScaling', 'health'] };
  i.options = { 'kit:Nidalee': options as never };
  i.scenario.combo = combo;
  return evaluate(i, { combo: true });
}
const row = (ev: ReturnType<typeof setup>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield')!;
const times = (ev: ReturnType<typeof setup>, action: string) => ev.combo!.timeline.filter((x) => x.action === action).map((x) => x.t);

describe('Nidalee', () => {
  it('ranks: R free from level 1, rank 4 at 16', () => {
    expect(autoRanks(1, nidalee.defaultMaxOrder, nidalee)).toEqual({ Q: 1, W: 0, E: 0, R: 1 });
    expect(autoRanks(18, nidalee.defaultMaxOrder, nidalee)).toEqual({ Q: 5, W: 5, E: 5, R: 4 });
  });

  it('Javelin Toss at rank 5 scales with distance: 150 to 487.5', () => {
    expect(row(setup(['Q'], { javelinDistance: 525 }), 'Q · Javelin Toss').raw).toBeCloseTo(150, 6);
    expect(row(setup(['Q'], { javelinDistance: 1300 }), 'Q · Javelin Toss').raw).toBeCloseTo(487.5, 6);
    expect(row(setup(['Q']), 'Q · Javelin Toss').raw).toBeCloseTo(150 * (1 + 2.25 * (375 / 775)), 6);
    expect(javelinMult(1500)).toBe(3.25);
  });

  it('Cougar spells at R rank 4; Takedown on a Hunted, wounded target', () => {
    const ev = setup(['W', 'E', 'Q', 'AA'], { startForm: 'cougar' });
    expect(row(ev, 'W · Pounce').raw).toBeCloseTo(170 + 0.5 * 25, 6);
    expect(row(ev, 'E · Swipe').raw).toBeCloseTo(250 + 0.7 * 25, 6);
    const ad = ev.sheet.total.ad;
    const lost = row(ev, 'W · Pounce').total + row(ev, 'E · Swipe').total;
    const td = row(ev, 'Q · Takedown');
    expect(td.raw).toBeCloseTo((80 + 0.75 * ad) * (1 + 1.75 * (lost / ev.target.maxHealth)), 6);
    expect(row(ev, 'Basic Attack')).toBeUndefined(); // Takedown replaces the attack's damage
    // After a Javelin hit: Hunted, +30%.
    const h = setup(['Q', 'R', 'Q', 'AA']);
    const missing = row(h, 'Q · Javelin Toss').total / h.target.maxHealth;
    expect(row(h, 'Q · Takedown (Hunted)').raw).toBeCloseTo((80 + 0.75 * ad) * (1 + 1.75 * missing) * 1.3, 6);
  });

  it('Hunt: Pounce cooldown 1.5 s on a Hunted target; Javelin resets Aspect of the Cougar', () => {
    const ev = setup(['Q', 'R', 'W', 'W']);
    const w = times(ev, 'W');
    expect(w[1] - w[0]).toBeCloseTo(1.5, 6);
    expect(setup(['W', 'W'], { startForm: 'cougar' }).combo!.timeline.filter((x) => x.action === 'W')[1].t).toBeCloseTo(6, 6);
    // Cougar → Human at 0, Javelin hits at 0.25 and resets R (3 s cooldown).
    const r = times(setup(['R', 'Q', 'R'], { startForm: 'cougar' }), 'R');
    expect(r[1]).toBeCloseTo(0.25, 6);
    expect(nidalee.abilities.R.isCast).toBe(false);
  });
});
