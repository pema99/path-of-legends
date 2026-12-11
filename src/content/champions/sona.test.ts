import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { powerChord, staccato } from './sona';

/** Sona with max ranks, no items/runes/shards: 0 AP. */
function input(combo: string[], level = 18, opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Sona';
  i.level = level;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = level >= 18 ? { Q: 5, W: 5, E: 5, R: 3 } : i.ranks;
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Sona': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true, ehp: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Sona kit', () => {
  it('Hymn of Valor 190, Crescendo 350, and Hymn’s 30 on-hit at rank 5', () => {
    const ev = run(input(['Q', 'AA', 'R']));
    expect(row(ev, 'Q · Hymn of Valor')!.raw).toBeCloseTo(190, 6);
    expect(row(ev, 'Q · Hymn of Valor on-hit')!.raw).toBeCloseTo(30, 6);
    expect(row(ev, 'R · Crescendo')!.raw).toBeCloseTo(350, 6);
  });

  it('Power Chord after 3 basic abilities: 240 at level 18, Staccato 360 after Hymn', () => {
    const chord = run(input(['Q', 'W', 'E', 'AA']));
    expect(row(chord, 'P · Power Chord')!.raw).toBeCloseTo(240, 6);
    expect(row(chord, 'P · Power Chord (Staccato)')).toBeUndefined();
    const stac = run(input(['W', 'E', 'Q', 'AA', 'AA']));
    expect(row(stac, 'P · Power Chord (Staccato)')!.count).toBe(1);
    expect(row(stac, 'P · Power Chord (Staccato)')!.raw).toBeCloseTo(360, 6);
    expect(row(run(input(['Q', 'W', 'AA'])), 'P · Power Chord')).toBeUndefined();
    // Level breakpoints: +10 per level to 8, +15 per level from 9.
    const l9 = run(input([], 9)).sheet;
    expect(powerChord(l9)).toBeCloseTo(105, 6);
    expect(staccato(l9)).toBeCloseTo(157.5, 6);
  });

  it('Accelerando: 0.5 basic ability haste per stack (rate × game time, max 120 stacks); W shield in eHP', () => {
    const i = input([]);
    i.settings = { gameMinute: 25 };
    const ev = run(i);
    expect(ev.sheet.total.basicAbilityHaste).toBeCloseTo(50, 6);
    i.settings = { gameMinute: 50 };
    expect(run(i).sheet.total.basicAbilityHaste).toBeCloseTo(60, 6);
    expect(ev.ehp!.shield).toBeCloseTo(105, 6);
  });
});
