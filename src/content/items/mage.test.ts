import { describe, expect, it } from "vitest";
import { bonus, type ActionId } from "../../engine/types";
import { defaultInput } from "../../model/defaults";
import { evaluate } from "../../model/evaluate";
import type { CalcInput } from "../../model/types";
import { byLevel } from "../util";

const input = (items: number[], patch: (i: CalcInput) => void = () => {}) => {
  const i = defaultInput();
  i.items = items;
  patch(i);
  return i;
};
const combo = (i: CalcInput, actions: ActionId[]) => {
  i.scenario.combo = actions;
  return evaluate(i, { combo: true }).combo!;
};
const row = (
  r: {
    breakdown: { source: string; raw: number; total: number; count: number }[];
  },
  source: string,
) => r.breakdown.find((b) => b.source === source);
const castTimes = (
  r: { timeline: { t: number; action: string }[] },
  action: string,
) => r.timeline.filter((e) => e.action === action).map((e) => e.t);

describe("Manaflow items", () => {
  it("Archangel's Staff: AP from bonus mana, 2% once transformed into Seraph's", () => {
    const raw = evaluate(
      input([3003], (i) => (i.options["item:3003"] = { manaflow: 0 })),
      {},
    ).sheet;
    const seraph = evaluate(input([3003]), {}).sheet;
    expect(seraph.total.mana - raw.total.mana).toBeCloseTo(400);
    const awe = (s: typeof raw, r: number) => s.total.ap - r * bonus(s, "mana");
    // Same AP apart from Awe.
    expect(awe(seraph, 0.02)).toBeCloseTo(awe(raw, 0.01));
    // Awe is a conversion before Rabadon's multiplier.
    const withCap = evaluate(input([3003, 3089]), {}).sheet;
    expect(withCap.total.ap).toBeCloseTo((seraph.total.ap + 130) * 1.3);
  });

  it("Seraph's Lifeline shield counts toward eHP", () => {
    const on = evaluate(input([3003]), { ehp: true }).ehp!.ehp;
    const off = evaluate(
      input([3003], (i) => (i.options["item:3003"] = { lifeline: false })),
      { ehp: true },
    ).ehp!.ehp;
    expect(on).toBeGreaterThan(off);
  });

  it("Winter's Approach: health from bonus mana", () => {
    // Without Overgrowth, which would also scale the converted health.
    const noOvergrowth = (i: CalcInput) =>
      (i.runes.primary = i.runes.primary.filter((r) => r !== 8451));
    const raw = evaluate(
      input([3119], (i) => {
        noOvergrowth(i);
        i.options["item:3119"] = { manaflow: 0 };
      }),
      {},
    ).sheet;
    const fimbul = evaluate(input([3119], noOvergrowth), {}).sheet;
    expect(fimbul.total.mana - raw.total.mana).toBeCloseTo(500);
    expect(fimbul.total.health - raw.total.health).toBeCloseTo(0.15 * 500, 0);
  });

  it("Rod of Ages stacks and Dawncore AP from mana regen", () => {
    const none = evaluate(
      input([6657], (i) => (i.options["item:6657"] = { stacks: 0 })),
      {},
    ).sheet;
    const full = evaluate(input([6657]), {}).sheet;
    expect(full.total.ap - none.total.ap).toBeCloseTo(30);
    expect(full.total.mana - none.total.mana).toBeCloseTo(300);
    const dawn = evaluate(input([6621, 6657]), {}).sheet;
    expect(dawn.total.ap - full.total.ap).toBeCloseTo(45 + 15);
  });
});

describe("mage damage passives", () => {
  it("Luden's Echo: one proc of 150 (+10% AP) on the target", () => {
    const i = input([6655]);
    const r = combo(i, ["Q"]);
    const ap = evaluate(i, {}).sheet.total.ap;
    const l = row(r, "Luden's Echo")!;
    expect(l.count).toBe(6);
    expect(l.raw).toBeCloseTo(150 + 0.1 * ap);
    // Recharges after 12 s: a second Q right away doesn't proc again.
    expect(row(combo(i, ["Q", "Q"]), "Luden's Echo")!.count).toBe(6);
  });

  it("Malignance: ultimate haste shortens R; Hatefog burns after R damage", () => {
    const i = input([3118, 3089]);
    const ev = evaluate(i, {});
    const r = combo(i, ["AA", "Q", "AA", "R"]);
    const h = row(r, "Malignance · Hatefog")!;
    expect(h.count).toBe(12);
    expect(h.raw).toBeCloseTo(12 * (15 + 0.0125 * ev.sheet.total.ap));
    expect(ev.sheet.total.ultimateHaste).toBe(20);
    // R in the DPS rotation: casts at most every hasted cooldown, and more often than without Malignance.
    const cd =
      (ev.kit.abilities.R.cooldown(i.ranks.R) * 100) /
      (100 + ev.sheet.total.abilityHaste + 20);
    const dps = evaluate(i, { dps: true }).dps!;
    const rs = castTimes(dps, "R");
    for (let k = 1; k < rs.length; k++)
      expect(rs[k] - rs[k - 1]).toBeGreaterThanOrEqual(cd - 1e-6);
    expect(Math.min(...rs.slice(1).map((t, k) => t - rs[k]))).toBeLessThan(
      cd + 2,
    );
  });

  it("Shadowflame: magic damage crits for 120% below 40% health", () => {
    const q = (pct: number) =>
      row(
        combo(
          input([4645], (i) => (i.enemy.startHealthPct = pct)),
          ["Q"],
        ),
        "Q · Tongue Lash",
      )!.total;
    expect(q(30) / q(100)).toBeCloseTo(1.2);
  });

  it("Blackfire Torch: 6 burn ticks; +4% AP adds to Rabadon's", () => {
    const i = input([2503, 3089]);
    const ap = evaluate(i, {}).sheet.total.ap;
    const b = row(combo(i, ["Q"]), "Blackfire Torch")!;
    expect(b.count).toBe(6);
    const apBurning = (ap / 1.3) * (1.3 + 0.04);
    expect(b.raw).toBeCloseTo(6 * (10 + 0.01 * apBurning));
  });

  it("Horizon Focus: +10% damage after a distant ability hit", () => {
    const q = (hypershot?: string) =>
      row(
        combo(
          input(
            [4628],
            (i) => hypershot && (i.options["item:4628"] = { hypershot }),
          ),
          ["Q"],
        ),
        "Q · Tongue Lash",
      )!.total;
    expect(q("always") / q("never")).toBeCloseTo(1.1);
    // Default "always for ranged champions": Tahm is melee, so no bonus.
    expect(q() / q("never")).toBeCloseTo(1);
  });

  it("Stormsurge: Squall after 25% max health in 2.5 s", () => {
    const i = input([4646, 3089, 3118]);
    const r = combo(i, ["AA", "Q", "AA", "R", "W", "AA"]);
    const ap = evaluate(i, {}).sheet.total.ap;
    const s = row(r, "Stormsurge · Squall")!;
    expect(s.count).toBe(1);
    expect(s.raw).toBeCloseTo(125 + 0.1 * ap);
    // A lone auto attack is far from 25% of max health.
    expect(
      row(combo(input([4646]), ["AA"]), "Stormsurge · Squall"),
    ).toBeUndefined();
  });
});

describe("Spellblade", () => {
  it("Lich Bane fires on the attack after a cast", () => {
    const i = input([3100]);
    const s = evaluate(i, {}).sheet;
    const lb = row(combo(i, ["Q", "AA"]), "Lich Bane")!;
    expect(lb.count).toBe(1);
    expect(lb.raw).toBeCloseTo(0.75 * s.base.ad + 0.45 * s.total.ap);
    expect(row(combo(i, ["AA"]), "Lich Bane")).toBeUndefined();
  });

  it("Dusk and Dawn re-applies on-hit damage", () => {
    const i = input([2510]);
    const r = combo(i, ["Q", "AA"]);
    expect(row(r, "Dusk and Dawn")!.count).toBe(1);
    expect(row(r, "Passive · on-hit")!.count).toBe(2);
    expect(row(combo(i, ["AA"]), "Passive · on-hit")!.count).toBe(1);
  });
});

describe("mage actives", () => {
  it("Hextech Gunblade: Lightning Bolt as a combo action and in the DPS rotation", () => {
    const i = input([3146]);
    const ap = evaluate(i, {}).sheet.total.ap;
    const g = row(combo(i, ["item:3146"]), "Hextech Gunblade")!;
    expect(g.raw).toBeCloseTo(byLevel(175, 253, i.level) + 0.3 * ap);
    expect(
      row(evaluate(i, { dps: true }).dps!, "Hextech Gunblade"),
    ).toBeDefined();
    i.settings.itemActives = "off";
    expect(
      row(evaluate(i, { dps: true }).dps!, "Hextech Gunblade"),
    ).toBeUndefined();
  });

  it("Hextech Rocketbelt: Supersonic damage", () => {
    const i = input([3152]);
    const ap = evaluate(i, {}).sheet.total.ap;
    expect(row(combo(i, ["item:3152"]), "Hextech Rocketbelt")!.raw).toBeCloseTo(
      135 + 0.15 * ap,
    );
  });

  it("Actualizer: amplifies ability damage and speeds up basic cooldowns", () => {
    const i = input([2522]);
    const ev = evaluate(i, {});
    const plain = row(combo(i, ["Q"]), "Q · Tongue Lash")!.total;
    const r = combo(i, ["item:2522", "Q", "Q"]);
    const amp = 0.15 + 0.005 * (bonus(ev.sheet, "mana") / 100);
    expect(row(r, "Q · Tongue Lash")!.total / 2 / plain).toBeCloseTo(1 + amp);
    const cd =
      (ev.kit.abilities.Q.cooldown(i.ranks.Q) * 100) /
      (100 + ev.sheet.total.abilityHaste);
    const [q1, q2] = castTimes(r, "Q");
    expect(q2 - q1).toBeCloseTo(cd / 1.3);
  });

  it("Imperial Mandate: immobilize marks Vulnerable; Control shortens the stunning ability", () => {
    const base = combo(input([]), ["AA", "AA", "AA", "Q", "AA"]);
    const i = input([4005]);
    const r = combo(i, ["AA", "AA", "AA", "Q", "AA"]);
    // The 3 autos before the stun are normal; the one after it takes 7% more.
    expect(
      row(r, "Basic Attack")!.total / row(base, "Basic Attack")!.total,
    ).toBeCloseTo(4.07 / 4);
    const ev = evaluate(i, {});
    const q = combo(i, ["AA", "AA", "AA", "Q", "Q"]);
    const [q1, q2] = castTimes(q, "Q");
    expect(q2 - q1).toBeCloseTo(
      (ev.kit.abilities.Q.cooldown(i.ranks.Q) * 100) /
        (120 + ev.sheet.total.abilityHaste),
    );
  });
});

describe("Riftmaker stacks", () => {
  it("starts from the configured stacks and keeps building to 4", async () => {
    const { defaultInput } = await import("../../model/defaults");
    const { evaluate } = await import("../../model/evaluate");
    const input = defaultInput();
    input.items = [4633];
    input.scenario.combo = ["Q"];
    const q = (stacks: number) => {
      input.options["item:4633"] = { startStacks: stacks };
      return evaluate(input, { combo: true }).combo!.breakdown.find(
        (r) => r.source === "Q · Tongue Lash",
      )!.total;
    };
    expect(q(4) / q(0)).toBeCloseTo(1.08, 6);
    expect(q(2) / q(0)).toBeCloseTo(1.04, 6);
  });
});

describe("start-of-fight stacks", () => {
  it("Liandry's Suffering, Spear of Shojin and Hubris respect their starting state", async () => {
    const { defaultInput } = await import("../../model/defaults");
    const { evaluate } = await import("../../model/evaluate");
    const q = (
      items: number[],
      options: Record<string, Record<string, number | boolean>>,
    ) => {
      const input = defaultInput();
      input.items = items;
      input.options = options;
      input.scenario.combo = ["Q"];
      return evaluate(input, { combo: true }).combo!.breakdown.find(
        (r) => r.source === "Q · Tongue Lash",
      )!.total;
    };
    expect(
      q([6653], { "item:6653": { startStacks: 3 } }) / q([6653], {}),
    ).toBeCloseTo(1.06, 6);
    expect(
      q([3161], { "item:3161": { startStacks: 4 } }) / q([3161], {}),
    ).toBeCloseTo(1.12, 6);
    const input = defaultInput();
    input.items = [6697];
    const ad = () => evaluate(input, {}).sheet.total.ad;
    const base = ad();
    input.options["item:6697"] = { active: true, stacks: 5 };
    expect(ad() - base).toBeCloseTo(15 + 3 * 5, 6); // Tahm is melee
  });
});

describe("item audit fixes", () => {
  it("Liandry's burns from damage-over-time abilities (Cassiopeia Q)", async () => {
    const { defaultInput } = await import("../../model/defaults");
    const { evaluate } = await import("../../model/evaluate");
    const { kits } = await import("../champions");
    const { autoRanks } = await import("../../model/ranks");
    const kit = kits.Cassiopeia;
    const input = defaultInput();
    Object.assign(input, {
      champion: "Cassiopeia",
      items: [6653],
      ranks: autoRanks(11, kit.defaultMaxOrder, kit),
    });
    input.scenario.combo = ["Q"];
    const rows = evaluate(input, { combo: true }).combo!.breakdown;
    expect(rows.some((r) => r.source.startsWith("Liandry's"))).toBe(true);
  });

  it("Celestial Opposition reduces only the first 2 s of damage", async () => {
    const { defaultInput } = await import("../../model/defaults");
    const { evaluate } = await import("../../model/evaluate");
    const input = defaultInput();
    input.items = [3869];
    const ehp = (killTime: number) => {
      input.options["item:3869"] = { blessed: true, killTime };
      return evaluate(input, { ehp: true }).ehp!.ehp;
    };
    input.options["item:3869"] = { blessed: false };
    const none = evaluate(input, { ehp: true }).ehp!.ehp;
    expect(ehp(0) / none).toBeCloseTo(1 / (1 - 0.35), 6); // Tahm is melee: full 35% on a burst
    expect(ehp(4) / none).toBeCloseTo(1 / (1 - 0.35 / 2), 6); // 2 s of a 4 s fight
  });
});

describe("item audit fixes (2)", () => {
  it("Titanic Crescent is an active: it empowers the next attack (4% max health), not every 10 s by itself", () => {
    const plain = combo(input([3748]), ["AA", "AA"]);
    expect(row(plain, "Titanic Hydra (Crescent)")).toBeUndefined();
    const i = input([3748]);
    const r = combo(i, ["item:3748", "AA", "AA"]);
    const health = evaluate(i, {}).sheet.total.health;
    expect(row(r, "Titanic Hydra (Crescent)")!.count).toBe(1);
    expect(row(r, "Titanic Hydra (Crescent)")!.raw).toBeCloseTo(
      0.04 * health,
      6,
    );
    expect(row(r, "Titanic Hydra")!.count).toBe(1);
  });

  it("Bloodsong: Expose Weakness amplifies later hits, not the Spellblade hit that applies it", () => {
    const one = row(combo(input([3877]), ["Q", "AA"]), "Basic Attack")!;
    const alone = row(combo(input([3877]), ["AA"]), "Basic Attack")!;
    expect(one.total).toBeCloseTo(alone.total, 6);
    const two = row(combo(input([3877]), ["Q", "AA", "AA"]), "Basic Attack")!;
    expect(two.total - one.total).toBeCloseTo(1.08 * one.total, 6);
  });

  it("Rylai's ability slows trigger Bandlepipes (Annie Q without a stun)", async () => {
    const { kits } = await import("../champions");
    const { autoRanks } = await import("../../model/ranks");
    const annie = (items: number[]) =>
      input(items, (i) =>
        Object.assign(i, {
          champion: "Annie",
          level: 9,
          ranks: autoRanks(9, kits.Annie.defaultMaxOrder, kits.Annie),
          options: { "kit:Annie": { pyroStart: 0 } }, // no stun: only the slow can trigger Fanfare
        }),
      );
    const gap = (items: number[]) => {
      const t = castTimes(combo(annie(items), ["Q", "AA", "AA"]), "AA");
      return t[1] - t[0];
    };
    expect(gap([3116, 2524])).toBeLessThan(gap([2524]) - 1e-6);
  });
});
