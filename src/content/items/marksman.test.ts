import { describe, expect, it } from 'vitest';
import { attacksPerSecond, type ActionId } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';

/** Tahm Kench (melee) at level 11 against Darius, with the given items. */
function setup(items: number[], combo: ActionId[]): CalcInput {
  const input = defaultInput();
  input.items = items;
  input.scenario.combo = combo;
  return input;
}
const aas = (n: number): ActionId[] => new Array<ActionId>(n).fill('AA');
const combo = (input: CalcInput) => evaluate(input, { combo: true });
const row = (input: CalcInput, source: string) => combo(input).combo!.breakdown.find((r) => r.source === source);
const physMult = (armor: number) => 100 / (100 + armor);

describe('marksman items', () => {
  it("Blade of the Ruined King deals 9% (melee) of the target's current health, post-mitigation", () => {
    const input = setup([3153], ['AA']);
    const e = combo(input);
    const r = e.combo!.breakdown.find((x) => x.source === 'Blade of the Ruined King')!;
    expect(r.raw).toBeCloseTo(0.09 * e.target.maxHealth);
    expect(r.total).toBeCloseTo(0.09 * e.target.maxHealth * physMult(e.target.armor));
  });

  it('Kraken Slayer procs every third attack, up to +75% against a target at 0 health', () => {
    expect(row(setup([6672], aas(2)), 'Kraken Slayer')).toBeUndefined();
    expect(row(setup([6672], aas(8)), 'Kraken Slayer')!.count).toBe(2);
    const input = setup([6672], aas(3));
    input.enemy.startHealthPct = 0;
    // Level 11: 150 + 5 × (11 − 8) = 165, × 1.75 at full missing health.
    expect(row(input, 'Kraken Slayer')!.raw).toBeCloseTo(165 * 1.75);
  });

  it("Guinsoo's Rageblade ramps attack speed and triggers a Phantom Hit on the 7th attack", () => {
    const input = setup([3124, 3115], aas(7));
    const e = combo(input);
    const wrath = e.combo!.breakdown.find((r) => r.source === "Guinsoo's Rageblade")!;
    expect(wrath.count).toBe(8);
    expect(wrath.raw).toBeCloseTo(8 * 30);
    // Non-proc on-hits from other items are repeated too.
    expect(e.combo!.breakdown.find((r) => r.source === "Nashor's Tooth")!.count).toBe(8);
    // Attack speed stacks shorten the gaps between attacks.
    const times = e.combo!.timeline.filter((a) => a.action === 'AA').map((a) => a.t);
    expect(times[6] - times[5]).toBeLessThan(times[2] - times[1]);
    // 6 attacks: no Phantom Hit yet.
    expect(row(setup([3124], aas(6)), "Guinsoo's Rageblade")!.count).toBe(6);
  });

  it('Phantom Hit grants a Kraken Slayer stack', () => {
    expect(row(setup([6672, 3124], aas(8)), 'Kraken Slayer')!.count).toBe(3);
  });

  it('Terminus Dark stacks give 30% penetration, multiplicative with other % penetration', () => {
    // Damage of the 7th attack alone (after 3 Dark stacks), by source.
    const marginal = (items: number[], source: string) => {
      const a = combo(setup(items, aas(7)));
      const b = combo(setup(items, aas(6)));
      const total = (x: typeof a) => x.combo!.breakdown.find((r) => r.source === source)!.total;
      return { dmg: total(a) - total(b), sheet: a.sheet, target: a.target };
    };
    const t = marginal([3302], 'Basic Attack');
    expect(t.dmg).toBeCloseTo(t.sheet.total.ad * physMult(t.target.armor * 0.7));
    // Shadow (magic) with Void Staff's 40% magic penetration: 1 − 0.6 × 0.7, not 70%.
    const v = marginal([3302, 3135], 'Terminus');
    const shadow = 30 + 0.1 * (v.sheet.total.ad - v.sheet.base.ad) + 0.1 * v.sheet.total.ap;
    expect(v.dmg).toBeCloseTo(shadow * physMult(v.target.mr * 0.6 * 0.7));
  });

  it('Terminus Light stacks count in eHP and toggle off', () => {
    const input = setup([3302], []);
    const on = evaluate(input, { ehp: true }).ehp!;
    input.options['item:3302'] = { lightStacks: false };
    const off = evaluate(input, { ehp: true }).ehp!;
    expect(on.armor - off.armor).toBeCloseTo(21); // 7 per stack at level 11
    expect(on.mr - off.mr).toBeCloseTo(21);
    expect(on.ehp).toBeGreaterThan(off.ehp);
  });

  it('Energized items proc on the first attack and recharge (Statikk Shiv: 15 stacks per attack)', () => {
    const e = combo(setup([3087, 3094], aas(8)));
    const shiv = e.combo!.breakdown.find((r) => r.source === 'Statikk Shiv')!;
    expect(shiv.count).toBe(2);
    expect(shiv.raw).toBeCloseTo(120);
    expect(e.combo!.breakdown.find((r) => r.source === 'Rapid Firecannon')!.count).toBe(2);
  });

  it("Lord Dominik's Regards amplifies damage by 1% per 100 bonus health", () => {
    const ratio = (bonusHealth: number) => {
      const input = setup([3036], ['AA']);
      input.enemy.bonusHealth = bonusHealth;
      const r = row(input, 'Basic Attack')!;
      return r.total / r.raw;
    };
    expect(ratio(1000) / ratio(0)).toBeCloseTo(1.1);
    expect(ratio(3000) / ratio(0)).toBeCloseTo(1.15);
  });

  it('Hexoptics C44 amplifies basic damage by distance (melee capped at 175 units)', () => {
    const ratio = (items: number[]) => {
      const r = row(setup(items, ['AA']), 'Basic Attack')!;
      return r.total / r.raw;
    };
    expect(ratio([2523]) / ratio([3031])).toBeCloseTo(1.035);
  });

  it('Navori Flickerblade reduces remaining basic ability cooldowns by 15% per attack', () => {
    const qTimes = (items: number[]) => {
      const e = combo(setup(items, ['Q', 'AA', 'Q']));
      return { tl: e.combo!.timeline, aps: attacksPerSecond(e.sheet) };
    };
    const base = qTimes([3046]); // same haste, no Transcendence
    const cd = base.tl[2].t - base.tl[0].t;
    const nav = qTimes([6675]);
    const land = nav.tl[1].t + 0.25 / nav.aps; // default windup fraction
    expect(nav.tl[2].action).toBe('Q');
    expect(nav.tl[2].t).toBeCloseTo(land + 0.85 * (cd - land));
  });

  it("Yun Tal Wildarrows keeps stacking crit chance during the fight", () => {
    const input = setup([3032], aas(10));
    input.options['item:3032'] = { critGained: 0 };
    const e = combo(input);
    const basic = e.combo!.breakdown.find((r) => r.source === 'Basic Attack')!;
    // Attack k sees 0.4% × (k − 1) crit chance from the attacks before it.
    let expected = 0;
    for (let k = 1; k <= 10; k++) expected += e.sheet.total.ad * (1 + (0.004 * (k - 1)) * 1); // crit bonus 100% (200% base)
    expect(basic.raw).toBeCloseTo(expected);
    expect(evaluate(setup([3032], []), {}).sheet.total.critChance).toBeCloseTo(25);
  });

  it('Fiendhunter Bolts empowers the 3 attacks after R with expected crit damage', () => {
    const input = setup([2512], ['AA', 'Q', 'AA', 'R', ...aas(5)]);
    const e = combo(input);
    expect(e.sheet.total.ultimateHaste).toBe(30);
    const crit = e.combo!.breakdown.find((r) => r.source === 'Fiendhunter Bolts (crit)')!;
    const trueDmg = e.combo!.breakdown.find((r) => r.source === 'Fiendhunter Bolts')!;
    const ad = e.sheet.total.ad;
    expect(crit.count).toBe(3);
    // 75% of attacks would not crit (25% crit chance); each is forced to 80% of 200% total crit damage.
    expect(crit.raw).toBeCloseTo(3 * ad * 0.75 * (0.8 * 2 - 1));
    expect(trueDmg.total).toBeCloseTo(3 * 0.15 * 0.25 * ad * 2);
  });

  it('Essence Reaver Spellblade: 125% base AD + 0.5 per 1% crit chance', () => {
    const e = combo(setup([3508], ['Q', 'AA']));
    const r = e.combo!.breakdown.find((x) => x.source === 'Essence Reaver')!;
    expect(r.raw).toBeCloseTo(1.25 * e.sheet.base.ad + 0.5 * 25);
  });

  it('Lifeline and Ichorshield count toward eHP and toggle off', () => {
    const shield = (items: number[], options: CalcInput['options'] = {}) => {
      const input = setup(items, []);
      input.options = options;
      return evaluate(input, { ehp: true }).ehp!.shield;
    };
    expect(shield([6673])).toBeCloseTo(400 + 30 * 3); // melee, level 11
    expect(shield([6673], { 'item:6673': { lifeline: false } })).toBe(0);
    expect(shield([3072])).toBeCloseTo(165 + 15 * 3);
    expect(shield([3072], { 'item:3072': { ichorshield: false } })).toBe(0);
  });

  it('runs a steady-state DPS simulation with every on-hit item together', () => {
    const input = setup([3153, 6672, 3124, 3302, 3091, 3087], []);
    input.scenario.priority = ['AA'];
    const dps = evaluate(input, { dps: true }).dps!;
    expect(dps.dps).toBeGreaterThan(0);
    expect(dps.breakdown.find((r) => r.source === 'Kraken Slayer')).toBeDefined();
  });
});

describe('Energized (audit)', () => {
  it('several strikes at the same moment spend one charge, not one each (Renekton W)', async () => {
    const { kits } = await import('../champions');
    const { autoRanks } = await import('../../model/ranks');
    const kit = kits.Renekton;
    const input = defaultInput();
    Object.assign(input, { champion: 'Renekton', items: [3095], ranks: autoRanks(11, kit.defaultMaxOrder, kit) });
    input.options = { 'kit:Renekton': { startFury: 100 } };
    input.scenario.combo = ['W'];
    const r = evaluate(input, { combo: true }).combo!.breakdown.find((b) => b.source === 'Stormrazor');
    expect(r?.count ?? 0).toBeLessThanOrEqual(1);
  });

  it("Galvanize spends the charge on every Energized item's effect", () => {
    const input = defaultInput();
    input.items = [6699, 3087]; // Voltaic Cyclosword + Statikk Shiv, charged at fight start
    input.scenario.combo = ['Q'];
    const rows = evaluate(input, { combo: true }).combo!.breakdown;
    expect(rows.find((b) => b.source === 'Voltaic Cyclosword')?.count).toBe(1);
    expect(rows.find((b) => b.source === 'Statikk Shiv')?.count).toBe(1);
  });
});
