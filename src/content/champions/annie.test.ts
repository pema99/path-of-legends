import { afterEach, describe, expect, it } from 'vitest';
import type { CCKind } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { autoRanks } from '../../model/ranks';
import { annie } from './annie';
import { kits } from './index';

afterEach(() => {
  kits.Annie = annie;
});

/** Level 18 Annie, max ranks, Needlessly Large Rod (65 AP), no runes or AP shards. */
function setup(options: Record<string, unknown> = {}) {
  const i = defaultInput();
  i.champion = 'Annie';
  i.level = 18;
  i.ranks = autoRanks(18, annie.defaultMaxOrder, annie);
  i.items = [1058];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [], shards: ['abilityHaste', 'healthScaling', 'health'] };
  i.options = { 'kit:Annie': options as never };
  return i;
}

const combo = (actions: string[], options: Record<string, unknown> = {}) => {
  const i = setup(options);
  i.scenario.combo = actions as never;
  const ev = evaluate(i, { combo: true });
  expect(ev.sheet.total.ap).toBe(65);
  return ev.combo!;
};
const row = (r: ReturnType<typeof combo>, source: string) => r.breakdown.find((b) => b.source === source && b.type !== 'heal' && b.type !== 'shield')!;

describe('Annie', () => {
  it('Disintegrate and Incinerate at rank 5 with 65 AP', () => {
    const r = combo(['Q', 'W']);
    expect(row(r, 'Q · Disintegrate').raw).toBeCloseTo(260 + 0.8 * 65, 6);
    expect(row(r, 'W · Incinerate').raw).toBeCloseTo(230 + 0.8 * 65, 6);
  });

  it('Tibbers: summon, attacks and aura at rank 3 for 10 s', () => {
    const r = combo(['R'], { tibbersDuration: 10 });
    expect(row(r, 'R · Summon: Tibbers').raw).toBeCloseTo(400 + 0.75 * 65, 6);
    const attacks = row(r, 'R · Tibbers attacks');
    // Enraged attack speeds 1.736 → 0.739 for 5 attacks, then 0.625: 8 attacks in 10 s.
    expect(attacks.count).toBe(8);
    expect(attacks.raw / attacks.count).toBeCloseTo(70 + 0.1 * 65, 6);
    const aura = row(r, 'R · Tibbers aura');
    expect(aura.count).toBe(40);
    expect(aura.raw / aura.count).toBeCloseTo(5 + 0.01 * 65, 6);
  });

  it('Pyromania stuns with the 5th spell; Molten Shield stacks but never consumes', () => {
    const stuns: number[] = [];
    kits.Annie = {
      ...annie,
      effect: {
        ...annie.effect,
        hooks: {
          ...annie.effect.hooks,
          onCC: (_sim, kind: CCKind, d) => {
            if (kind === 'stun') stuns.push(d);
          },
        },
      },
    };
    combo(['Q', 'W', 'E', 'R', 'Q'], { pyroStart: 0 });
    expect(stuns).toEqual([1.75]);
    stuns.length = 0;
    combo(['E', 'W', 'Q'], { pyroStart: 4 });
    expect(stuns).toEqual([1.75]);
  });

  it('Summon: Tibbers magic penetration stacks multiplicatively on the stat sheet', () => {
    expect(evaluate(setup(), {}).sheet.total.magicPenPct).toBeCloseTo(20, 9);
    const i = setup();
    i.items = [3135]; // Void Staff: 40%
    expect(evaluate(i, {}).sheet.total.magicPenPct).toBeCloseTo(100 * (1 - 0.6 * 0.8), 9);
  });

  it('Molten Shield adds its shield to eHP', () => {
    const ev = evaluate(setup(), {});
    const c = annie.effect.defense!({
      sheet: ev.sheet,
      isMelee: false,
      opt: <T,>(id: string) => (id === 'eShield') as unknown as T,
      setting: <T,>() => 0 as unknown as T,
      rank: (s) => (s === 'E' ? 5 : 0),
    });
    expect(c?.shield).toBeCloseTo(200 + 0.4 * 65, 6);
  });
});
