/**
 * Support items: the support-quest upgrades of Bounty of Worlds (Celestial Opposition and
 * Bloodsong live in defense.ts / offense.ts) and the enchanter/tank support legendaries.
 * Values are current-patch wiki values (Module:ItemData). See DESIGN.md §7.1 for conventions.
 *
 * Their heals and shields on allies count in the healing and shielding metrics; ally buffs and
 * wards don't count anywhere.
 */
import { simState, type DamageTag, type SimApi } from '../../engine/types';
import { procs } from '../../engine/analytic';
import { byLevel, fmt } from '../util';
import type { ItemBehavior } from './types';

const ZAZZAK = 'item:3871';
const CENSER = 'item:3504';
const REDEMPTION = 'item:3107';
const ZEKES = 'item:3050';
const LOCKET = 'item:3190';
const MIKAELS = 'item:3222';
const HELIA = 'item:6620';
const MOONSTONE = 'item:6617';

const ITEM_PROC_AOE: DamageTag[] = ['item', 'aoe', 'proc'];
const ITEM_AOE: DamageTag[] = ['item', 'aoe'];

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
      type: 'magic',
      raw: 10 + 0.15 * sim.sheet.total.ap + 0.03 * sim.target.maxHp,
      tags: ITEM_AOE,
    });
  },
}));
export const zazZaksRealmspike: ItemBehavior = {
  id: 3871,
  notes: [
    'The explosion uses AP at detonation (0.5 s later) and misses if the target is untargetable by then (e.g. Devoured); the cooldown is still spent.',
    'Wards are not part of any metric.',
  ],
  analytic: {
    aoe: true,
    damage: (ctx, w) => ({ magic: procs(w.abilityHits, w, 10) * (10 + 0.15 * ctx.sheet.total.ap + 0.03 * ctx.target.maxHealth) }),
  },
  hooks: {
    onDamage(sim, d) {
      if (!d.tags.includes('ability')) return;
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
const sleighHealth = (level: number) => 50 + 15 * Math.max(0, Math.min(18, level) - 6);
export const solsticeSleigh: ItemBehavior = {
  id: 3876,
  options: [
    {
      id: 'sledding',
      label: 'Going Sledding bonus health in eHP',
      type: 'boolean',
      default: false,
      affects: ['ehp'],
      help: 'Needs a nearby ally to trigger, so it is off in a 1v1 by default. On: counts the 2.5 s bonus health as a shield.',
    },
  ],
  notes: [
    'Going Sledding needs a nearby ally; when enabled, its temporary bonus health counts as a shield in eHP.',
    'Movement speed and wards are not part of any metric.',
  ],
  defense(ctx) {
    if (!ctx.opt<boolean>('sledding')) return undefined;
    const hp = sleighHealth(ctx.sheet.level);
    return { health: hp, describe: () => [`Solstice Sleigh: +${fmt(hp)} temporary health`] };
  },
};

// Sanctify: "Healing or shielding allied champions (excluding yourself) enhances you and them for
//  6 seconds, granting 25% bonus attack speed and 20 bonus magic damage on-hit on basic attacks."
const censerState = simState((sim: SimApi) => ({ on: sim.opt<boolean>(CENSER, 'sanctify') }));
export const ardentCenser: ItemBehavior = {
  id: 3504,
  options: [
    {
      id: 'sanctify',
      label: 'Sanctify active (you heal/shield an ally)',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'Sanctify needs you to heal or shield an allied champion. On: +25% attack speed and 20 magic damage on-hit for the whole fight.',
    },
  ],
  notes: [
    'Sanctify needs an ally to heal or shield; when enabled it is assumed up for the whole fight.',
    'The buff to allies is not part of any metric.',
  ],
  modifiers: (ctx) => (ctx.opt<boolean>('sanctify') ? [{ stat: 'attackSpeed', op: 'add', value: 25 }] : []),
  analytic: { onHit: true, damage: (ctx, w) => ({ magic: ctx.opt<boolean>('sanctify') ? 20 * w.attacks : 0 }) },
  hooks: {
    onAttack(sim, hit) {
      if (!sim.state(censerState).on) return;
      hit.addOnHit({ source: 'Ardent Censer', effectId: CENSER, type: 'magic', raw: 20, tags: ['onHit', 'item'] }); // an on-hit effect (Guinsoo's Phantom Hit repeats it)
    },
  },
};

// Intervention (active, 90 s): "Call upon a 550-radius beam of light to strike upon the target
//  location after 2.5 seconds ... Allies within the area are healed for 150 – 350 (based on
//  target's level), while enemy champions within take 10% of target's maximum health as true damage."
const interventionState = simState((sim: SimApi) => ({
  strike: () => {
    // "Allies within the area are healed for 150 – 350 (based on target's level)"
    sim.heal(150 + (200 * (Math.min(18, sim.level) - 1)) / 17, { source: 'Redemption', effectId: REDEMPTION, ally: true });
    if (!sim.target.targetable) return;
    sim.deal({
      source: 'Redemption',
      effectId: REDEMPTION,
      type: 'true',
      raw: 0.1 * sim.target.maxHp,
      tags: ITEM_AOE,
    });
  },
}));
export const redemption: ItemBehavior = {
  id: 3107,
  notes: [
    'Intervention is aimed at the target, which is assumed to stay in the beam; it lands 2.5 s after use and misses an untargetable target.',
    'The ally heal assumes an ally of your level in the beam.',
  ],
  analytic: {
    aoe: true,
    damage: (ctx, w) => ({ true: (w.itemActions['item:3107'] ?? 0) * 0.1 * ctx.target.maxHealth }),
    restore: (ctx, w) => [
      { type: 'heal', ally: true, amount: (w.itemActions['item:3107'] ?? 0) * (150 + (200 * (Math.min(18, ctx.level) - 1)) / 17) },
    ],
  },
  active: {
    name: 'Intervention',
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
        sim.deal({ source: "Zeke's Convergence", effectId: ZEKES, type: 'magic', raw: 30 / 4, tags: ITEM_PROC_AOE });
        if (!st.slowed) {
          st.slowed = true;
          sim.applyCC('slow', Math.max(0, st.until - sim.t));
        }
      }
      if (sim.t + ZEKES_TICK <= st.until + 1e-9) sim.schedule(ZEKES_TICK, st.tick, 'dot');
    },
  };
  return st;
});
export const zekesConvergence: ItemBehavior = {
  id: 3050,
  notes: [
    'The target is assumed to be inside the storm (350 radius) from the ultimate cast onward: 20 ticks over 5 s.',
    'Ticks are skipped while the target is untargetable (e.g. Devoured). The 30% slow is applied once per storm (it triggers slow effects such as Bandlepipes).',
  ],
  modifiers: () => [{ stat: 'ultimateHaste', op: 'add', value: 15 }],
  analytic: {
    aoe: true,
    // A 5 s storm (20 ticks) per ultimate, at most one per 45 s.
    damage: (_ctx, w) => ({ magic: 20 * procs(w.castsBySlot.R ?? 0, w, 45) * (30 / 4) }),
  },
  hooks: {
    onCast(sim, slot) {
      if (slot !== 'R') return;
      const st = sim.state(zekesState);
      if (sim.t < st.readyAt) return;
      st.readyAt = sim.t + 45;
      st.until = sim.t + 5;
      st.slowed = false;
      sim.schedule(ZEKES_TICK, st.tick, 'dot');
    },
  },
};

/** Devotion's shield: 290 until level 8, then +7 per level to 360 at 18 (wiki: "290 to 360 for 11 | 1;9 to 18"). */
export const devotionShield = (level: number) => 290 + 7 * Math.max(0, Math.min(18, level) - 8);

// Devotion (active, 90 s): "Grants you and allied champions within 850 units a shield for 290 – 360
//  (based on target's level) that decays over 2.5 seconds."
export const locket: ItemBehavior = {
  id: 3190,
  notes: ['Devotion shields you and one ally of your level.'],
  analytic: {
    restore: (ctx, w) => {
      const s = (w.itemActions['item:3190'] ?? 0) * devotionShield(ctx.level);
      return [{ type: 'shield', amount: s }, { type: 'shield', amount: s, ally: true }];
    },
  },
  active: {
    name: 'Devotion',
    cooldown: 90,
    targetsEnemy: false,
    cast(sim) {
      const s = devotionShield(sim.level);
      sim.shield(s, { source: 'Locket of the Iron Solari', effectId: LOCKET });
      sim.shield(s, { source: 'Locket of the Iron Solari', effectId: LOCKET, ally: true });
    },
  },
};

// Purify (active, 120 s): "Remove all crowd control debuffs ... from yourself or the target allied
//  champion and heal the target for 100 – 250 (based on target's level)."
export const mikaelsBlessing: ItemBehavior = {
  id: 3222,
  notes: ['Purify heals an ally of your level.'],
  analytic: {
    restore: (ctx, w) => [{ type: 'heal', ally: true, amount: (w.itemActions['item:3222'] ?? 0) * byLevel(100, 250, ctx.level) }],
  },
  active: {
    name: 'Purify',
    cooldown: 120,
    targetsEnemy: false,
    cast(sim) {
      sim.heal(byLevel(100, 250, sim.level), { source: "Mikael's Blessing", effectId: MIKAELS, ally: true });
    },
  },
};

// Soul Siphon: "Gain 30% of pre-mitigation damage dealt to champions as Soul Charges, up to 80 – 250
//  (based on level). Healing or shielding an allied champion (excluding yourself) consumes all
//  charges to heal them equal to the consumed amount."
const heliaState = simState(() => ({ charges: 0 }));
export const echoesOfHelia: ItemBehavior = {
  id: 6620,
  analytic: {
    late: true,
    // Soul shards from 30% of damage dealt (up to a cap) are spent by each heal or shield on an ally.
    restore: (ctx) => {
      const n = ctx.allyRestores.count;
      if (!(n > 0)) return [];
      return [{ type: 'heal', ally: true, power: true, amount: Math.min(0.3 * ctx.dealt, n * byLevel(80, 250, ctx.level)) }];
    },
  },
  hooks: {
    onDamage(sim, d) {
      const st = sim.state(heliaState);
      st.charges = Math.min(byLevel(80, 250, sim.level), st.charges + 0.3 * d.raw);
    },
    onRestore(sim, _type, _amount, ally) {
      const st = sim.state(heliaState);
      if (!ally || st.charges <= 0) return;
      const charges = st.charges;
      st.charges = 0;
      sim.heal(charges, { source: 'Echoes of Helia', effectId: HELIA, ally: true });
    },
  },
};

// Starlit Grace: "Healing or shielding an allied champion chains the effect to the other nearest
//  and most wounded allied champion within 800 units of them (excluding yourself), granting them
//  30% of the heal or 35% of the shield's initial strength. If no other allied champions are in
//  the radius, grant the same target an additional 30% of the heal or 35% of the shield."
const moonstoneState = simState(() => ({ chaining: false }));
export const moonstoneRenewer: ItemBehavior = {
  id: 6617,
  notes: ['Starlit Grace adds 30% of each ally heal and 35% of each ally shield, as already amplified.'],
  analytic: {
    late: true,
    restore: (ctx) => [
      { type: 'heal', ally: true, power: false, amount: 0.3 * ctx.allyRestores.heal },
      { type: 'shield', ally: true, power: false, amount: 0.35 * ctx.allyRestores.shield },
    ],
  },
  hooks: {
    onRestore(sim, type, amount, ally) {
      const st = sim.state(moonstoneState);
      if (!ally || st.chaining) return;
      st.chaining = true;
      const opts = { source: 'Moonstone Renewer', effectId: MOONSTONE, ally: true, power: false };
      if (type === 'heal') sim.heal(0.3 * amount, opts);
      else sim.shield(0.35 * amount, opts);
      st.chaining = false;
    },
  },
};

/** Items whose passives and actives don't touch any current metric: fully modeled by stats. */
const statsComplete = (id: number, note: string): ItemBehavior => ({ id, statsComplete: true, notes: [note] });

export const supportStatsComplete: ItemBehavior[] = [
  statsComplete(3867, 'Wards and the support-quest upgrade are not part of any metric.'),
  statsComplete(3870, 'Dream Bubbles go to an ally you heal or shield; wards are not part of any metric.'),
  statsComplete(3109, "Sacrifice heals for the tethered ally's damage, which isn't simulated."),
  statsComplete(2065, 'Inspiring Speech (active movement speed) is not part of any metric.'),
];
