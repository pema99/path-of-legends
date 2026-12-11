import { describe, expect, it } from 'vitest';
import { runeTrees } from '../../data';
import { bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import type { CalcInput } from '../../model/types';
import { byLevel } from '../util';
import { isRuneModeled, runeEffect } from './index';

type Row = { source: string; raw: number; total: number; count: number };
const row = (rows: Row[], source: string) => rows.find((r) => r.source === source);

/** Default Tahm Kench input (level 11, no items) with only the given runes. */
function withRunes(...ids: number[]): CalcInput {
  const input = defaultInput();
  input.items = [];
  input.runes = { ...input.runes, keystone: ids[0], primary: ids.slice(1), secondary: [], shards: [] };
  return input;
}

const combo = (input: CalcInput, actions: CalcInput['scenario']['combo']) => {
  input.scenario.combo = actions;
  return evaluate(input, { combo: true });
};

describe('runes', () => {
  const allIds = runeTrees.flatMap((t) => t.slots.flat().map((r) => r.id));

  it('every rune in the rune trees has a behavior', () => {
    const missing = runeTrees.flatMap((t) => t.slots.flat().filter((r) => !isRuneModeled(r.id)).map((r) => r.name));
    expect(missing).toEqual([]);
    for (const id of allIds) {
      const e = runeEffect(id);
      expect(!!(e.notes?.length || e.modifiers || e.hooks || e.defense), e.name).toBe(true);
    }
  });

  it('every rune evaluates to finite metrics in both damage models', () => {
    for (const id of allIds) {
      const input = withRunes(id);
      for (const mode of ['sim', 'expr'] as const) {
        const e = evaluate(input, { combo: true, dps: true, ehp: true, mode });
        expect(Number.isFinite(e.combo!.total), `${id} ${mode} combo`).toBe(true);
        expect(Number.isFinite(e.dps!.dps), `${id} ${mode} dps`).toBe(true);
        expect(Number.isFinite(e.ehp!.ehp), `${id} ehp`).toBe(true);
      }
    }
  });

  it('Electrocute: strikes on the 3rd distinct hit within 3 s; one ability cast is one stack', () => {
    const input = withRunes(8112);
    // Q deals two instances (Tongue Lash + passive): one stack.
    expect(row(combo(input, ['Q', 'AA']).combo!.breakdown, 'Electrocute')).toBeUndefined();
    expect(row(combo(input, ['AA', 'Q']).combo!.breakdown, 'Electrocute')).toBeUndefined();
    const e = combo(input, ['AA', 'Q', 'AA']);
    const r = row(e.combo!.breakdown, 'Electrocute')!;
    expect(r.count).toBe(1);
    expect(r.raw).toBeCloseTo(60 + 10 * 11 + 0.1 * bonus(e.sheet, 'ad') + 0.05 * e.sheet.total.ap, 6);
    // 20 s cooldown in the long run.
    const dps = evaluate(input, { dps: true }).dps!;
    const d = row(dps.breakdown, 'Electrocute')!;
    expect(d.count / dps.duration).toBeLessThanOrEqual(1 / 20 + 1e-3);
    expect(d.count / dps.duration).toBeGreaterThan(1 / 25);
  });

  it('Hail of Blades: 3 empowered attacks with true damage and faster attacks', () => {
    const attacks = ['AA', 'AA', 'AA', 'AA'] as const;
    const off = combo(withRunes(8126), [...attacks]); // Cheap Shot never procs: no CC
    const on = combo(withRunes(9923), [...attacks]);
    const r = row(on.combo!.breakdown, 'Hail of Blades')!;
    expect(r.count).toBe(3);
    const per = byLevel(2, 20, 11) + 0.12 * bonus(on.sheet, 'ad') + 0.1 * on.sheet.total.ap;
    expect(r.raw).toBeCloseTo(3 * per, 6);
    expect(r.total).toBeCloseTo(r.raw, 6); // true damage
    const times = (e: typeof on) => e.combo!.timeline.map((x) => x.t);
    const tOn = times(on);
    const tOff = times(off);
    // Attack 3 starts sooner (the buff is up once the triggering attack landed).
    expect(tOn[2] - tOn[1]).toBeLessThan(tOff[2] - tOff[1] - 0.1);
    expect(evaluate(withRunes(9923), { dps: true }).dps!.dps).toBeGreaterThan(evaluate(withRunes(8126), { dps: true }).dps!.dps);
  });

  it('Dark Harvest: below 50% health only; damage scales with souls', () => {
    const input = withRunes(8128);
    expect(row(combo(input, ['AA']).combo!.breakdown, 'Dark Harvest')).toBeUndefined();
    input.enemy.startHealthPct = 40;
    const e0 = combo(input, ['AA', 'AA']);
    const r0 = row(e0.combo!.breakdown, 'Dark Harvest')!;
    expect(r0.count).toBe(1); // 35 s cooldown
    expect(r0.raw).toBeCloseTo(30 + 11 * 10 + 0.1 * bonus(e0.sheet, 'ad') + 0.05 * e0.sheet.total.ap, 6);
    input.options['rune:8128'] = { souls: 30 };
    const r1 = row(combo(input, ['AA', 'AA']).combo!.breakdown, 'Dark Harvest')!;
    expect(r1.raw - r0.raw).toBeCloseTo(11 * 20, 6);
  });

  it('Cheap Shot: true damage only against an already impaired target', () => {
    const input = withRunes(8126);
    expect(row(combo(input, ['AA', 'AA']).combo!.breakdown, 'Cheap Shot')).toBeUndefined();
    // Q slows after dealing its damage; the next auto triggers Cheap Shot.
    const r = row(combo(input, ['Q', 'AA']).combo!.breakdown, 'Cheap Shot')!;
    expect(r.count).toBe(1);
    expect(r.total).toBeCloseTo(byLevel(10, 45, 11), 6);
  });

  it('Lethal Tempo: stacks attack speed, bolts at 6 stacks', () => {
    const input = withRunes(8008);
    const e = combo(input, ['AA', 'AA', 'AA', 'AA', 'AA', 'AA', 'AA']);
    const r = row(e.combo!.breakdown, 'Lethal Tempo')!;
    expect(r.count).toBe(2);
    // Each bolt: base × (1 + bonus AS); bonus AS includes the 36% from 6 stacks.
    const as = e.sheet.total.attackSpeed + 36;
    expect(r.raw).toBeCloseTo(2 * byLevel(9, 30, 11) * (1 + as / 100), 6);
    const t = e.combo!.timeline.map((x) => x.t);
    expect(t[6] - t[5]).toBeLessThan(t[1] - t[0]);
  });

  it('Summon Aery: pounces 0.45 s after damage, then is away ~2.45 s', () => {
    const input = withRunes(8214);
    const e = combo(input, ['AA', 'AA']);
    const r = row(e.combo!.breakdown, 'Summon Aery')!;
    expect(r.count).toBe(1);
    expect(r.raw).toBeCloseTo(byLevel(10, 50, 11) + 0.1 * bonus(e.sheet, 'ad') + 0.05 * e.sheet.total.ap, 6);
  });

  it('Deathfire Touch: burn ticks every 0.5 s for 4 s, +75% after 3 s', () => {
    const input = withRunes(8992);
    const e = combo(input, ['Q']);
    const r = row(e.combo!.breakdown, 'Deathfire Touch')!;
    expect(r.count).toBe(8);
    const per = byLevel(1.5, 6, 11) + 0.035 * bonus(e.sheet, 'ad') + 0.0125 * e.sheet.total.ap;
    expect(r.raw).toBeCloseTo((5 + 3 * 1.75) * per, 6);
  });

  it('Axiom Arcanist: +12% ultimate damage', () => {
    const actions = ['AA', 'Q', 'AA', 'R'] as CalcInput['scenario']['combo'];
    const off = row(combo(withRunes(8126), actions).combo!.breakdown, 'R · Regurgitate')!;
    const on = row(combo(withRunes(8224), actions).combo!.breakdown, 'R · Regurgitate')!;
    expect(on.total / off.total).toBeCloseTo(1.12, 9);
  });

  it('First Strike: 7% bonus true damage during the first 3 s', () => {
    const input = withRunes(8369);
    const e = combo(input, ['AA']);
    const rows = e.combo!.breakdown;
    const fs = row(rows, 'First Strike')!;
    const others = rows.filter((x) => x.source !== 'First Strike').reduce((s, x) => s + x.total, 0);
    expect(fs.total).toBeCloseTo(0.07 * others, 6);
    input.options['rune:8369'] = { strikeFirst: false };
    expect(row(combo(input, ['AA']).combo!.breakdown, 'First Strike')).toBeUndefined();
  });

  it('Sudden Impact: by default only after a simulated dash/blink (Abyssal Dive)', () => {
    const input = withRunes(8143);
    // No dash in the combo: no proc.
    expect(row(combo(input, ['AA', 'AA']).combo!.breakdown, 'Sudden Impact')).toBeUndefined();
    // W blinks, so the damage that follows (W's own hit) triggers it once.
    const r = row(combo(input, ['W', 'AA']).combo!.breakdown, 'Sudden Impact')!;
    expect(r.count).toBe(1);
    expect(r.total).toBeCloseTo(byLevel(20, 80, 11), 6);
  });

  it('Sudden Impact: opener mode procs once without a dash; never mode disables it', () => {
    const input = withRunes(8143);
    input.options['rune:8143'] = { trigger: 'opener' };
    expect(row(combo(input, ['AA', 'AA']).combo!.breakdown, 'Sudden Impact')!.count).toBe(1);
    input.options['rune:8143'] = { trigger: 'never' };
    expect(row(combo(input, ['W', 'AA']).combo!.breakdown, 'Sudden Impact')).toBeUndefined();
  });

  it('Bone Plating and Guardian add to eHP', () => {
    const base = evaluate(withRunes(8126), { ehp: true }).ehp!;
    const bone = evaluate(withRunes(8126, 8473), { ehp: true }).ehp!;
    expect(bone.shield - base.shield).toBeCloseTo(3 * byLevel(30, 60, 11), 6);
    expect(bone.ehp).toBeGreaterThan(base.ehp);
    const g = evaluate(withRunes(8465), { ehp: true });
    expect(g.ehp!.shield - base.shield).toBeCloseTo(byLevel(40, 150, 11) + 0.2 * g.sheet.total.ap + 0.06 * bonus(g.sheet, 'health'), 6);
    const off = withRunes(8126, 8473);
    off.options['rune:8473'] = { inEhp: false };
    expect(evaluate(off, { ehp: true }).ehp!.ehp).toBeCloseTo(base.ehp, 6);
  });

  it('Unflinching: +10 armor and MR in eHP when enabled', () => {
    const input = withRunes(8242);
    const off = evaluate(input, { ehp: true }).ehp!;
    input.options['rune:8242'] = { activeInEhp: true };
    const on = evaluate(input, { ehp: true }).ehp!;
    expect(on.armor - off.armor).toBe(10);
    expect(on.mr - off.mr).toBe(10);
  });

  it('stack options: Ultimate Hunter and Legend: Bloodline', () => {
    const uh = withRunes(8106);
    expect(evaluate(uh, {}).sheet.total.ultimateHaste).toBe(31);
    uh.options['rune:8106'] = { stacks: 0 };
    expect(evaluate(uh, {}).sheet.total.ultimateHaste).toBe(6);

    const base = evaluate(withRunes(8126), {}).sheet;
    const lb = evaluate(withRunes(9103), {}).sheet;
    expect(lb.total.health - base.total.health).toBeCloseTo(85, 6);
    expect(lb.total.lifeSteal - base.total.lifeSteal).toBeCloseTo(6.75, 6);
  });
});

describe('runes: once per cast instance (audit)', () => {
  const asChampion = async (key: string, ids: number[]) => {
    const { kits } = await import('../champions');
    const { autoRanks } = await import('../../model/ranks');
    const kit = kits[key];
    const input = withRunes(...ids);
    return { ...input, champion: key, ranks: autoRanks(11, kit.defaultMaxOrder, kit) };
  };

  it("Electrocute: Ahri's Q (out and back) plus one attack is two stacks, not three", async () => {
    const input = await asChampion('Ahri', [8112]);
    expect(row(combo(input, ['Q', 'AA']).combo!.breakdown, 'Electrocute')).toBeUndefined();
    expect(row(combo(input, ['Q', 'AA', 'W']).combo!.breakdown, 'Electrocute')!.count).toBe(1);
  });

  it("Electrocute: one cast's many ticks are one stack (Amumu's Despair alone never procs it)", async () => {
    const input = await asChampion('Amumu', [8112]);
    input.settings = { ...input.settings, dotTail: true };
    expect(row(combo(input, ['W']).combo!.breakdown, 'Electrocute')).toBeUndefined();
  });

  it('Cheap Shot triggers on a root', async () => {
    const input = await asChampion('Morgana', [8126]);
    // The first attack lands before Dark Binding's projectile; the second hits the rooted target.
    expect(row(combo(input, ['Q', 'AA', 'AA']).combo!.breakdown, 'Cheap Shot')).toBeDefined();
  });

  it('Arcane Comet does not hit a devoured target', () => {
    const input = withRunes(8229);
    input.options = { 'kit:TahmKench': { regurgitate: '3' } };
    // AA, AA, Q (stun, enables Devour), R: Comet from Q lands 0.8 s later while the target is in the belly.
    const ev = combo(input, ['AA', 'AA', 'Q', 'R']);
    const comet = row(ev.combo!.breakdown, 'Arcane Comet');
    expect(comet).toBeUndefined();
  });
});
