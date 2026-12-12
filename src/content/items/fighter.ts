/**
 * Fighter items (bruisers, juggernauts, assassins). See DESIGN.md §7.1 for conventions.
 * Passive text is quoted from the wiki's Module:ItemData (current patch) above each behavior.
 */
import {
  bonus,
  simState,
  type ActiveDef,
  type AnalyticWindow,
  type DamageInstance,
  type DamageTag,
  type EffectAnalytic,
  type Modifier,
  type SimApi,
  type SimHooks,
  BASE_CRIT_DAMAGE,
} from '../../engine/types';
import { fmt } from '../util';
import { attackProcs, procs, stacksOf } from '../../engine/analytic';
import { energizedAttack, energizedConsume, energizedProcs, onEnergizedConsume } from './energized';
import { spellbladeAnalytic } from './offense';
import { abilityDamageSlow } from './slows';
import type { ItemBehavior } from './types';

const eid = (id: number) => `item:${id}`;

const ITEM_PROC: DamageTag[] = ['item', 'proc'];
const ONHIT_PROC: DamageTag[] = ['onHit', 'item', 'proc'];
const ITEM_AOE: DamageTag[] = ['item', 'aoe'];

/** Damage from a champion ability cast (not the innate passive); its damage-over-time ticks count too. */
const fromAbilityCast = (d: DamageInstance) => d.slot !== undefined && d.slot !== 'P' && d.tags.includes('ability');

// --------------------------------------------------------------- Black Cleaver

// Carve: "Dealing physical damage to an enemy champion applies a stack of Carve for 6 seconds,
// stacking up to 5 times. Each stack inflicts 6% armor reduction, up to 30% at 5 stacks."
// Fervor: movement speed (not a metric).
const BLACK_CLEAVER = eid(3071);
const carveState = simState((sim) => ({
  pre: sim.opt<string>(BLACK_CLEAVER, 'mode') === 'pre',
  n: 0,
  until: -1,
  /** Time of the last stack (at most one stack per moment). */
  lastAt: -1,
}));
const carveReduction = { pct: 0 };
export const blackCleaver: ItemBehavior = {
  id: 3071,
  options: [
    {
      id: 'mode',
      label: 'Carve stacks',
      type: 'select',
      default: 'pre', // matches Bloodletter's Curse (user decision)
      choices: [
        { value: 'sim', label: 'Simulated from 0' },
        { value: 'pre', label: 'Pre-applied (5 stacks, −30% armor)' },
      ],
      affects: ['damage'],
    },
  ],
  notes: [
    'At most one Carve stack per moment: an attack and its on-hit effects add one stack (in game some on-hit effects add their own).',
    'Fervor movement speed is not part of any metric.',
  ],
  analytic: {
    // Pre-applied: 5 stacks. Built: a stack per attack or ability hit (6 s, up to 5).
    shred: (ctx, type, w) =>
      type === 'physical'
        ? { pct: 0.06 * (ctx.opt<string>('mode') === 'pre' ? 5 : stacksOf(w.attacks + w.abilityHits, w, 6, 5)) }
        : undefined,
  },
  hooks: {
    resistReduction(sim, type) {
      if (type !== 'physical') return undefined;
      const st = sim.state(carveState);
      const n = st.pre ? 5 : st.until >= sim.t ? st.n : 0;
      if (n === 0) return undefined;
      carveReduction.pct = 0.06 * n;
      return carveReduction;
    },
    onDamage(sim, d) {
      if (d.type !== 'physical') return;
      const st = sim.state(carveState);
      if (st.pre || st.lastAt === sim.t) return;
      st.n = st.until >= sim.t ? Math.min(5, st.n + 1) : 1;
      st.until = sim.t + 6;
      st.lastAt = sim.t;
    },
  },
};

// --------------------------------------------------------------- Spellblade

/**
 * Spellblade: after an ability, the next attack within 10 s gets bonus physical on-hit
 * (1.5 s cooldown, starting after the empowered attack). Same model as offense.ts.
 */
function spellblade(id: number, name: string, baseAdRatio: number): Pick<SimHooks, 'onCast' | 'onAttack'> {
  const effectId = eid(id);
  const state = simState(() => ({ armedUntil: -1, readyAt: 0 }));
  return {
    onCast(sim) {
      const st = sim.state(state);
      if (sim.t >= st.readyAt) st.armedUntil = sim.t + 10;
    },
    onAttack(sim, hit) {
      const st = sim.state(state);
      if (sim.t > st.armedUntil) return;
      st.armedUntil = -1;
      st.readyAt = sim.t + 1.5;
      hit.addOnHit({ source: name, effectId, type: 'physical', raw: baseAdRatio * sim.sheet.base.ad, tags: ONHIT_PROC });
    },
  };
}

// Spellblade: "After using an ability, your next basic attack within 10 seconds deals 200% base AD
// bonus physical damage on-hit (1.5 second cooldown, starts after using the empowered attack)."
// Quicken: movement speed (not a metric).
export const trinityForce: ItemBehavior = {
  id: 3078,
  notes: ['Quicken movement speed is not part of any metric.'],
  analytic: spellbladeAnalytic(2.0),
  hooks: spellblade(3078, 'Trinity Force', 2.0),
};

// --------------------------------------------------------------- Sundered Sky

// Lightshield Strike: "Your next basic attack against a champion is empowered to critically strike
// for 60% bonus damage [80% of total critical damage] and heal you for 90% (melee) / 45% (ranged)
// base AD (+ 4% of your missing health) (10 second cooldown per target)."
const SUNDERED_SKY = eid(6610);
const sunderedState = simState(() => ({ readyAt: 0 }));
export const sunderedSky: ItemBehavior = {
  id: 6610,
  notes: [
    'The empowered crit is added on top of the attack’s expected crit damage, never lowering it (with crit chance above 80% the game may deal slightly less).',
    'The excess-heal bonus health is not part of any metric.',
  ],
  analytic: {
    onHit: true,
    damage: (ctx, w) => {
      const s = ctx.sheet.total;
      const critDamage = BASE_CRIT_DAMAGE + s.critDamage / 100;
      const expected = 1 + Math.min(1, s.critChance / 100) * (critDamage - 1);
      return { physical: attackProcs(w, 10) * Math.max(0, 0.8 * critDamage - expected) * s.ad };
    },
    restore: (ctx, w) => {
      const missing = Math.max(0, 1 - ctx.setting<number>('selfHealthPct') / 100) * ctx.sheet.total.health;
      return [{ type: 'heal', amount: attackProcs(w, 10) * ((ctx.isMelee ? 0.9 : 0.45) * ctx.sheet.base.ad + 0.04 * missing) }];
    },
  },
  hooks: {
    onAttack(sim, hit) {
      if (!hit.basic) return; // basic attacks only, not abilities that apply on-hit effects
      const st = sim.state(sunderedState);
      if (sim.t < st.readyAt) return;
      st.readyAt = sim.t + 10;
      const s = sim.sheet.total;
      // The attack already deals AD × (1 + chance × (critDamage − 1)) in expectation; the forced
      // crit deals 80% of total critical damage: AD × 0.8 × critDamage (160% at the 200% base).
      const critDamage = BASE_CRIT_DAMAGE + s.critDamage / 100;
      const expected = 1 + Math.min(1, s.critChance / 100) * (critDamage - 1);
      const extra = Math.max(0, 0.8 * critDamage - expected) * s.ad;
      hit.addOnHit({ source: 'Sundered Sky', effectId: SUNDERED_SKY, type: 'physical', raw: extra, tags: ITEM_PROC });
      // Heal: 90% (melee) / 45% (ranged) base AD + 4% missing health ("My current health" setting).
      const missing = Math.max(0, 1 - sim.setting<number>('selfHealthPct') / 100) * s.health;
      sim.heal((sim.isMelee ? 0.9 : 0.45) * sim.sheet.base.ad + 0.04 * missing, { source: 'Sundered Sky', effectId: SUNDERED_SKY });
    },
  },
};

// --------------------------------------------------------------- Lifeline items

// The Claws that Catch: "Gain bonus attack damage equal to 50% base AD."
// Lifeline: "If you would take damage that would reduce you below 30% of your maximum health,
// you first gain a shield that absorbs damage equal to 60% of bonus health which decays over 4.5 seconds."
export const steraksGage: ItemBehavior = {
  id: 3053,
  options: [{ id: 'lifeline', label: 'Count Lifeline shield', type: 'boolean', default: true, affects: ['ehp'] }],
  notes: ['The Lifeline shield counts in full toward eHP (it decays over 4.5 s in game). Tenacity is not part of any metric.'],
  modifiers: () => [{ stat: 'ad', op: 'add', kind: 'item', value: (s) => 0.5 * s.base.ad }],
  defense(ctx) {
    if (!ctx.opt<boolean>('lifeline')) return undefined;
    const s = 0.6 * bonus(ctx.sheet, 'health');
    return { shield: s, describe: () => [`Sterak's Gage: ${fmt(s)} Lifeline shield`] };
  },
};

// Lifeline: "If you would take magic damage that would reduce you below 30% of your maximum health,
// you first gain a shield that absorbs 200 (melee) / 150 (ranged) (+ 150% (melee) / 112.5% (ranged)
// bonus AD) magic damage for 3 seconds. Additionally, triggering this effect grants you 10% omnivamp."
export const mawOfMalmortius: ItemBehavior = {
  id: 3156,
  options: [{ id: 'lifeline', label: 'Count Lifeline shield', type: 'boolean', default: true, affects: ['ehp'] }],
  notes: ['Omnivamp after Lifeline is not part of any metric.'],
  defense(ctx) {
    if (!ctx.opt<boolean>('lifeline')) return undefined;
    const s = ctx.isMelee ? 200 + 1.5 * bonus(ctx.sheet, 'ad') : 150 + 1.125 * bonus(ctx.sheet, 'ad');
    return { magicShield: s, describe: () => [`Maw of Malmortius: ${fmt(s)} Lifeline magic shield`] };
  },
};

// --------------------------------------------------------------- Death's Dance

// Ignore Pain: "Reduces 30% (melee) / 10% (ranged) of all post-mitigation physical and magic damage
// received and instead stores the damage to successively take it as true damage over 3 seconds,
// dealing a third of the stored damage each second."
// Defy: takedown effect (ignored, §8 #24).
//
// eHP model: every stored chunk is eventually taken, so Ignore Pain only helps by the damage
// still stored when you die. With damage arriving evenly over `killTime` seconds, a chunk
// stored u seconds before death still has 1 (u < 1), 2/3 (u < 2) or 1/3 (u < 3) of itself
// pending, so the pending share is r × P(T)/T with P(T) = ∫₀^min(T,3) remaining(u) du
// (P = 2 for T ≥ 3). T = 0 is a pure burst (the full r is avoided).
export function deathsDanceAvoided(r: number, killTime: number) {
  const T = Math.max(0, killTime);
  if (T <= 1) return r;
  const P = T <= 2 ? 1 + (T - 1) * (2 / 3) : T <= 3 ? 5 / 3 + (T - 2) / 3 : 2;
  return (r * P) / T;
}
export const deathsDance: ItemBehavior = {
  id: 6333,
  options: [
    {
      id: 'killTime',
      label: 'Time over which you die (s)',
      type: 'number',
      default: 3,
      min: 0,
      max: 30,
      step: 0.5,
      affects: ['ehp'],
      help: 'Ignore Pain only delays damage. eHP counts the stored damage still pending when you die, assuming damage arrives evenly over this time. 0 = instant burst (30% avoided for melee); 3 s or more: 2 s worth of stored damage is avoided.',
    },
  ],
  notes: ['Defy (cleanse and heal on takedown) is not modeled: kills are outside a single-target fight.'],
  defense(ctx) {
    const r = deathsDanceAvoided(ctx.isMelee ? 0.3 : 0.1, ctx.opt<number>('killTime'));
    return {
      reduction: { physical: r, magic: r },
      describe: () => [`Death's Dance: −${fmt(r * 100, 1)}% physical and magic damage (still stored when you die)`],
    };
  },
};

// --------------------------------------------------------------- Hullbreaker

// Skipper: "Basic attacks on-hit against any enemy grant a stack for 10 seconds, stacking up to 5 times.
// At maximum stacks, or 4 stacks, your next basic attack on-hit against a champion ... consumes all
// stacks to deal 120% (melee) / 84% (ranged) base AD (+ 5% (melee) / 3.5% (ranged) maximum health)
// bonus physical damage." Structure damage and Boarding Party (minions) are ignored.
const HULLBREAKER = eid(3181);
const skipperState = simState((sim) => ({ n: sim.opt<number>(HULLBREAKER, 'startStacks'), lastAt: sim.t }));
export const hullbreaker: ItemBehavior = {
  id: 3181,
  options: [
    {
      id: 'startStacks',
      label: 'Skipper stacks at fight start',
      type: 'number',
      default: 0,
      min: 0,
      max: 4,
      step: 1,
      affects: ['damage'],
      help: 'Stacks built on minions before the fight. At 4 the first attack on the champion consumes them.',
    },
  ],
  notes: [
    'Every 5th attack on the champion consumes Skipper (4 stacks, then the empowered attack).',
    'Structure damage and Boarding Party (minion resistances) are not modeled.',
  ],
  analytic: {
    onHit: true,
    // Every 5th attack (counting the stacks at fight start).
    damage: (ctx, w) => {
      const n = w.fresh ? Math.floor((w.attacks + ctx.opt<number>('startStacks')) / 5) : w.attacks / 5;
      return { physical: n * (ctx.isMelee ? 1 : 0.7) * (1.2 * ctx.sheet.base.ad + 0.05 * ctx.sheet.total.health) };
    },
  },
  hooks: {
    onAttack(sim, hit) {
      const st = sim.state(skipperState);
      if (sim.t - st.lastAt > 10) st.n = 0;
      st.lastAt = sim.t;
      if (st.n < 4) {
        st.n++;
        return;
      }
      st.n = 0;
      const k = sim.isMelee ? 1 : 0.7;
      hit.addOnHit({
        source: 'Hullbreaker',
        effectId: HULLBREAKER,
        type: 'physical',
        raw: k * (1.2 * sim.sheet.base.ad + 0.05 * sim.sheet.total.health),
        tags: ONHIT_PROC,
      });
    },
  },
};

// --------------------------------------------------------------- Eclipse

// Ever Rising Moon: "Damaging basic attacks, abilities, item effects, and summoner spells, as well as
// the application of crowd control and damage over time effects, apply stacks against enemy champions,
// up to one per cast instance per champion. Applying 2 stacks to a champion within a 2 second period
// deals bonus physical damage to them equal to 8% (melee) / 5% (ranged) of target's maximum health and
// grants you a shield for 150 (melee) / 75 (ranged) (+ 40% (melee) / 20% (ranged) bonus AD) for 2 seconds."
// Cooldown 6 s.
const ECLIPSE = eid(6692);
const eclipseState = simState(() => ({ lastStack: -Infinity, readyAt: 0 }));
function eclipseStack(sim: SimApi) {
  const st = sim.state(eclipseState);
  const t = sim.t;
  if (t < st.readyAt || t === st.lastStack) return;
  if (t - st.lastStack > 2) {
    st.lastStack = t;
    return;
  }
  st.lastStack = -Infinity;
  st.readyAt = t + 6;
  sim.deal({
    source: 'Eclipse',
    effectId: ECLIPSE,
    type: 'physical',
    raw: (sim.isMelee ? 0.08 : 0.05) * sim.target.maxHp,
    tags: ITEM_PROC,
  });
  // The shield; with the eHP option on it's already part of eHP, so eHP+ skips it.
  const ad = bonus(sim.sheet, 'ad');
  sim.shield(sim.isMelee ? 150 + 0.4 * ad : 75 + 0.2 * ad, { source: 'Eclipse', effectId: ECLIPSE, inEhp: sim.opt<boolean>(ECLIPSE, 'shield') });
}
/** Eclipse procs: two stacking hits within 2 s, then a 6 s cooldown (attacks, ability hits and crowd control stack). */
function eclipseProcs(w: AnalyticWindow) {
  const events = w.attacks + w.abilityHits + w.cc;
  if (events < 2) return 0;
  return procs(events / 2, w, 6 + w.duration / events);
}
export const eclipse: ItemBehavior = {
  id: 6692,
  options: [
    { id: 'shield', label: 'Count Ever Rising Moon shield', type: 'boolean', default: true, affects: ['ehp'] },
  ],
  notes: [
    'A "cast instance" is approximated as all damage landing at the same moment (an attack with its on-hits, Q with its passive hit). Proc and damage-over-time ticks do not stack; crowd control does.',
    'The proc lands just after the hit that triggered it (in game, just before).',
    'eHP counts one shield (2 s duration, 6 s cooldown).',
  ],
  analytic: {
    damage: (ctx, w) => ({ physical: eclipseProcs(w) * (ctx.isMelee ? 0.08 : 0.05) * ctx.target.maxHealth }),
    restore: (ctx, w) => {
      const ad = bonus(ctx.sheet, 'ad');
      const amount = eclipseProcs(w) * (ctx.isMelee ? 150 + 0.4 * ad : 75 + 0.2 * ad);
      return [{ type: 'shield', amount, inEhp: ctx.opt<boolean>('shield') }];
    },
  },
  hooks: {
    onDamage(sim, d) {
      if (d.effectId === ECLIPSE || d.tags.includes('proc') || d.tags.includes('dot')) return;
      eclipseStack(sim);
    },
    onCC(sim) {
      eclipseStack(sim);
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('shield')) return undefined;
    const s = ctx.isMelee ? 150 + 0.4 * bonus(ctx.sheet, 'ad') : 75 + 0.2 * bonus(ctx.sheet, 'ad');
    return { shield: s, describe: () => [`Eclipse: ${fmt(s)} shield`] };
  },
};

// --------------------------------------------------------------- Hydra actives

/** "Deal 80% AD physical damage to enemies within a 450 radius in front of you." */
function crescent(id: number, itemName: string, activeName: string, cooldown: number, slowFor = 0): ActiveDef {
  const effectId = eid(id);
  const source = `${itemName} (${activeName})`;
  return {
    name: activeName,
    cooldown,
    targetsEnemy: true,
    cc: slowFor ? 1 : 0,
    cast(sim) {
      sim.deal({ source, effectId, type: 'physical', raw: 0.8 * sim.sheet.total.ad, tags: ITEM_AOE });
      if (slowFor) sim.applyCC('slow', slowFor);
    },
  };
}
const HYDRA_NOTES = [
  'Cleave only hits other enemies, so it deals nothing in a single-target fight.',
  'The active’s cast time (one attack windup) is ignored.',
];

// Ravenous Crescent (10 s) + Cleave.
const crescentAnalytic = (id: number): EffectAnalytic => ({
  aoe: true,
  damage: (ctx, w) => ({ physical: (w.itemActions[`item:${id}`] ?? 0) * 0.8 * ctx.sheet.total.ad }),
});
export const ravenousHydra: ItemBehavior = {
  id: 3074,
  notes: HYDRA_NOTES,
  analytic: crescentAnalytic(3074),
  active: crescent(3074, 'Ravenous Hydra', 'Ravenous Crescent', 10),
};

// Heretical Cleave (10 s) + Cleave.
export const profaneHydra: ItemBehavior = {
  id: 6698,
  notes: HYDRA_NOTES,
  analytic: crescentAnalytic(6698),
  active: crescent(6698, 'Profane Hydra', 'Heretical Cleave', 10),
};

// Breaking Shockwave (15 s): "... and slow them by 35% for 3 seconds. For each champion hit, gain 35%
// bonus movement speed decaying over 3 seconds." + Cleave.
export const stridebreaker: ItemBehavior = {
  id: 6631,
  notes: [...HYDRA_NOTES, 'Breaking Shockwave applies its slow (triggers slow-based effects); the movement speed is not part of any metric.'],
  analytic: crescentAnalytic(6631),
  active: crescent(6631, 'Stridebreaker', 'Breaking Shockwave', 15, 3),
};

// --------------------------------------------------------------- Experimental Hexplate

// Hexcharged: "Gain 30 ultimate haste."
// Overdrive: "Upon casting your ultimate ability, enter Overdrive to gain 50% (melee) / 25% (ranged)
// bonus attack speed and 20% (melee) / 10% (ranged) bonus movement speed for 8 seconds
// (30 second cooldown, starts on ultimate cast)."
const OVERDRIVE = 'item:3073:overdrive';
const OVERDRIVE_MELEE: Modifier[] = [{ stat: 'attackSpeed', op: 'add', value: 50, kind: 'buff' }];
const OVERDRIVE_RANGED: Modifier[] = [{ stat: 'attackSpeed', op: 'add', value: 25, kind: 'buff' }];
const overdriveState = simState(() => ({ readyAt: 0 }));
export const experimentalHexplate: ItemBehavior = {
  id: 3073,
  notes: ['Overdrive movement speed is not part of any metric.'],
  modifiers: () => [{ stat: 'ultimateHaste', op: 'add', value: 30, kind: 'item' }],
  analytic: {
    // Overdrive's uptime: 8 s per ultimate cast, at most one per 30 s.
    stats: (ctx, w) => {
      const up = Math.min(1, (8 * procs(w.castsBySlot.R ?? 0, w, 30)) / Math.max(1e-9, w.duration));
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: (ctx.isMelee ? 50 : 25) * up, kind: 'buff' }] : [];
    },
  },
  hooks: {
    onCast(sim, slot) {
      if (slot !== 'R') return;
      const st = sim.state(overdriveState);
      if (sim.t < st.readyAt) return;
      st.readyAt = sim.t + 30;
      sim.setBuff(OVERDRIVE, sim.isMelee ? OVERDRIVE_MELEE : OVERDRIVE_RANGED, 8);
    },
  },
};

// --------------------------------------------------------------- Spear of Shojin

// Dragonforce: "Gain 25 basic ability haste."
// Focused Will: "Dealing ability damage or pet damage from a non-innate ability cast instance, generates
// a stack of Focused Will for 6 seconds, stacking up to 4 times. For each stack, your ability, proc and
// pet damage originating from your ability cast instances deals 3% increased damage."
const SHOJIN = 'item:3161';
const focusedWillState = simState((sim) => {
  const n = sim.opt<number>(SHOJIN, 'startStacks');
  return { n, until: n > 0 ? sim.t + 6 : -1, lastByCast: new Map<number, number>() };
});
export const spearOfShojin: ItemBehavior = {
  id: 3161,
  options: [{
      id: 'startStacks',
      label: 'Focused Will stacks at fight start',
      type: 'number',
      default: 0,
      min: 0,
      max: 4,
      step: 1,
      affects: ['damage'],
      help: 'Stacks built by abilities just before the combo (they last 6 s).',
    }],
  notes: [
    'Focused Will amplifies champion ability damage (Q/W/E/R); item procs triggered by abilities are not amplified.',
    'A hit does not benefit from the stack it generates (as in game).',
  ],
  modifiers: () => [{ stat: 'basicAbilityHaste', op: 'add', value: 25, kind: 'item' }],
  analytic: {
    // A stack per ability cast (6 s, up to 4); a hit doesn't benefit from its own stack.
    amp: (ctx, w) => ({ ability: 0.03 * stacksOf(w.casts, w, 6, 4, ctx.opt<number>('startStacks')) }),
  },
  hooks: {
    amp(sim, inst) {
      if (!fromAbilityCast(inst)) return 0;
      const st = sim.state(focusedWillState);
      return st.until >= sim.t ? 0.03 * st.n : 0;
    },
    onDamage(sim, d) {
      if (!fromAbilityCast(d)) return;
      const st = sim.state(focusedWillState);
      // "Each cast instance can only grant one stack per second."
      const last = st.lastByCast.get(d.castId) ?? -99;
      if (d.castId > 0 && sim.t - last < 1) return;
      st.lastByCast.set(d.castId, sim.t);
      st.n = st.until >= sim.t ? Math.min(4, st.n + 1) : 1;
      st.until = sim.t + 6;
    },
  },
};

// --------------------------------------------------------------- Hubris

// Eminence: "Scoring a takedown against an enemy champion within 3 seconds of damaging them generates a
// permanent stack and grants you 15 (melee) / 10 (ranged) (+ 3 (melee) / 2 (ranged) per stack) bonus attack
// damage for 90 seconds."
export const hubris: ItemBehavior = {
  id: 6697,
  options: [
    { id: 'stacks', label: 'Eminence stacks (takedowns so far)', type: 'number', default: 0, min: 0, max: 50, step: 1, affects: ['damage'] },
    {
      id: 'active',
      label: 'Eminence active (takedown in the last 90 s)',
      type: 'boolean',
      default: false,
      affects: ['damage'],
    },
  ],
  modifiers: (ctx) => {
    if (!ctx.opt<boolean>('active')) return [];
    const n = ctx.opt<number>('stacks');
    return [{ stat: 'ad', op: 'add', kind: 'item', value: ctx.isMelee ? 15 + 3 * n : 10 + 2 * n }];
  },
};

// --------------------------------------------------------------- Overlord's Bloodmail

// Tyranny: "Gain bonus attack damage equal to 2.5% bonus health."
// Retribution: "Gain bonus attack damage equal to 0% – 10% (based on missing health; 1% per 7% missing,
// up to 70%) of your total attack damage from other sources."
export const overlordsBloodmail: ItemBehavior = {
  id: 2501,
  assumptions: ['selfHealthPct'],
  notes: ['Retribution reads the global "My current health" setting (1% per 7% missing health, up to 10%).'],
  modifiers: (ctx) => {
    const missing = Math.max(0, 100 - ctx.selfHealthPct);
    const retribution = Math.min(10, Math.floor(missing / 7 + 1e-9)) / 100;
    const mods: Modifier[] = [{ stat: 'ad', op: 'add', stage: 3, kind: 'item', value: (s) => 0.025 * bonus(s, 'health') }];
    if (retribution > 0) mods.push({ stat: 'ad', op: 'mul', stage: 4, value: 1 + retribution });
    return mods;
  },
};

// --------------------------------------------------------------- Endless Hunger

// Famine: "Gain 5 (+ 13% (melee) / 10% (ranged) bonus AD) ability haste."
// Feast: takedown omnivamp (ignored).
export const endlessHunger: ItemBehavior = {
  id: 2517,
  notes: ['Feast (omnivamp after a takedown) and tenacity are not part of any metric.'],
  // Stage 5: after every AD conversion and multiplier (Sterak's, Overlord's), so it sees final bonus AD.
  modifiers: (ctx) => {
    const ratio = ctx.isMelee ? 0.13 : 0.1;
    return [{ stat: 'abilityHaste', op: 'add', stage: 5, kind: 'item', value: (s) => 5 + ratio * bonus(s, 'ad') }];
  },
};

// --------------------------------------------------------------- Voltaic Cyclosword

// Energized: "Moving and basic attacking generates Energize stacks, up to 100."
// Galvanize: "Dealing ability damage to an enemy champion, with an ability cast instance, triggers the
// effects of Energized attacks against them if they are ready."
// Firmament: "When fully Energized, your next basic attack on-hit grants you 15 (melee) / 12 (ranged)
// lethality for 4 seconds and deals bonus physical damage equal to 8% (melee) / 6% (ranged) of the
// target's current health." Wiki: the lethality is granted before Firmament's damage, and the damage
// is applied before the triggering attack/ability.
const VOLTAIC = eid(6699);
const FIRMAMENT_BUFF = 'item:6699:firmament';
const FIRMAMENT_MELEE: Modifier[] = [{ stat: 'lethality', op: 'add', value: 15, kind: 'buff' }];
const FIRMAMENT_RANGED: Modifier[] = [{ stat: 'lethality', op: 'add', value: 12, kind: 'buff' }];
const firmamentRaw = (sim: SimApi) => (sim.isMelee ? 0.08 : 0.06) * Math.max(0, sim.target.hp);
const firmamentBuff = (sim: SimApi) => sim.setBuff(FIRMAMENT_BUFF, sim.isMelee ? FIRMAMENT_MELEE : FIRMAMENT_RANGED, 4);
export const voltaicCyclosword: ItemBehavior = {
  id: 6699,
  assumptions: ['movement'],
  notes: [
    'Energized: charged at fight start; movement charges it only under the "Moving" setting.',
    'Galvanize: Firmament triggered by ability damage lands just after that hit (in game, just before).',
  ],
  analytic: {
    onHit: true,
    damage: (ctx, w) => ({ physical: energizedProcs(ctx, w, 0, true) * (ctx.isMelee ? 0.08 : 0.06) * ctx.targetHp * ctx.target.maxHealth }),
    // Firmament's lethality: 4 s per proc.
    stats: (ctx, w) => {
      const up = Math.min(1, (4 * energizedProcs(ctx, w, 0, true)) / Math.max(1e-9, w.duration));
      return up > 0 ? [{ stat: 'lethality', op: 'add', value: (ctx.isMelee ? 15 : 12) * up, kind: 'buff' }] : [];
    },
  },
  hooks: {
    init(sim) {
      onEnergizedConsume(sim, (s) => {
        firmamentBuff(s);
        s.deal({ source: 'Voltaic Cyclosword', effectId: VOLTAIC, type: 'physical', raw: firmamentRaw(s), tags: ITEM_PROC });
      });
    },
    onAttack(sim, hit) {
      if (!energizedAttack(sim, hit)) return;
      firmamentBuff(sim);
      hit.addOnHit({ source: 'Voltaic Cyclosword', effectId: VOLTAIC, type: 'physical', raw: firmamentRaw(sim), tags: ONHIT_PROC });
    },
    onDamage(sim, d) {
      // Galvanize: ability damage spends a full charge on every Energized effect.
      if (fromAbilityCast(d)) energizedConsume(sim);
    },
  },
};

// --------------------------------------------------------------- Umbral Glaive

// Nightstalker: "After being not visible to enemies for at least 1 second, your next basic attack against
// a champion is empowered to deal 50 (+ 1.5 per 1 Lethality) bonus true damage on-hit."
// Blackout (wards) is not part of any metric.
const UMBRAL = eid(3179);
const nightstalkerState = simState((sim) => ({ on: sim.opt<boolean>(UMBRAL, 'unseen') }));
export const umbralGlaive: ItemBehavior = {
  id: 3179,
  options: [
    {
      id: 'unseen',
      label: 'Open the fight unseen (Nightstalker)',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'The first attack is empowered, e.g. coming out of a brush or fog of war.',
    },
  ],
  notes: ['Nightstalker empowers at most the first attack of the fight. Blackout (wards) is not modeled.'],
  analytic: {
    onHit: true,
    damage: (ctx, w) => ({ true: w.fresh && w.attacks > 0 && ctx.opt<boolean>('unseen') ? 50 + 1.5 * ctx.sheet.total.lethality : 0 }),
  },
  hooks: {
    onAttack(sim, hit) {
      if (!hit.isFirstAttack || !sim.state(nightstalkerState).on) return;
      hit.addOnHit({
        source: 'Umbral Glaive',
        effectId: UMBRAL,
        type: 'true',
        raw: 50 + 1.5 * sim.sheet.total.lethality,
        tags: ONHIT_PROC,
      });
    },
  },
};

// --------------------------------------------------------------- Bastionbreaker

// Shaped Charge: "Your next instance of ability damage to a champion or epic monster with a champion
// ability deals 40 (melee) / 20 (ranged) (+ 1.5 (melee) / 0.75 (ranged) per 1 lethality) bonus true
// damage." Cooldown 20 s. Sabotage (structures/epic monsters after a takedown) is ignored.
const BASTIONBREAKER = eid(2520);
const shapedChargeState = simState(() => ({ readyAt: 0 }));
export const bastionbreaker: ItemBehavior = {
  id: 2520,
  notes: ['Sabotage (turret/epic monster damage after a takedown) is not modeled.'],
  analytic: {
    damage: (ctx, w) => {
      const l = ctx.sheet.total.lethality;
      return { true: procs(w.abilityHits, w, 20) * (ctx.isMelee ? 40 + 1.5 * l : 20 + 0.75 * l) };
    },
  },
  hooks: {
    onDamage(sim, d) {
      if (!fromAbilityCast(d)) return;
      const st = sim.state(shapedChargeState);
      if (sim.t < st.readyAt) return;
      st.readyAt = sim.t + 20;
      const lethality = sim.sheet.total.lethality;
      sim.deal({
        source: 'Bastionbreaker',
        effectId: BASTIONBREAKER,
        type: 'true',
        raw: sim.isMelee ? 40 + 1.5 * lethality : 20 + 0.75 * lethality,
        tags: ITEM_PROC,
      });
    },
  },
};

// --------------------------------------------------------------- stats-complete

/** Items whose passives don't touch any current metric: fully modeled by stats. */
const statsComplete = (id: number, note: string): ItemBehavior => ({ id, statsComplete: true, notes: [note] });

export const fighterStatsComplete: ItemBehavior[] = [
  statsComplete(6609, 'Hackshorn (Grievous Wounds) is not part of any metric.'),
  abilityDamageSlow(
    6694,
    'Bitter Cold (slow at or below 50% health) is not part of any metric, but counts as a slow for slow-triggered effects.',
    (t) => t.hp <= 0.5 * t.maxHp,
  ),
  statsComplete(3142, 'Wraith Step (active) and Haunt are movement speed only.'),
  statsComplete(6695, 'Shield Reaver (reduces enemy shields) is not modeled: enemy shields are not simulated.'),
  statsComplete(6696, 'Flux (ultimate refund on takedown) is ignored in a single-target fight.'),
  statsComplete(3814, 'Annul (spell shield) is not part of any metric.'),
  statsComplete(3026, "Rebirth (revive) does not count toward eHP: it's a second life, not extra health in one fight."),
];
