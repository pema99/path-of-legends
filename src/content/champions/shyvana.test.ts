import { describe, expect, it } from 'vitest';
import type { ActionId } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { autoRanks } from '../../model/ranks';
import { shyvana } from './shyvana';

/** Level 18 Shyvana (Q/W/E rank 5, R rank 3), Pickaxe (25 bonus AD), no runes, no AD shards. */
function setup(combo: ActionId[], options: Record<string, unknown> = {}) {
  const i = defaultInput();
  i.champion = 'Shyvana';
  i.level = 18;
  i.ranks = autoRanks(18, shyvana.defaultMaxOrder, shyvana);
  i.items = [1037];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: ['moveSpeed', 'healthScaling', 'health'] };
  i.options = { 'kit:Shyvana': options as never };
  i.scenario.combo = combo;
  return evaluate(i, { combo: true, ehp: true });
}
type Ev = ReturnType<typeof setup>;
const row = (ev: Ev, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Shyvana', () => {
  it('Emberstrike at rank 5: empowered attack and on-hit % max health', () => {
    const ev = setup(['Q', 'AA']);
    const ad = ev.sheet.total.ad;
    expect(row(ev, 'Q · Emberstrike')!.raw).toBeCloseTo(30 + 1.1 * ad, 6);
    expect(row(ev, 'Q · Emberstrike on-hit')!.raw).toBeCloseTo((0.01 + 0.00011 * 25) * ev.target.maxHealth, 6);
    expect(row(ev, 'Basic Attack')).toBeUndefined();
  });

  it('Emberstrike recasts: two in Human Form, a true-damage third in Dragon Form', () => {
    const seq: ActionId[] = ['Q', 'AA', 'AA', 'Q', 'AA', 'AA', 'Q', 'AA'];
    const human = setup(seq);
    expect(row(human, 'Q · Emberstrike')!.count).toBe(3); // the third Q waits for the cooldown
    const qs = human.combo!.timeline.filter((x) => x.action === 'Q').map((x) => x.t);
    expect(qs[2] - qs[1]).toBeGreaterThan(3);
    expect(row(human, 'Q · Emberstrike (bite)')).toBeUndefined();

    const dragon = setup(['R', ...seq]);
    expect(row(dragon, 'Q · Emberstrike')!.count).toBe(2);
    const bite = row(dragon, 'Q · Emberstrike (bite)')!;
    expect(bite.raw).toBeCloseTo(1.5 * (30 + 1.1 * dragon.sheet.total.ad), 6);
    expect(bite.total).toBeCloseTo(bite.raw, 6); // true damage
    const dq = dragon.combo!.timeline.filter((x) => x.action === 'Q').map((x) => x.t);
    expect(dq[2] - dq[1]).toBeLessThan(2);
  });

  it("Molten Burst and Dragon's Descent at max rank", () => {
    const hp = setup([]).target.maxHealth;
    expect(row(setup(['E']), 'E · Molten Burst')!.raw).toBeCloseTo(110 + 0.05 * hp, 6);
    const dragon = setup(['R', 'E']);
    expect(row(dragon, "R · Dragon's Descent")!.raw).toBeCloseTo(350, 6);
    expect(row(dragon, 'E · Molten Burst')!.raw).toBeCloseTo(1.25 * (110 + 0.05 * hp), 6);
    expect(row(dragon, 'E · Scorched ground')!.raw).toBeCloseTo(50, 6); // 25/s for 2 s at level 18
  });

  it('Dragon Fury gates the ultimate; Scalemail and Dragon Form in eHP', () => {
    expect(setup(['R'], { startFury: 0 }).combo!.notes.some((n) => n.startsWith('R skipped'))).toBe(true);
    const base = setup([], { scalemail: 0, dragonEhp: false, wShieldChamps: 0 }).ehp!;
    const ev = setup([], { scalemail: 50, dragonEhp: true, wShieldChamps: 0 }).ehp!;
    expect(ev.armor - base.armor).toBeCloseTo(15, 6);
    expect(ev.shield - base.shield).toBeCloseTo(350 + 0.12 * 350, 6);
  });
});
