import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ActionId } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { autoRanks } from '../../model/ranks';
import { elise } from './elise';

/** Level 18 Elise (Q/W/E rank 5, R rank 4), Amplifying Tome (20 AP), no runes or haste. Enemy at full health. */
function setup(combo: ActionId[], options: Record<string, unknown> = {}) {
  const i = defaultInput();
  i.champion = 'Elise';
  i.level = 18;
  i.ranks = autoRanks(18, elise.defaultMaxOrder, elise);
  i.items = [1052];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: ['moveSpeed', 'healthScaling', 'health'] };
  i.options = { 'kit:Elise': options as never };
  i.scenario.combo = combo;
  return evaluate(i, { combo: true });
}
const row = (ev: ReturnType<typeof setup>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield')!;
const times = (ev: ReturnType<typeof setup>, action: string) => ev.combo!.timeline.filter((x) => x.action === action).map((x) => x.t);

describe('Elise', () => {
  it('ranks: R free from level 1, rank 4 at 16', () => {
    expect(autoRanks(1, elise.defaultMaxOrder, elise)).toEqual({ Q: 1, W: 0, E: 0, R: 1 });
    expect(autoRanks(18, elise.defaultMaxOrder, elise)).toEqual({ Q: 5, W: 5, E: 5, R: 4 });
  });

  it('Neurotoxin, Volatile Spiderling and Venomous Bite at rank 5 with 20 AP', () => {
    const ev = setup(['Q', 'W', 'R', 'Q']);
    const hp = ev.target.maxHealth;
    expect(row(ev, 'Q · Neurotoxin').raw).toBeCloseTo(160 + (0.04 + 0.006) * hp, 6);
    expect(row(ev, 'W · Volatile Spiderling').raw).toBeCloseTo(220 + 0.75 * 20, 6);
    // The bite lands before the spiderling explodes: missing health = Neurotoxin's damage.
    expect(row(ev, 'Q · Venomous Bite').raw).toBeCloseTo(170 + (0.08 + 0.006) * row(ev, 'Q · Neurotoxin').total, 6);
  });

  it('Spider Form attacks +44 (+15% AP) magic, doubled for 5 s after Rappel at rank 5', () => {
    expect(row(setup(['AA'], { startForm: 'spider' }), 'R · Spider Form attack').raw).toBeCloseTo(44 + 3, 6);
    expect(row(setup(['E', 'AA'], { startForm: 'spider' }), 'R · Spider Form attack (Rappel)').raw).toBeCloseTo(47 * 2, 6);
    expect(row(setup(['AA']), 'R · Spider Form attack')).toBeUndefined(); // Human form
  });

  it('Spiderlings: stored count attacks for 40 (+15% AP) each; Human hits store more', () => {
    const full = row(setup(['AA', 'AA'], { startForm: 'spider' }), 'R · Spiderlings');
    expect(full.raw / full.count).toBeCloseTo(5 * 43, 6);
    // Start with none: Neurotoxin and Cocoon store one each before Spider Form.
    const two = row(setup(['Q', 'E', 'R', 'AA', 'AA'], { spiderlingsStart: 0 }), 'R · Spiderlings');
    expect(two.raw / two.count).toBeCloseTo(2 * 43, 6);
    expect(row(setup(['AA', 'AA'], { startForm: 'spider', spiderlingsStart: 0 }), 'R · Spiderlings')).toBeUndefined();
  });

  it('Skittering Frenzy cooldown matches game data; forms keep their own cooldowns', () => {
    const data = JSON.parse(readFileSync('reference/kits/Elise.json', 'utf8'));
    const cd = data.otherSpells.find((s: { name: string }) => s.name === 'EliseSpiderW').cooldown;
    expect(times(setup(['W', 'W'], { startForm: 'spider' }), 'W')[1]).toBeCloseTo(cd, 6);
    // Neurotoxin at 0, Spider at 0.25 (bite), back to Human: Neurotoxin waits until 6 s.
    const q = times(setup(['Q', 'R', 'Q', 'R', 'Q']), 'Q');
    expect(q[2]).toBeCloseTo(6, 6);
    expect(elise.abilities.R.isCast).toBe(false);
  });
});
