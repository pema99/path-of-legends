/**
 * Items whose passives deal or amplify damage.
 * Each value is transcribed from the wiki's Module:ItemData (patch in meta.json).
 */
import { bonus, simState, type SimApi, type SimHooks } from '../../engine/types';
import { attackProcs, covered, nextAttacks, procs, rampStacks } from '../../engine/analytic';
import type { AnalyticWindow, EffectAnalytic } from '../../engine/types';
import type { ItemBehavior } from './types';

const eid = (id: number) => `item:${id}`;


// "Colossal Consumption: ... deal 70 (+6% maximum health) bonus physical damage on-hit
//  and grant permanent bonus health equal to 10% of that amount (30 s cooldown per target)."
const heartsteelState = simState((sim) => ({ readyAt: sim.opt<boolean>(eid(3084), 'charged') ? 0 : 3 }));
export const heartsteel: ItemBehavior = {
  id: 3084,
  options: [
    {
      id: 'stackHp',
      label: 'Bonus health already gained from stacks',
      type: 'number',
      default: 300,
      min: 0,
      max: 3000,
      step: 25,
      affects: ['damage', 'ehp'],
    },
    {
      id: 'charged',
      label: 'Charged at fight start',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Heartsteel needs 3 s near the target to charge. Off: first proc available at 3 s.',
    },
  ],
  notes: ['Health gained from a proc during the fight is not added until the next fight.'],
  modifiers: (ctx) => [{ stat: 'health', op: 'add', value: ctx.opt<number>('stackHp'), kind: 'item' }],
  analytic: {
    onHit: true,
    damage: (ctx, w) => ({ physical: attackProcs(w, 30, ctx.opt<boolean>('charged')) * (70 + 0.06 * ctx.sheet.total.health) }),
  },
  hooks: {
    onAttack(sim, hit) {
      const st = sim.state(heartsteelState);
      if (sim.t < st.readyAt) return;
      st.readyAt = sim.t + 30;
      hit.addOnHit({
        source: 'Heartsteel',
        effectId: eid(3084),
        type: 'physical',
        raw: 70 + 0.06 * sim.sheet.total.health,
        tags: ['onHit', 'item', 'proc'],
      });
    },
  },
};

// Immolate (shared by Sunfire Aegis and Hollow Radiance).
const immolate = (id: number, base: number, ratio: number): ItemBehavior => {
  const source = id === 3068 ? 'Sunfire Aegis' : 'Hollow Radiance';
  const effectId = eid(id);
  return {
    id,
    notes: [
      'Immolate is assumed active for the whole fight, with the target always in range. First tick at 1 s.',
      'Ticks are skipped while the target is untargetable (e.g. Devoured).',
    ],
    // A tick every second (the first at 1 s).
    analytic: { aoe: true, damage: (ctx, w) => ({ magic: (w.fresh ? Math.floor(w.duration) : w.duration) * (base + ratio * bonus(ctx.sheet, 'health')) }) },
    hooks: {
      periodic: {
        interval: 1,
        fn(sim) {
          if (!sim.target.targetable) return;
          sim.deal({
            source,
            effectId,
            type: 'magic',
            raw: base + ratio * bonus(sim.sheet, 'health'),
            tags: ['item', 'aoe', 'dot'],
          });
        },
      },
    },
  };
};

// "Deal 20 (+1.5% bonus health) magic damage every second"
export const sunfireAegis = immolate(3068, 20, 0.015);
// "Deal 15 (+1% bonus health) magic damage every second"
export const hollowRadiance: ItemBehavior = {
  ...immolate(6664, 15, 0.01),
  notes: [
    ...(immolate(6664, 15, 0.01).notes ?? []),
    'Desolate (eruption on takedown) is not modeled: kills are outside the scope of a single-target fight.',
  ],
};

/** Unending Despair drains in the window (every 4 s, the first at 4 s). */
const drains = (w: AnalyticWindow) => (w.fresh ? Math.floor(w.duration / 4) : w.duration / 4);

// "Every 4 seconds after entering combat with champions ... deal magic damage equal to 3% of your bonus health"
export const unendingDespair: ItemBehavior = {
  id: 2502,
  notes: ['First drain at 4 s into combat.'],
  analytic: {
    aoe: true,
    damage: (ctx, w) => ({ magic: drains(w) * 0.03 * bonus(ctx.sheet, 'health') }),
    restore: (ctx, w) => [{ type: 'heal', amount: 2.5 * ctx.mult('magic') * drains(w) * 0.03 * bonus(ctx.sheet, 'health') }],
  },
  hooks: {
    periodic: {
      interval: 4,
      fn(sim) {
        if (!sim.target.targetable) return;
        const final = sim.deal({
          source: 'Unending Despair',
          effectId: eid(2502),
          type: 'magic',
          raw: 0.03 * bonus(sim.sheet, 'health'),
          tags: ['item', 'aoe'],
        });
        sim.heal(2.5 * final, { source: 'Unending Despair', effectId: eid(2502) });
      },
    },
  },
};

// "Dealing magic damage to an enemy champion with a champion ability applies a stack of Vile Decay
//  for 6 s, stacking up to 4 times. Each stack inflicts 7.5% magic resistance reduction."
const bloodletterState = simState((sim) => ({ preApplied: sim.opt<string>(eid(8010), 'mode') === 'pre' }));
export const bloodlettersCurse: ItemBehavior = {
  id: 8010,
  options: [
    {
      id: 'mode',
      label: 'Vile Decay stacks',
      type: 'select',
      default: 'pre',
      choices: [
        { value: 'pre', label: 'Pre-applied (4 stacks, −30% MR)' },
        { value: 'sim', label: 'Simulated from 0' },
      ],
      affects: ['damage'],
    },
  ],
  analytic: {
    // Pre-applied: 4 stacks. Built: a stack per ability hit, each lasting 6 s (hits per second × 6, up to 4).
    shred: (ctx, type, w) =>
      type === 'magic' ? { pct: 0.075 * (ctx.opt<string>('mode') === 'pre' ? 4 : Math.min(4, (w.abilityHits / Math.max(1e-9, w.duration)) * 6)) } : undefined,
  },
  hooks: {
    resistReduction(sim, type) {
      if (type !== 'magic') return undefined;
      const stacks = sim.state(bloodletterState).preApplied ? 4 : sim.target.getStacks('vileDecay');
      return { pct: 0.075 * stacks };
    },
    onDamage(sim, d) {
      if (d.type === 'magic' && d.tags.includes('ability')) sim.target.addStacks('vileDecay', 1, 4, 6);
    },
  },
};

// Dark Seal (starter, 350 g): "For every stack, gain 4 ability power, up to 40 at maximum stacks."
// Glory: 2 stacks per kill, 1 per assist, max 10; lose 5 on death.
export const darkSeal: ItemBehavior = {
  id: 1082,
  options: [
    { id: 'stacks', label: 'Glory stacks', type: 'number', default: 10, min: 0, max: 10, step: 1, affects: ['damage'] },
  ],
  modifiers: (ctx) => [{ stat: 'ap', op: 'add', value: 4 * ctx.opt<number>('stacks'), kind: 'item' }],
};

// "For every stack, gain 5 ability power, up to 125 at maximum stacks."
export const mejais: ItemBehavior = {
  id: 3041,
  options: [
    { id: 'stacks', label: 'Glory stacks', type: 'number', default: 10, min: 0, max: 25, step: 1, affects: ['damage'] },
  ],
  notes: ['Movement speed at 10+ stacks is not part of any metric.'],
  modifiers: (ctx) => [{ stat: 'ap', op: 'add', value: 5 * ctx.opt<number>('stacks'), kind: 'item' }],
};

// Torment: ability damage burns for 1% max health magic damage every 0.5 s over 3 s.
// Suffering: +2% damage per second in combat with champions, up to 6%.
const LIANDRYS = eid(6653);
const liandryState = simState(() => ({ until: -1, ticking: false }));
export const liandrys: ItemBehavior = {
  id: 6653,
  options: [{
      id: 'startStacks',
      label: 'Suffering stacks at fight start',
      type: 'number',
      default: 0,
      min: 0,
      max: 3,
      step: 1,
      affects: ['damage'],
      help: 'Seconds of combat already built up before the combo (one stack each); one more each second in combat.',
    }],
  notes: ['Burn refreshes on re-application (no stacking), matching in-game behavior.'],
  analytic: {
    amp: (ctx, w) => ({ all: 0.02 * rampStacks(w, ctx.opt<number>('startStacks'), 3) }),
    damage: (ctx, w) => ({ magic: 2 * 0.01 * ctx.target.maxHealth * covered(w.abilityHits, w, 3) }),
  },
  hooks: {
    amp: (sim) => 0.02 * Math.min(3, sim.opt<number>(LIANDRYS, 'startStacks') + Math.floor(sim.combatTime)),
    onDamage(sim, d) {
      if (!d.tags.includes('ability') || d.effectId === LIANDRYS) return;
      const st = sim.state(liandryState);
      st.until = sim.t + 3;
      if (st.ticking) return;
      st.ticking = true;
      const tick = () => {
        sim.deal({
          source: "Liandry's Torment",
          effectId: LIANDRYS,
          type: 'magic',
          raw: 0.01 * sim.target.maxHp,
          tags: ['item', 'dot'],
        });
        if (sim.t + 0.5 <= st.until + 1e-9) sim.schedule(0.5, tick, 'dot');
        else st.ticking = false;
      };
      sim.schedule(0.5, tick, 'dot');
    },
  },
};

// Void Corruption: +2% damage per second in combat with champions, up to 8%.
// Void Infusion: gain ability power equal to 2% bonus health.
const RIFTMAKER = eid(4633);
export const riftmaker: ItemBehavior = {
  id: 4633,
  options: [
    {
      id: 'startStacks',
      label: 'Void Corruption stacks at fight start',
      type: 'number',
      default: 0,
      min: 0,
      max: 4,
      step: 1,
      affects: ['damage'],
      help: 'Stacks already built before the combo (e.g. from trading); one more each second in combat.',
    },
  ],
  modifiers: () => [{ stat: 'ap', op: 'add', stage: 3, kind: 'item', value: (s) => 0.02 * bonus(s, 'health') }],
  analytic: {
    amp: (ctx, w) => ({ all: 0.02 * rampStacks(w, ctx.opt<number>('startStacks'), 4) }),
    // Omnivamp once at 4 stacks: the share of the window spent there.
    stats: (ctx, w) => {
      const start = ctx.opt<number>('startStacks');
      const full = w.fresh ? Math.max(0, w.duration - Math.max(0, 4 - start)) / Math.max(1e-9, w.duration) : 1;
      return full > 0 ? [{ stat: 'omnivamp', op: 'add', value: (ctx.isMelee ? 10 : 6) * full, kind: 'buff', source: 'Riftmaker' }] : [];
    },
  },
  hooks: {
    amp: (sim) => 0.02 * Math.min(4, sim.opt<number>(RIFTMAKER, 'startStacks') + Math.floor(sim.combatTime)),
    onDamage(sim, d) {
      if (sim.opt<number>(RIFTMAKER, 'startStacks') + Math.floor(sim.combatTime) < 4) return;
      sim.heal((sim.isMelee ? 0.1 : 0.06) * d.final, { source: 'Riftmaker', effectId: RIFTMAKER, power: false });
    },
  },
};

// "Increase your ability power by 30%."
export const rabadons: ItemBehavior = {
  id: 3089,
  modifiers: () => [{ stat: 'ap', op: 'mul', value: 1.3, stage: 4 }],
};

// "Enemy champions within 700 units become cursed, receiving 12% increased magic damage post-mitigation."
export const abyssalMask: ItemBehavior = {
  id: 8020,
  notes: ['Target assumed within 700 units.'],
  analytic: { amp: () => ({ magic: 0.12 }) },
  hooks: {
    amp: (_sim, inst) => (inst.type === 'magic' ? 0.12 : 0),
  },
};

// Cleave: 1% (melee) max health bonus physical on-hit; active empowers to 4% (10 s cooldown).
const TITANIC = eid(3748);
const titanicState = simState(() => ({ armedUntil: -1 }));
export const titanicHydra: ItemBehavior = {
  id: 3748,
  notes: [
    'Titanic Crescent (active) empowers the next attack within 10 s; its cooldown starts after that attack. Cleave splash to other enemies is ignored.',
  ],
  analytic: {
    onHit: true,
    damage: (ctx, w) => {
      const k = ctx.isMelee ? 1 : 0.5;
      const empowered = Math.min(w.attacks, w.itemActions[`item:${3748}`] ?? 0);
      return { physical: (0.01 * w.attacks + 0.03 * empowered) * k * ctx.sheet.total.health };
    },
  },
  active: {
    name: 'Titanic Crescent',
    cooldown: 10,
    targetsEnemy: true,
    cast(sim) {
      sim.state(titanicState).armedUntil = sim.t + 10;
    },
  },
  hooks: {
    onAttack(sim, hit) {
      const st = sim.state(titanicState);
      const empowered = sim.t <= st.armedUntil;
      if (empowered) {
        st.armedUntil = -1;
        sim.restartCooldown(`item:${3748}`); // "starts after using the empowered attack"
      }
      const pct = (empowered ? 0.04 : 0.01) * (sim.isMelee ? 1 : 0.5);
      hit.addOnHit({
        source: empowered ? 'Titanic Hydra (Crescent)' : 'Titanic Hydra',
        effectId: TITANIC,
        type: 'physical',
        raw: pct * sim.sheet.total.health,
        tags: ['onHit', 'item'],
      });
    },
  },
};

// "Basic attacks deal 15 (+15% AP) bonus magic damage on-hit."
const NASHORS = eid(3115);
export const nashors: ItemBehavior = {
  id: 3115,
  analytic: { onHit: true, damage: (ctx, w) => ({ magic: w.attacks * (15 + 0.15 * ctx.sheet.total.ap) }) },
  hooks: {
    onAttack(sim, hit) {
      hit.addOnHit({
        source: "Nashor's Tooth",
        effectId: NASHORS,
        type: 'magic',
        raw: 15 + 0.15 * sim.sheet.total.ap,
        tags: ['onHit', 'item'],
      });
    },
  },
};

/**
 * Spellblade procs over a window: an attack after each cast, at most one per 1.5 s. Along a
 * combo: a cast arms it only when it is off cooldown; the next attack (or strike) spends it.
 */
export function spellbladeProcs(w: AnalyticWindow) {
  if (!w.castTimes || !w.attackTimes) {
    if (w.fresh) return procs(nextAttacks(w.casts, w, w.attacks), w, 1.5);
    // A cast arms it only off cooldown: at c armed attacks a second, p = c (1 − 1.5 p).
    const c = nextAttacks(w.casts, w, w.attacks) / w.duration;
    return (w.duration * c) / (1 + 1.5 * c);
  }
  // Attacks carry their on-hit effectiveness (a strike at 50% procs it at 50%).
  // Attacks spend it when they land (a cast while one is in flight arms it for that one).
  const land = w.attackLand ?? 0;
  const autos = new Set(w.autoTimes ?? []);
  const ev: [number, number][] = w.attackTimes.map((t, k) => [autos.has(t) ? t + land : t, w.attackWeights?.[k] ?? 1]);
  for (const ts of Object.values(w.castTimes)) for (const t of ts ?? []) ev.push([t, 0]);
  // Ties: the cast comes first (an attack right after a cast at the same moment is empowered).
  ev.sort((a, b) => a[0] - b[0] || Number(a[1] > 0) - Number(b[1] > 0));
  let armedUntil = -1;
  let readyAt = 0;
  let n = 0;
  for (const [t, weight] of ev)
    if (weight === 0) {
      if (t >= readyAt) armedUntil = t + 10;
    } else if (t <= armedUntil) {
      armedUntil = -1;
      readyAt = t + 1.5;
      n += weight;
    }
  return n;
}

/** Spellblade's closed form: `ratio` × base AD physical per proc. */
export const spellbladeAnalytic = (ratio: number): EffectAnalytic => ({
  onHit: true,
  damage: (ctx, w) => ({ physical: spellbladeProcs(w) * ratio * ctx.sheet.base.ad }),
});

/** Spellblade: after an ability, the next attack within 10 s gets bonus on-hit (1.5 s cooldown). */
function spellblade(
  id: number,
  name: string,
  baseAdRatio: number,
  onProc?: (sim: SimApi) => void,
): Pick<SimHooks, 'onCast' | 'onAttack'> {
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
      hit.addOnHit({
        source: name,
        effectId,
        type: 'physical',
        raw: baseAdRatio * sim.sheet.base.ad,
        tags: ['onHit', 'item', 'proc'],
      });
      onProc?.(sim);
    },
  };
}

// "After using an ability, your next basic attack within 10 s deals 150% base AD bonus physical damage on-hit"
export const icebornGauntlet: ItemBehavior = {
  id: 6662,
  notes: ['The frost field slow is not part of any metric, but counts as a slow for slow-triggered effects.'],
  analytic: spellbladeAnalytic(1.5),
  hooks: spellblade(6662, 'Iceborn Gauntlet', 1.5, (sim) => sim.applyCC('slow', 2)),
};

// Bloodsong: Spellblade 100% base AD; inflicts Expose Weakness (8% melee / 5% ranged increased damage) for 4 s.
export const bloodsong: ItemBehavior = {
  id: 3877,
  analytic: {
    ...spellbladeAnalytic(1.0),
    // Expose Weakness: +8% (melee) / 5% damage for 4 s after each proc.
    amp: (ctx, w) => ({ all: (ctx.isMelee ? 0.08 : 0.05) * Math.min(1, covered(spellbladeProcs(w), w, 4) / Math.max(1e-9, w.duration)) }),
  },
  hooks: {
    // Expose Weakness is inflicted by the hit, so it amplifies later damage, not the hit itself.
    ...spellblade(3877, 'Bloodsong', 1.0, (sim) => sim.schedule(0, () => sim.target.setDebuff('exposeWeakness', 4))),
    amp: (sim) => (sim.target.hasDebuff('exposeWeakness') ? (sim.isMelee ? 0.08 : 0.05) : 0),
  },
};

// Shipwrecker: up to 100 Momentum; attacks consume it for 0–40 (+0–100% base AD) bonus physical damage.
export const deadMansPlate: ItemBehavior = {
  id: 3742,
  options: [
    {
      id: 'momentum',
      label: 'Momentum at fight start',
      type: 'number',
      default: 100,
      min: 0,
      max: 100,
      step: 5,
      affects: ['damage'],
    },
  ],
  notes: ['Only the first attack uses Momentum; it does not rebuild during the fight.'],
  analytic: {
    onHit: true,
    damage: (ctx, w) => ({ physical: w.fresh && w.attacks > 0 ? (ctx.opt<number>('momentum') / 100) * (40 + ctx.sheet.base.ad) : 0 }),
  },
  hooks: {
    onAttack(sim, hit) {
      if (!hit.isFirstAttack) return;
      const m = sim.opt<number>(eid(3742), 'momentum') / 100;
      hit.addOnHit({
        source: "Dead Man's Plate",
        effectId: eid(3742),
        type: 'physical',
        raw: m * (40 + sim.sheet.base.ad),
        tags: ['onHit', 'item'],
      });
    },
  },
};

// Fanfare: slowing or immobilizing a champion grants 30% (melee) / 20% (ranged) bonus attack speed
// for 8 (melee) / 4 (ranged) seconds.
export const bandlepipes: ItemBehavior = {
  id: 2524,
  notes: ['Ally attack speed and the movement speed bonus are not modeled.'],
  analytic: {
    stats: (ctx, w) => {
      const up = Math.min(1, covered(w.cc, w, ctx.isMelee ? 8 : 4) / Math.max(1e-9, w.duration));
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: (ctx.isMelee ? 30 : 20) * up, kind: 'buff', source: 'Bandlepipes' }] : [];
    },
  },
  hooks: {
    onCC(sim, kind) {
      if (kind === 'silence') return; // "slowing or immobilizing"
      sim.setBuff('bandlepipes', [{ stat: 'attackSpeed', op: 'add', value: sim.isMelee ? 30 : 20, kind: 'buff' }], sim.isMelee ? 8 : 4);
    },
  },
};
