/**
 * Engine features for champion kits: attack resets, on-hit abilities (strike), basic-attack
 * modification, cooldown control, stat-dependent cooldowns, crit scaling and rank rules.
 * Uses a synthetic kit swapped in for Tahm Kench (his base stats, a scripted Q).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { kits } from '../content/champions';
import { defaultInput } from '../model/defaults';
import { evaluate } from '../model/evaluate';
import { autoRanks, maxRank, rankIssues } from '../model/ranks';
import type { AbilityDef, ChampionKit, Effect } from './types';

const tahm = kits.TahmKench;
afterEach(() => {
  kits.TahmKench = tahm;
});

/** Tahm's stats with a custom Q and kit effect; no passive on-hit unless `effect` adds one. */
function useKit(q: Partial<AbilityDef>, effect: Partial<Effect> = {}) {
  const kit: ChampionKit = {
    ...tahm,
    effect: { id: 'kit:TahmKench', name: 'Test', kind: 'kit', ...effect },
    abilities: {
      ...tahm.abilities,
      Q: { ...tahm.abilities.Q, cooldown: () => 10, lockout: () => 0, canCast: undefined, cast() {}, ...q },
    },
  };
  kits.TahmKench = kit;
}

const input = () => {
  const i = defaultInput();
  i.items = [];
  i.runes = { ...i.runes, keystone: 0, primary: [], secondary: [] };
  return i;
};
const combo = (actions: string[], i = input()) => {
  i.scenario.combo = actions as never;
  return evaluate(i, { combo: true }).combo!;
};
const rows = (r: ReturnType<typeof combo>, source: string) => r.breakdown.filter((b) => b.source === source);

describe('kit API', () => {
  it('resetAttack lets the next attack start right away', () => {
    useKit({});
    const plain = combo(['AA', 'Q', 'AA']).duration;
    useKit({ cast: (sim) => sim.resetAttack() });
    const reset = combo(['AA', 'Q', 'AA']).duration;
    expect(reset).toBeLessThan(plain - 0.3);
  });

  it('strike applies on-hit effects and counts as an attack unless told otherwise', () => {
    const onHit: Effect['hooks'] = {
      onAttack: (_sim, hit) =>
        hit.addOnHit({ source: 'On-hit', effectId: 'kit:TahmKench', type: 'magic', raw: 10, tags: ['onHit'] }),
    };
    useKit(
      {
        cast: (sim) => sim.strike({ source: 'Q', effectId: 'kit:TahmKench', type: 'physical', raw: 100, tags: ['ability'], slot: 'Q' }),
      },
      { hooks: onHit },
    );
    const r = combo(['Q']);
    expect(rows(r, 'Q')[0].count).toBe(1);
    expect(rows(r, 'On-hit')[0].count).toBe(1);
    expect(rows(r, 'Basic Attack')).toHaveLength(0);
  });

  it('attack hooks can change the basic attack itself', () => {
    useKit({});
    const normal = rows(combo(['AA']), 'Basic Attack')[0].raw;
    useKit(
      {},
      {
        hooks: {
          onAttack: (_sim, hit) => {
            hit.basic!.multiplier = 2;
            hit.basic!.flat = 5;
            hit.basic!.type = 'magic';
            hit.basic!.source = 'Empowered';
          },
        },
      },
    );
    const r = combo(['AA']);
    expect(rows(r, 'Empowered')[0].raw).toBeCloseTo(2 * normal + 5, 6);
    expect(rows(r, 'Empowered')[0].type).toBe('magic');
  });

  it('setCooldown overrides the cast cooldown, with haste applied', () => {
    useKit({ cast: (sim) => sim.setCooldown('Q', 20) });
    const i = input();
    i.items = [3158]; // Ionian Boots: 10 ability haste
    i.scenario.priority = ['Q'];
    const ev = evaluate(i, { dps: true });
    const haste = ev.sheet.total.abilityHaste + ev.sheet.total.basicAbilityHaste;
    const casts = ev.dps!.timeline.filter((e) => e.action === 'Q').map((e) => e.t);
    expect(casts[1] - casts[0]).toBeCloseTo((20 * 100) / (100 + haste), 6);
  });

  it('cooldowns and lockouts can scale with the stat sheet', () => {
    useKit({ cooldown: (_rank, sheet) => (sheet ? 4 + sheet.total.attackSpeed / 100 : 99) });
    const i = input();
    i.scenario.priority = ['Q'];
    const ev = evaluate(i, { dps: true });
    const casts = ev.dps!.timeline.filter((e) => e.action === 'Q').map((e) => e.t);
    expect(casts[1] - casts[0]).toBeCloseTo(4 + ev.sheet.total.attackSpeed / 100, 6);
  });

  it('critMultiplier is the expected crit multiplier', () => {
    let seen = 0;
    useKit({ cast: (sim) => void (seen = sim.critMultiplier()) });
    const i = input();
    i.items = [3031]; // Infinity Edge
    combo(['Q'], i);
    const t = evaluate(i, {}).sheet.total;
    expect(seen).toBeCloseTo(1 + Math.min(1, t.critChance / 100) * (0.75 + t.critDamage / 100), 6);
  });
});

describe('rank rules', () => {
  const jayceLike = {
    ranks: { ultLevels: [1, 6, 11, 16], freeUlt: true },
    abilities: { Q: { maxRank: 6 }, W: { maxRank: 6 }, E: { maxRank: 6 }, R: { maxRank: 4 } },
  } as unknown as ChampionKit;

  it('standard champions are unchanged', () => {
    expect(autoRanks(18, ['Q', 'W', 'E'])).toEqual({ Q: 5, W: 5, E: 5, R: 3 });
    expect(autoRanks(6, ['Q', 'W', 'E'])).toEqual({ Q: 3, W: 1, E: 1, R: 1 });
  });

  it('free ultimate ranks at 1/6/11/16 and 6-rank basics', () => {
    expect(autoRanks(1, ['Q', 'W', 'E'], jayceLike)).toEqual({ Q: 1, W: 0, E: 0, R: 1 });
    expect(autoRanks(18, ['Q', 'W', 'E'], jayceLike)).toEqual({ Q: 6, W: 6, E: 6, R: 4 });
    expect(maxRank(18, 'Q', jayceLike)).toBe(6);
    expect(rankIssues(18, { Q: 6, W: 6, E: 6, R: 4 }, jayceLike)).toEqual([]);
    expect(rankIssues(18, { Q: 6, W: 6, E: 6, R: 4 })).not.toEqual([]);
  });
});
