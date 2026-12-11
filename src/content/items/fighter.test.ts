import { describe, expect, it } from 'vitest';
import { attacksPerSecond, bonus } from '../../engine/types';
import { resolveSheet } from '../../engine/stats';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { kits } from '../champions';
import { deathsDanceAvoided } from './fighter';
import { itemInfo } from '.';

const tahm = kits.TahmKench;

const withItems = (items: number[], tweak?: (i: CalcInput) => void) => {
  const input = defaultInput();
  input.items = items;
  tweak?.(input);
  return input;
};
/** A damage row (heal / shield rows can share the source name). */
const row = (rows: { source: string; raw: number; total: number; count: number; type?: string }[], source: string) =>
  rows.find((r) => r.source === source && r.type !== 'heal' && r.type !== 'shield');
const combo = (input: CalcInput, actions: CalcInput['scenario']['combo']) => {
  input.scenario.combo = actions;
  return evaluate(input, { combo: true }).combo!;
};
/** Effective cooldown of one action, from expression mode: one isolated cast's damage / DPS. */
/** An action's effective cooldown after one use (Analytical combos ignore cast conditions). */
const effectiveCooldown = (input: CalcInput, action: CalcInput['scenario']['combo'][number]) => {
  // An ability with a recast (Devour → Regurgitate) is pressed twice per use.
  const presses = action !== 'AA' && !action.startsWith('item:') && tahm.abilities[action as 'Q'].recast ? 2 : 1;
  input.scenario.combo = new Array(presses).fill(action);
  return evaluate(input, { combo: true, mode: 'expr' }).combo!.cooldownOf!(action);
};

describe('Black Cleaver', () => {
  const simulated = (i: CalcInput) => (i.options['item:3071'] = { mode: 'sim' });
  it('Carve stacks raise physical damage over successive attacks (simulated mode)', () => {
    const one = row(combo(withItems([3071], simulated), ['AA']).breakdown, 'Basic Attack')!;
    const six = row(combo(withItems([3071], simulated), ['AA', 'AA', 'AA', 'AA', 'AA', 'AA']).breakdown, 'Basic Attack')!;
    expect(six.total / six.count).toBeGreaterThan(one.total * 1.05);
  });
  it('defaults to pre-applied stacks, which beat simulated ones in a combo', () => {
    const sim = combo(withItems([3071], simulated), ['AA', 'AA']).total;
    const pre = combo(withItems([3071]), ['AA', 'AA']).total;
    expect(pre).toBeGreaterThan(sim);
  });
});

describe('Trinity Force', () => {
  it('Spellblade procs on the attack after an ability for 200% base AD', () => {
    const input = withItems([3078]);
    const e = evaluate(input, {});
    const r = row(combo(input, ['Q', 'AA']).breakdown, 'Trinity Force')!;
    expect(r.raw).toBeCloseTo(2 * e.sheet.base.ad);
    expect(row(combo(withItems([3078]), ['AA']).breakdown, 'Trinity Force')).toBeUndefined();
  });
});

describe('Sundered Sky', () => {
  it('first attack crits for 80% of total crit damage (+60% AD at 200% base), then waits 10 s', () => {
    const input = withItems([6610]);
    const ad = evaluate(input, {}).sheet.total.ad;
    const r = row(combo(input, ['AA', 'AA', 'AA']).breakdown, 'Sundered Sky')!;
    expect(r.count).toBe(1);
    expect(r.raw).toBeCloseTo(0.6 * ad);
  });
});

describe("Sterak's Gage and Maw of Malmortius", () => {
  it("Sterak's adds 50% base AD and a Lifeline shield of 60% bonus health", () => {
    const e = evaluate(withItems([3053]), { ehp: true });
    // Sterak's is the only bonus AD, so the adaptive shard resolves into AD (× 0.6) too.
    expect(e.sheet.adaptiveAs).toBe('ad');
    expect(bonus(e.sheet, 'ad')).toBeCloseTo(0.5 * e.sheet.base.ad + 0.6 * e.sheet.total.adaptiveForce, 6);
    expect(e.ehp!.shield).toBeCloseTo(0.6 * bonus(e.sheet, 'health'));
    const off = evaluate(withItems([3053], (i) => (i.options['item:3053'] = { lifeline: false })), { ehp: true });
    expect(off.ehp!.shield).toBe(0);
    expect(e.ehp!.ehp).toBeGreaterThan(off.ehp!.ehp);
  });
  it('Maw adds a magic-only shield that toggles off', () => {
    const e = evaluate(withItems([3156]), { ehp: true });
    expect(e.ehp!.magicShield).toBeCloseTo(200 + 1.5 * bonus(e.sheet, 'ad'));
    const off = evaluate(withItems([3156], (i) => (i.options['item:3156'] = { lifeline: false })), { ehp: true });
    expect(off.ehp!.magicShield).toBe(0);
    expect(e.ehp!.ehpMagic).toBeGreaterThan(off.ehp!.ehpMagic);
    expect(e.ehp!.ehpPhysical).toBeCloseTo(off.ehp!.ehpPhysical);
  });
});

describe("Death's Dance", () => {
  it('avoids the damage still stored when you die', () => {
    expect(deathsDanceAvoided(0.3, 0)).toBeCloseTo(0.3);
    expect(deathsDanceAvoided(0.3, 1.5)).toBeCloseTo((0.3 * (4 / 3)) / 1.5);
    expect(deathsDanceAvoided(0.3, 3)).toBeCloseTo(0.2);
    expect(deathsDanceAvoided(0.3, 6)).toBeCloseTo(0.1);
  });
  it('reduces physical and magic damage taken in eHP', () => {
    const def = evaluate(withItems([6333]), { ehp: true }).ehp!;
    const burst = evaluate(withItems([6333], (i) => (i.options['item:6333'] = { killTime: 0 })), { ehp: true }).ehp!;
    // Same armor/MR: taken ratio differs only by the avoided share (melee: 20% at 3 s, 30% burst).
    expect(def.takenPhysical / burst.takenPhysical).toBeCloseTo(0.8 / 0.7);
    expect(def.takenMagic / burst.takenMagic).toBeCloseTo(0.8 / 0.7);
    expect(burst.ehp).toBeGreaterThan(def.ehp);
  });
});

describe('Hullbreaker', () => {
  it('every 5th attack consumes Skipper', () => {
    const input = withItems([3181]);
    const e = evaluate(input, {});
    expect(row(combo(input, ['AA', 'AA', 'AA', 'AA']).breakdown, 'Hullbreaker')).toBeUndefined();
    const r = row(combo(withItems([3181]), ['AA', 'AA', 'AA', 'AA', 'AA']).breakdown, 'Hullbreaker')!;
    expect(r.count).toBe(1);
    expect(r.raw).toBeCloseTo(1.2 * e.sheet.base.ad + 0.05 * e.sheet.total.health);
  });
  it('pre-built stacks proc on the first attack', () => {
    const input = withItems([3181], (i) => (i.options['item:3181'] = { startStacks: 4 }));
    expect(row(combo(input, ['AA']).breakdown, 'Hullbreaker')?.count).toBe(1);
  });
});

describe('Eclipse', () => {
  it('two hits within 2 s deal 8% max health and the shield counts in eHP', () => {
    const input = withItems([6692]);
    const e = evaluate(input, { ehp: true });
    expect(row(combo(input, ['AA']).breakdown, 'Eclipse')).toBeUndefined();
    const r = row(combo(withItems([6692]), ['AA', 'AA']).breakdown, 'Eclipse')!;
    expect(r.raw).toBeCloseTo(0.08 * e.target.maxHealth);
    expect(e.ehp!.shield).toBeCloseTo(150 + 0.4 * bonus(e.sheet, 'ad'));
    const off = evaluate(withItems([6692], (i) => (i.options['item:6692'] = { shield: false })), { ehp: true });
    expect(off.ehp!.shield).toBe(0);
  });
});

describe('Hydra actives', () => {
  it('Ravenous Crescent deals 80% AD as a combo action', () => {
    const input = withItems([3074]);
    const ad = evaluate(input, {}).sheet.total.ad;
    const r = row(combo(input, ['item:3074']).breakdown, 'Ravenous Hydra (Ravenous Crescent)')!;
    expect(r.raw).toBeCloseTo(0.8 * ad);
    expect(r.count).toBe(1);
  });
  it('Profane Hydra and Stridebreaker actives deal damage; Stridebreaker has a 15 s cooldown', () => {
    const profane = withItems([6698]);
    const ad = evaluate(profane, {}).sheet.total.ad;
    expect(row(combo(profane, ['item:6698']).breakdown, 'Profane Hydra (Heretical Cleave)')!.raw).toBeCloseTo(0.8 * ad);
    const stride = withItems([6631]);
    expect(row(combo(stride, ['item:6631']).breakdown, 'Stridebreaker (Breaking Shockwave)')).toBeDefined();
    const itemHaste = evaluate(stride, {}).sheet.total.itemHaste;
    expect(effectiveCooldown(withItems([6631]), 'item:6631')).toBeCloseTo((15 * 100) / (100 + itemHaste), 6);
  });
  it('is used on cooldown in the DPS rotation unless ignored', () => {
    const auto = evaluate(withItems([3074]), { dps: true }).dps!;
    const off = evaluate(withItems([3074], (i) => (i.settings.itemActives = 'off')), { dps: true }).dps!;
    expect(row(auto.breakdown, 'Ravenous Hydra (Ravenous Crescent)')).toBeDefined();
    expect(row(off.breakdown, 'Ravenous Hydra (Ravenous Crescent)')).toBeUndefined();
    expect(auto.dps).toBeGreaterThan(off.dps);
  });
});

describe('Experimental Hexplate', () => {
  it('30 ultimate haste shortens R', () => {
    const input = withItems([3073]);
    const s = evaluate(input, {}).sheet.total;
    expect(s.ultimateHaste).toBe(30);
    const expected = (tahm.abilities.R.cooldown(input.ranks.R) * 100) / (100 + s.abilityHaste + 30);
    expect(effectiveCooldown(input, 'R')).toBeCloseTo(expected, 6);
  });
  it('Overdrive speeds up attacks after R', () => {
    const input = withItems([3073]);
    const sheet = evaluate(input, {}).sheet;
    const res = combo(input, ['AA', 'Q', 'AA', 'R', 'AA', 'AA']);
    const aas = res.timeline.filter((x) => x.action === 'AA').map((x) => x.t);
    const gap = aas[3] - aas[2];
    const buffed = resolveSheet(sheet, [{ stat: 'attackSpeed', op: 'add', value: 50 }]);
    expect(gap).toBeCloseTo(1 / attacksPerSecond(buffed), 6);
    expect(gap).toBeLessThan(1 / attacksPerSecond(sheet));
  });
});

describe('Spear of Shojin', () => {
  it('25 basic ability haste shortens Q', () => {
    const input = withItems([3161]);
    const s = evaluate(input, {}).sheet.total;
    expect(s.basicAbilityHaste).toBe(25);
    const expected = (tahm.abilities.Q.cooldown(input.ranks.Q) * 100) / (100 + s.abilityHaste + 25);
    expect(effectiveCooldown(input, 'Q')).toBeCloseTo(expected, 6);
  });
  it('Focused Will amplifies the next ability hit by 3% per stack', () => {
    const rows = combo(withItems([3161]), ['Q']).breakdown;
    const first = row(rows, 'Q · Tongue Lash')!;
    const second = row(rows, 'Q · An Acquired Taste')!;
    expect(second.total / second.raw / (first.total / first.raw)).toBeCloseTo(1.03);
  });
});

describe("Overlord's Bloodmail and Endless Hunger", () => {
  it('Tyranny converts bonus health; Retribution scales with missing health', () => {
    const full = evaluate(withItems([2501]), {}).sheet;
    const none = evaluate(withItems([]), {}).sheet;
    expect(full.total.ad - none.total.ad).toBeGreaterThan(40 + 0.025 * 550);
    const low = evaluate(withItems([2501], (i) => (i.settings.selfHealthPct = 30)), {}).sheet;
    expect(low.total.ad).toBeCloseTo(full.total.ad * 1.1);
  });
  it('Famine grants ability haste from bonus AD', () => {
    const none = evaluate(withItems([]), {}).sheet.total.abilityHaste;
    const s = evaluate(withItems([2517]), {}).sheet;
    expect(s.total.abilityHaste - none).toBeCloseTo(5 + 0.13 * bonus(s, 'ad'));
  });
});

describe('Voltaic Cyclosword', () => {
  it('the first (charged) attack deals 8% current health', () => {
    const input = withItems([6699]);
    const e = evaluate(input, {});
    const r = row(combo(input, ['AA', 'AA']).breakdown, 'Voltaic Cyclosword')!;
    expect(r.count).toBe(1);
    expect(r.raw).toBeCloseTo(0.08 * e.target.maxHealth);
  });
  it('Galvanize: ability damage consumes the charge', () => {
    const r = row(combo(withItems([6699]), ['Q', 'AA']).breakdown, 'Voltaic Cyclosword')!;
    expect(r.count).toBe(1);
  });
});

describe('Bastionbreaker and Umbral Glaive', () => {
  it('Shaped Charge: bonus true damage on the next ability hit, 20 s cooldown', () => {
    const input = withItems([2520]);
    const lethality = evaluate(input, {}).sheet.total.lethality;
    const r = row(combo(input, ['Q', 'Q']).breakdown, 'Bastionbreaker')!;
    expect(r.count).toBe(1);
    expect(r.total).toBeCloseTo(40 + 1.5 * lethality);
  });
  it('Nightstalker empowers the first attack only when enabled', () => {
    expect(row(combo(withItems([3179]), ['AA']).breakdown, 'Umbral Glaive')).toBeUndefined();
    const input = withItems([3179], (i) => (i.options['item:3179'] = { unseen: true }));
    const lethality = evaluate(input, {}).sheet.total.lethality;
    const r = row(combo(input, ['AA', 'AA']).breakdown, 'Umbral Glaive')!;
    expect(r.count).toBe(1);
    expect(r.total).toBeCloseTo(50 + 1.5 * lethality);
  });
});

describe('fighter items: registration', () => {
  it('modeled and stats-complete items are offered', () => {
    for (const id of [3071, 3078, 6610, 3053, 6333, 3156, 3181, 6692, 3074, 6698, 6631, 3073, 3161, 2501, 2517, 6699, 3179, 2520])
      expect(itemInfo.get(id)?.status, String(id)).toBe('modeled');
    for (const id of [6609, 3142, 6695, 6696, 3814, 3026]) expect(itemInfo.get(id)?.status, String(id)).toBe('stats');
    expect(itemInfo.get(6697)?.status).toBe('modeled'); // Hubris: Eminence is now a setting
  });
});

