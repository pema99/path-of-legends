import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { cadenceCooldown } from './jarvanIV';

/** Level 18 Jarvan IV, max ranks, no items/runes/shards (no bonus AD, no AP). */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'JarvanIV';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:JarvanIV': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Jarvan IV kit', () => {
  it('Dragon Strike 250 (+145% bonus AD), Demacian Standard 240 (+80% AP), Cataclysm 450 (+180% bonus AD) at max rank', () => {
    const ev = run(input(['E', 'Q', 'R']));
    const bonusAd = ev.sheet.total.ad - ev.sheet.base.ad;
    expect(row(ev, 'Q · Dragon Strike')!.raw).toBeCloseTo(250 + 1.45 * bonusAd, 6);
    expect(row(ev, 'E · Demacian Standard')!.raw).toBeCloseTo(240 + 0.8 * ev.sheet.total.ap, 6);
    expect(row(ev, 'R · Cataclysm')!.raw).toBeCloseTo(450 + 1.8 * bonusAd, 6);
  });

  it('Martial Cadence: 8% current health on the first attack, then a per-target cooldown', () => {
    expect(cadenceCooldown(1)).toBe(6);
    expect(cadenceCooldown(18)).toBe(3);
    const ev = run(input(['AA', 'AA']));
    const p = row(ev, 'Passive · Martial Cadence')!;
    expect(p.count).toBe(1);
    expect(p.raw).toBeCloseTo(0.08 * ev.target.maxHealth, 6);
  });

  it('Dragon Strike shreds armor after its damage; the passive gives 30% attack speed at rank 5', () => {
    const shredded = row(run(input(['Q', 'AA'])), 'Basic Attack')!;
    const plain = row(run(input(['AA'])), 'Basic Attack')!;
    expect(shredded.raw).toBeCloseTo(plain.raw, 6);
    expect(shredded.total).toBeGreaterThan(plain.total * 1.05);
    const lvl18 = run(input([]));
    const noE = input([]);
    noE.ranks = { Q: 5, W: 5, E: 0, R: 3 };
    expect(lvl18.sheet.total.attackSpeed - run(noE).sheet.total.attackSpeed).toBeCloseTo(30, 6);
  });

  it('Golden Aegis shield in eHP: 140 + 1.3% max health per champion hit', () => {
    const ev = run(input([], { wChamps: 1 }));
    expect(ev.ehp!.shield).toBeCloseTo(140 + 0.013 * ev.sheet.total.health, 6);
    expect(run(input([], { wShield: false })).ehp!.shield).toBeCloseTo(0, 6);
  });
});
