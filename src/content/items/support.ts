/**
 * Support items: the support-quest upgrades of Bounty of Worlds (Celestial Opposition and
 * Bloodsong live in defense.ts / offense.ts) and the enchanter/tank support legendaries.
 * Values are current-patch wiki values (Module:ItemData). See DESIGN.md §7.1 for conventions.
 *
 * Most of these items act on allies (heals, shields, ally buffs), which no current metric
 * covers, so they are fully modeled by their stats.
 */
import { simState, type DamageTag, type SimApi } from "../../engine/types";
import { fmt } from "../util";
import type { ItemBehavior } from "./types";

const ZAZZAK = "item:3871";
const CENSER = "item:3504";
const REDEMPTION = "item:3107";
const ZEKES = "item:3050";

const ITEM_PROC_AOE: DamageTag[] = ["item", "aoe", "proc"];
const ITEM_AOE: DamageTag[] = ["item", "aoe"];

// Void Explosion: "Dealing ability damage to an enemy champion creates an explosion at their
//  location after a 0.5-second delay, dealing 10 (+ 15% AP) (+ 3% of each target's maximum
//  health) magic damage to enemies within the area, capped at 300 against monsters."
//  (10 second cooldown)
const zazZakState = simState((sim: SimApi) => ({
  readyAt: 0,
  explode: () => {
    if (!sim.target.targetable) return;
    sim.deal({
      source: "Zaz'Zak's Realmspike",
      effectId: ZAZZAK,
      type: "magic",
      raw: 10 + 0.15 * sim.sheet.total.ap + 0.03 * sim.target.maxHp,
      tags: ITEM_AOE,
    });
  },
}));
export const zazZaksRealmspike: ItemBehavior = {
  id: 3871,
  notes: [
    "The explosion uses AP at detonation (0.5 s later) and misses if the target is untargetable by then (e.g. Devoured); the cooldown is still spent.",
    "Wards are not part of any metric.",
  ],
  hooks: {
    onDamage(sim, d) {
      if (!d.tags.includes("ability")) return;
      const st = sim.state(zazZakState);
      if (sim.t < st.readyAt) return;
      st.readyAt = sim.t + 10;
      sim.schedule(0.5, st.explode);
    },
  },
};

// Going Sledding: "Slowing or immobilizing an enemy champion causes you and the most wounded
//  allied champion within 1500 units to gain 20% bonus movement speed decaying over 2.5 seconds
//  and 50 – 230 (based on your level) bonus health for 2.5 seconds." (30 s cooldown)
//  Limit: "A nearby ally is required to trigger Going Sledding."
//  Health: {{pp|50 to 230 for 13|1;7 to 18}}: 50 until level 7, then +15 per level to 230 at 18.
// 13 values for levels 1, 7, 8, …, 18: 65 at level 7, 230 at 18.
const sleighHealth = (level: number) =>
  50 + 15 * Math.max(0, Math.min(18, level) - 6);
export const solsticeSleigh: ItemBehavior = {
  id: 3876,
  options: [
    {
      id: "sledding",
      label: "Going Sledding bonus health in eHP",
      type: "boolean",
      default: false,
      affects: ["ehp"],
      help: "Needs a nearby ally to trigger, so it is off in a 1v1 by default. On: counts the 2.5 s bonus health as a shield.",
    },
  ],
  notes: [
    "Going Sledding needs a nearby ally; when enabled, its temporary bonus health counts as a shield in eHP.",
    "Movement speed and wards are not part of any metric.",
  ],
  defense(ctx) {
    if (!ctx.opt<boolean>("sledding")) return undefined;
    const hp = sleighHealth(ctx.sheet.level);
    return {
      shield: hp,
      describe: () => [`Solstice Sleigh: +${fmt(hp)} temporary health`],
    };
  },
};

// Sanctify: "Healing or shielding allied champions (excluding yourself) enhances you and them for
//  6 seconds, granting 25% bonus attack speed and 20 bonus magic damage on-hit on basic attacks."
const censerState = simState((sim: SimApi) => ({
  on: sim.opt<boolean>(CENSER, "sanctify"),
}));
export const ardentCenser: ItemBehavior = {
  id: 3504,
  options: [
    {
      id: "sanctify",
      label: "Sanctify active (you heal/shield an ally)",
      type: "boolean",
      default: false,
      affects: ["damage"],
      help: "Sanctify needs you to heal or shield an allied champion. On: +25% attack speed and 20 magic damage on-hit for the whole fight.",
    },
  ],
  notes: [
    "Sanctify needs an ally to heal or shield; when enabled it is assumed up for the whole fight.",
    "The buff to allies and heal/shield power are not part of any metric.",
  ],
  modifiers: (ctx) =>
    ctx.opt<boolean>("sanctify")
      ? [{ stat: "attackSpeed", op: "add", value: 25 }]
      : [],
  hooks: {
    onAttack(sim, hit) {
      if (!sim.state(censerState).on) return;
      hit.addOnHit({
        source: "Ardent Censer",
        effectId: CENSER,
        type: "magic",
        raw: 20,
        tags: ["onHit", "item"],
      }); // an on-hit effect (Guinsoo's Phantom Hit repeats it)
    },
  },
};

// Intervention (active, 90 s): "Call upon a 550-radius beam of light to strike upon the target
//  location after 2.5 seconds ... Allies within the area are healed for 150 – 350 (based on
//  target's level), while enemy champions within take 10% of target's maximum health as true damage."
const interventionState = simState((sim: SimApi) => ({
  strike: () => {
    if (!sim.target.targetable) return;
    sim.deal({
      source: "Redemption",
      effectId: REDEMPTION,
      type: "true",
      raw: 0.1 * sim.target.maxHp,
      tags: ITEM_AOE,
    });
  },
}));
export const redemption: ItemBehavior = {
  id: 3107,
  notes: [
    "Intervention is aimed at the target, which is assumed to stay in the beam; it lands 2.5 s after use and misses an untargetable target.",
    "The ally heal and heal/shield power are not part of any metric.",
  ],
  active: {
    name: "Intervention",
    cooldown: 90,
    targetsEnemy: true,
    cast(sim) {
      sim.schedule(2.5, sim.state(interventionState).strike);
    },
  },
};

// Cryocombustion: "Gain 15 ultimate haste."
// Frostfire Tempest: "Upon casting your ultimate ability, and once an enemy champion is within
//  Frostfire Tempest's radius or after 5 seconds otherwise, you summon a storm of flame and ice
//  around you for 5 seconds. The storm deals 30/4 magic damage every 0.25 seconds to enemy
//  champions and monsters within a 350 radius and slows them by 30% (45 second cooldown, starts
//  on ultimate cast)."
const ZEKES_TICK = 0.25;
const zekesState = simState((sim: SimApi) => {
  const st = {
    readyAt: 0,
    until: -1,
    slowed: false,
    tick: () => {
      if (sim.target.targetable) {
        sim.deal({
          source: "Zeke's Convergence",
          effectId: ZEKES,
          type: "magic",
          raw: 30 / 4,
          tags: ITEM_PROC_AOE,
        });
        if (!st.slowed) {
          st.slowed = true;
          sim.applyCC("slow", Math.max(0, st.until - sim.t));
        }
      }
      if (sim.t + ZEKES_TICK <= st.until + 1e-9)
        sim.schedule(ZEKES_TICK, st.tick, "dot");
    },
  };
  return st;
});
export const zekesConvergence: ItemBehavior = {
  id: 3050,
  notes: [
    "The target is assumed to be inside the storm (350 radius) from the ultimate cast onward: 20 ticks over 5 s.",
    "Ticks are skipped while the target is untargetable (e.g. Devoured). The 30% slow is applied once per storm (it triggers slow effects such as Bandlepipes).",
  ],
  modifiers: () => [{ stat: "ultimateHaste", op: "add", value: 15 }],
  hooks: {
    onCast(sim, slot) {
      if (slot !== "R") return;
      const st = sim.state(zekesState);
      if (sim.t < st.readyAt) return;
      st.readyAt = sim.t + 45;
      st.until = sim.t + 5;
      st.slowed = false;
      sim.schedule(ZEKES_TICK, st.tick, "dot");
    },
  },
};

/** Items whose passives and actives don't touch any current metric: fully modeled by stats. */
const statsComplete = (id: number, note: string): ItemBehavior => ({
  id,
  statsComplete: true,
  notes: [note],
});

export const supportStatsComplete: ItemBehavior[] = [
  statsComplete(
    3867,
    "Wards and the support-quest upgrade are not part of any metric.",
  ),
  statsComplete(
    3870,
    "Dream Bubbles go to an ally you heal or shield; wards are not part of any metric.",
  ),
  statsComplete(
    6620,
    "Soul Siphon heals allies, which is not part of any metric.",
  ),
  statsComplete(
    3109,
    "Pledge/Sacrifice act on a tethered ally, which is not part of any metric.",
  ),
  statsComplete(
    3190,
    "Devotion (active shield, mostly for allies) is ignored.",
  ),
  statsComplete(
    3222,
    "Purify (active cleanse and heal) and heal/shield power are not part of any metric.",
  ),
  statsComplete(
    6617,
    "Starlit Grace chains heals/shields to allies, which is not part of any metric.",
  ),
  statsComplete(
    2065,
    "Inspiring Speech (active movement speed) is not part of any metric.",
  ),
];
