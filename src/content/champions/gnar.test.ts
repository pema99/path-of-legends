import { describe, expect, it } from 'vitest';
import type { ActionId } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { gnar, megaHealth } from './gnar';

/** Level 18 Gnar (max ranks), Pickaxe (25 bonus AD), no runes or shards. */
function setup(combo: ActionId[], options: Record<string, unknown> = {}) {
  const i = defaultInput();
  i.champion = 'Gnar';
  i.level = 18;
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [1037];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.options = { 'kit:Gnar': options as never };
  i.scenario.combo = combo;
  return evaluate(i, { combo: true, ehp: true });
}
const rows = (ev: ReturnType<typeof setup>, source: string) => ev.combo!.breakdown.filter((b) => b.source === source);
const row = (ev: ReturnType<typeof setup>, source: string) => rows(ev, source)[0];
const MEGA_AD_18 = 48.5; // 6 + 2.5 per level on the growth curve

describe('Gnar', () => {
  it('Boomerang Throw (Mini) and Boulder Toss (Mega) at rank 5', () => {
    const mini = setup(['Q'], { startForm: 'mini' });
    expect(row(mini, 'Q · Boomerang Throw').raw).toBeCloseTo(165 + 1.35 * mini.sheet.total.ad, 6);
    const back = setup(['Q'], { startForm: 'mini', qReturn: true });
    expect(row(back, 'Q · Boomerang Throw (return)').raw).toBeCloseTo((165 + 1.35 * mini.sheet.total.ad) / 2, 6);
    // Full Rage: Q is cast as Boulder Toss with Mega Gnar's extra AD.
    const mega = setup(['Q']);
    expect(row(mega, 'Q · Boulder Toss').raw).toBeCloseTo(225 + 1.5 * (mega.sheet.total.ad + MEGA_AD_18), 6);
  });

  it('Hyper: every third hit deals 40 + 14% max health magic (Mini only)', () => {
    const ev = setup(['AA', 'AA', 'AA'], { startForm: 'mini' });
    const h = row(ev, 'W · Hyper');
    expect(h.count).toBe(1);
    expect(h.raw).toBeCloseTo(40 + 0.14 * ev.target.maxHealth, 6);
    expect(rows(setup(['AA', 'AA', 'AA'], { startForm: 'mega' }), 'W · Hyper')).toHaveLength(0);
  });

  it('GNAR! rank 3: 400 (+50% bonus AD, Mega AD excluded), +50% into a wall', () => {
    expect(row(setup(['R']), 'R · GNAR! (wall)').raw).toBeCloseTo((400 + 0.5 * 25) * 1.5, 6);
    expect(row(setup(['R'], { rWall: false }), 'R · GNAR!').raw).toBeCloseTo(400 + 0.5 * 25, 6);
  });

  it('Rage: full Rage transforms on the next ability; Mega lasts 15 s; Mega abilities need Rage', () => {
    // Hop at full Rage lands as Crunch (6% of Mega Gnar's max health).
    const ev = setup(['E', 'W']);
    expect(rows(ev, 'E · Hop')).toHaveLength(0);
    expect(row(ev, 'E · Crunch').raw).toBeCloseTo(220 + 0.06 * (ev.sheet.total.health + megaHealth(18)), 6);
    expect(row(ev, 'W · Wallop').count).toBe(1);
    // No Rage: Wallop and GNAR! can't be cast.
    const mini = setup(['W', 'R'], { startForm: 'mini' });
    expect(mini.combo!.notes.filter((n) => n.includes('cast condition'))).toHaveLength(2);
    // Wallop (7 s) at 0, 7, 14; Mega ends at 15, so the fourth (21 s) is skipped.
    expect(row(setup(['W', 'W', 'W', 'W']), 'W · Wallop').count).toBe(3);
    // Mega stats in eHP.
    const on = setup([]).ehp!;
    const off = setup([], { megaEhp: false }).ehp!;
    expect(on.armor - off.armor).toBeCloseTo(54.5, 6);
    expect(on.shield - off.shield).toBeCloseTo(831, 6);
    expect(gnar.abilities.Q.forms).toHaveLength(2);
  });
});
