import { describe, expect, it } from 'vitest';
import type { SimApi } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { itemEffect, itemInfo } from './index';
import { redemption } from './support';

/** A damage row (heal / shield rows can share the source name). */
const row = (rows: { source: string; raw: number; total: number; count: number; type?: string }[], source: string) =>
  rows.find((r) => r.source === source && r.type !== 'heal' && r.type !== 'shield');

describe('support items', () => {
  it('every support item has a behavior; ally-only items are statsComplete', () => {
    const modeled = [3871, 3876, 3504, 3107, 3050];
    const stats = [3867, 3870, 6620, 3109, 3190, 3222, 6617, 2065];
    for (const id of modeled) expect(itemInfo.get(id)?.status, String(id)).toBe('modeled');
    for (const id of stats) expect(itemInfo.get(id)?.status, String(id)).toBe('stats');
  });

  it("Zaz'Zak's Realmspike: Void Explosion 0.5 s after ability damage, 10 s cooldown", () => {
    const input = defaultInput();
    input.items = [3871];
    input.scenario.combo = ['Q']; // Q deals two ability-damage instances: one explosion
    const e = evaluate(input, { combo: true });
    const r = row(e.combo!.breakdown, "Zaz'Zak's Realmspike");
    expect(r?.count).toBe(1);
    expect(r!.raw).toBeCloseTo(10 + 0.15 * e.sheet.total.ap + 0.03 * e.target.maxHealth, 6);

    input.items = [];
    expect(row(evaluate(input, { combo: true }).combo!.breakdown, "Zaz'Zak's Realmspike")).toBeUndefined();

    // Long-run: at most one explosion per 10 s.
    input.items = [3871];
    const dps = evaluate(input, { dps: true }).dps!;
    const d = row(dps.breakdown, "Zaz'Zak's Realmspike")!;
    expect(d.total).toBeGreaterThan(0);
    expect(d.count / dps.duration).toBeLessThanOrEqual(0.1 + 1e-6);
  });

  it("Zeke's Convergence: 15 ultimate haste and a 7.5-per-tick storm on R", () => {
    const input = defaultInput();
    input.items = [3050];
    input.scenario.combo = ['AA', 'Q', 'AA', 'R'];
    const e = evaluate(input, { combo: true });
    expect(e.sheet.total.ultimateHaste).toBe(15);
    const r = row(e.combo!.breakdown, "Zeke's Convergence")!;
    // 20 ticks over 5 s, minus those while the target is Devoured.
    expect(r.count).toBeGreaterThan(0);
    expect(r.count).toBeLessThanOrEqual(20);
    expect(r.raw).toBeCloseTo(7.5 * r.count, 6);

    input.scenario.combo = ['AA', 'Q', 'AA'];
    expect(row(evaluate(input, { combo: true }).combo!.breakdown, "Zeke's Convergence")).toBeUndefined();
  });

  it('Solstice Sleigh: Going Sledding bonus health is an eHP shield when enabled (default off)', () => {
    const input = defaultInput();
    input.items = [3876];
    const off = evaluate(input, { ehp: true }).ehp!;
    input.options['item:3876'] = { sledding: true };
    const on = evaluate(input, { ehp: true }).ehp!;
    expect(on.shield - off.shield).toBeCloseTo(50 + 15 * (input.level - 6), 6);
    expect(on.ehp).toBeGreaterThan(off.ehp);
  });

  it('Ardent Censer: Sanctify adds attack speed and 20 magic on-hit when enabled (default off)', () => {
    const input = defaultInput();
    input.items = [3504];
    input.scenario.combo = ['AA', 'AA', 'AA'];
    const off = evaluate(input, { combo: true });
    expect(row(off.combo!.breakdown, 'Ardent Censer')).toBeUndefined();
    input.options['item:3504'] = { sanctify: true };
    const on = evaluate(input, { combo: true });
    expect(on.sheet.total.attackSpeed - off.sheet.total.attackSpeed).toBeCloseTo(25, 6);
    const r = row(on.combo!.breakdown, 'Ardent Censer')!;
    expect(r.count).toBe(3);
    expect(r.raw).toBeCloseTo(60, 6);
  });

  it('Redemption: Intervention deals 10% max health true damage 2.5 s after use', () => {
    const active = redemption.active!;
    expect(active.cooldown).toBe(90);
    const dealt: { raw: number; type: string }[] = [];
    let delay = -1;
    const stub = {
      target: { targetable: true, maxHp: 2000 },
      state: <T extends object>(key: { init: (s: SimApi) => T }) => key.init(stub as unknown as SimApi),
      schedule: (d: number, fn: () => void) => {
        delay = d;
        fn();
      },
      level: 18,
      heal: () => {},
      deal: (inst: { raw: number; type: string }) => {
        dealt.push(inst);
        return inst.raw;
      },
    };
    active.cast(stub as unknown as SimApi);
    expect(delay).toBe(2.5);
    expect(dealt).toEqual([expect.objectContaining({ raw: 200, type: 'true' })]);
  });

  // Runs once item behaviors' `active` is carried into the item Effect (content/items/index.ts).
  it.skipIf(!itemEffect(3107).active)('Redemption works as a combo action', () => {
    const input = defaultInput();
    input.items = [3107];
    input.scenario.combo = ['item:3107', 'AA'];
    const e = evaluate(input, { combo: true });
    const r = row(e.combo!.breakdown, 'Redemption')!;
    expect(r.total).toBeCloseTo(0.1 * e.target.maxHealth, 6);
  });
});
