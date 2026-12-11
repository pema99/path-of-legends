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
import { attacksPerSecond as attacksPerSecondOf, isImmobilize, type AbilityDef, type ChampionKit, type Effect } from './types';
import { windupTime } from './sim';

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
    expect(seen).toBeCloseTo(1 + Math.min(1, t.critChance / 100) * (1 + t.critDamage / 100), 6); // 200% base crit damage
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

describe('kit API: forms, recasts and cast rules', () => {
  it('a recast within its window performs the second cast without waiting for the cooldown', () => {
    const casts: string[] = [];
    useKit({
      cooldown: () => 10,
      cast: () => void casts.push('Q1'),
      recast: { window: 3, cast: () => void casts.push('Q2') },
    });
    combo(['Q', 'Q', 'Q']);
    // The third press waits out the cooldown and is a fresh first cast.
    expect(casts).toEqual(['Q1', 'Q2', 'Q1']);
  });

  it('cooldownOnRecast starts the cooldown at the recast', () => {
    useKit({ cooldown: () => 10, recast: { window: 3, cooldownOnRecast: true, cast() {} } });
    const r = combo(['Q', 'AA', 'Q', 'Q']);
    const qs = r.timeline.filter((e) => e.action === 'Q').map((e) => e.t);
    expect(qs[2] - qs[1]).toBeCloseTo(10, 6);
  });

  it('noHaste cooldowns ignore ability haste', () => {
    useKit({ cooldown: () => 7, noHaste: true });
    const i = input();
    i.items = [3158]; // Ionian Boots
    i.scenario.combo = ['Q', 'Q'] as never;
    const qs = evaluate(i, { combo: true }).combo!.timeline.filter((e) => e.action === 'Q').map((e) => e.t);
    expect(qs[1] - qs[0]).toBeCloseTo(7, 6);
  });

  it('isCast false does not trigger Spellblade', () => {
    useKit({ isCast: false });
    const i = input();
    i.items = [3078]; // Trinity Force
    const r = combo(['Q', 'AA'], i);
    expect(rows(r, 'Trinity Force')).toHaveLength(0);
    useKit({});
    expect(rows(combo(['Q', 'AA'], i), 'Trinity Force')[0].count).toBe(1);
  });

  it('blockAttacks delays the next attack', () => {
    useKit({ cast: (sim) => sim.blockAttacks(2) });
    const r = combo(['Q', 'AA']);
    expect(r.timeline.find((e) => e.action === 'AA')!.t).toBeCloseTo(2, 6);
  });

  it('setMelee changes what effects see at use time', () => {
    const seen: boolean[] = [];
    useKit({ cast: (sim) => (seen.push(sim.isMelee), sim.setMelee(!sim.isMelee), seen.push(sim.isMelee)) });
    combo(['Q']);
    expect(seen).toEqual([true, false]);
  });

  it('basic.spell tags an empowered attack as spell damage too', () => {
    const tags: string[][] = [];
    useKit({}, {
      hooks: {
        onAttack: (_sim, h) => {
          if (h.basic) h.basic.spell = true;
        },
        onDamage: (_sim, d) => {
          if (d.tags.includes('basic')) tags.push([...d.tags]);
        },
      },
    });
    combo(['AA']);
    expect(tags).toEqual([['basic', 'ability']]);
  });

  it('windupTime: a windup modifier makes the windup shrink less with attack speed (Senna 0.6)', () => {
    const senna = { windupFraction: 0.3125, windupModifier: 0.6, baseWindup: 0.5 };
    expect(windupTime(senna, 0.625)).toBeCloseTo(0.5, 9);
    // At 1.25 attacks/s: 0.5 + (0.25 − 0.5) × 0.6 = 0.35 (0.25 without the modifier).
    expect(windupTime(senna, 1.25)).toBeCloseTo(0.35, 9);
    expect(windupTime({ windupFraction: 0.3125 }, 1.25)).toBeCloseTo(0.25, 9);
  });

  it('attackSpeedCap lifts the 3.003 attacks/s cap', () => {
    const fast = { modifiers: () => [{ stat: 'attackSpeed' as const, op: 'add' as const, value: 1000 }] };
    useKit({}, fast);
    expect(attacksPerSecondOf(evaluate(input(), {}).sheet)).toBe(3.003);
    useKit({}, { modifiers: () => [...fast.modifiers(), { stat: 'attackSpeedCap' as const, op: 'add' as const, value: 0.5 }] });
    expect(attacksPerSecondOf(evaluate(input(), {}).sheet)).toBeCloseTo(3.503, 6);
  });

  it('modifiers can read ability ranks', () => {
    useKit({}, { modifiers: (ctx) => [{ stat: 'magicPenPct' as const, op: 'add' as const, value: 5 * ctx.rank('R') }] });
    const i = input();
    expect(evaluate(i, {}).sheet.total.magicPenPct).toBeCloseTo(5 * i.ranks.R, 6);
  });

  it('strike can scale on-hit effects (clones, partial on-hits)', () => {
    const onHit: Effect['hooks'] = {
      onAttack: (_sim, hit) => hit.addOnHit({ source: 'On-hit', effectId: 'kit:TahmKench', type: 'true', raw: 100, tags: ['onHit'] }),
    };
    useKit(
      { cast: (sim) => sim.strike({ source: 'Clone', effectId: 'kit:TahmKench', type: 'physical', raw: 0, tags: [] }, { onHitScale: 0.6 }) },
      { hooks: onHit },
    );
    expect(rows(combo(['Q']), 'On-hit')[0].total).toBeCloseTo(60, 6);
  });

  it('immobilizing crowd control includes roots, fears, charms and taunts', () => {
    expect(['root', 'fear', 'charm', 'taunt', 'stun', 'knockup', 'suppress', 'sleep'].every((k) => isImmobilize(k as never))).toBe(true);
    expect(isImmobilize('slow')).toBe(false);
    expect(isImmobilize('silence')).toBe(false);
  });
});

describe('rank rules: Udyr and Karma', () => {
  const udyrLike = {
    ranks: { ultIsBasic: true },
    abilities: { Q: { maxRank: 6 }, W: { maxRank: 6 }, E: { maxRank: 6 }, R: { maxRank: 6 } },
  } as unknown as ChampionKit;
  const karmaLike = {
    ranks: { ultLevels: [1, 6, 11, 16], freeUltRanks: 1 },
    abilities: { Q: { maxRank: 5 }, W: { maxRank: 5 }, E: { maxRank: 5 }, R: { maxRank: 4 } },
  } as unknown as ChampionKit;

  it('Udyr: R is a fourth basic ability, leveled after the max order', () => {
    // One point in each of the four by level 4, then the max order (R appended if missing).
    expect(autoRanks(4, ['Q', 'E', 'W'], udyrLike)).toEqual({ Q: 1, W: 1, E: 1, R: 1 });
    expect(autoRanks(18, ['Q', 'E', 'W'], udyrLike)).toEqual({ Q: 6, W: 5, E: 6, R: 1 });
    expect(autoRanks(18, ['R', 'Q', 'E', 'W'], udyrLike)).toEqual({ Q: 6, W: 1, E: 5, R: 6 });
    expect(rankIssues(18, { Q: 6, W: 5, E: 6, R: 1 }, udyrLike)).toEqual([]);
  });

  it('Karma: the first R rank is free, the rest cost points', () => {
    expect(autoRanks(1, ['Q', 'E', 'W'], karmaLike)).toEqual({ Q: 1, W: 0, E: 0, R: 1 });
    expect(autoRanks(18, ['Q', 'E', 'W'], karmaLike)).toEqual({ Q: 5, W: 5, E: 5, R: 4 });
    expect(rankIssues(18, { Q: 5, W: 5, E: 5, R: 4 }, karmaLike)).toEqual([]);
  });
});

describe('usableUnranked', () => {
  it('lets a kit cast an unranked slot when it says so', () => {
    let casts = 0;
    useKit({ usableUnranked: () => true, cast: () => void casts++ });
    const i = input();
    i.ranks = { ...i.ranks, Q: 0 };
    combo(['Q'], i);
    expect(casts).toBe(1);
    useKit({ cast: () => void casts++ });
    combo(['Q'], i);
    expect(casts).toBe(1); // still 1: unranked and not allowed
  });
});
