import { describe, expect, it } from 'vitest';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Level 18 Kha'Zix, max ranks, no items/runes/shards: no bonus AD. */
function input(combo: string[], opts: Record<string, unknown> = {}): CalcInput {
  const i = defaultInput();
  i.champion = 'Khazix';
  i.level = 18;
  i.enemy = { ...i.enemy, level: 18 };
  i.ranks = { Q: 5, W: 5, E: 5, R: 3 };
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: [] };
  i.scenario.combo = combo as never;
  i.options = { 'kit:Khazix': opts as never };
  return i;
}
const run = (i: CalcInput) => evaluate(i, { combo: true });
const row = (ev: ReturnType<typeof run>, source: string) => ev.combo!.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield');

describe('Khazix kit', () => {
  it('Taste Their Fear rank 5: 180 physical, 378 against Isolated targets', () => {
    expect(row(run(input(['Q'], { isolated: false })), 'Q · Taste Their Fear')!.raw).toBeCloseTo(180, 6);
    expect(row(run(input(['Q'])), 'Q · Taste Their Fear')!.raw).toBeCloseTo(378, 6);
  });

  it('Void Spike 195 and Leap 205 physical at rank 5', () => {
    expect(row(run(input(['W'])), 'W · Void Spike')!.raw).toBeCloseTo(195, 6);
    expect(row(run(input(['E'])), 'E · Leap')!.raw).toBeCloseTo(205, 6);
  });

  it('Unseen Threat: 141 magic at level 18 on the opener and after each Void Assault', () => {
    expect(row(run(input(['AA'])), 'P · Unseen Threat')!.raw).toBeCloseTo(141, 6);
    expect(row(run(input(['AA'], { unseenOpener: false })), 'P · Unseen Threat')).toBeUndefined();
    const ev = run(input(['AA', 'R', 'AA', 'R', 'AA', 'R', 'AA'], { unseenOpener: false, evolutions: 'QRE' }));
    expect(row(ev, 'P · Unseen Threat')!.count).toBe(3); // evolved Cloaking: 3 casts
    const two = run(input(['AA', 'R', 'AA', 'R', 'AA', 'R', 'AA'], { unseenOpener: false, evolutions: 'QEW' }));
    expect(row(two, 'P · Unseen Threat')!.count).toBe(2); // third R waits for the full cooldown (skipped)
  });

  it('Evolved Reaper Claws refunds 45% of Q against Isolated targets', () => {
    const t = (o: Record<string, unknown>) => run(input(['Q', 'Q'], o)).combo!.timeline.filter((x) => x.action === 'Q')[1].t;
    expect(t({})).toBeLessThan(t({ evolutions: 'EQR', isolated: true }) + 1e-9); // Q evolved in both at rank 3
    expect(t({ isolated: false })).toBeGreaterThan(t({}) + 1);
  });
});
