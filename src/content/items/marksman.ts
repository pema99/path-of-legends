/**
 * Marksman items. See DESIGN.md §7.1 for conventions.
 * Values are transcribed from the wiki's Module:ItemData (current patch, see meta.json).
 */
import { champions } from '../../data';
import { statAtLevel } from '../../engine/stats';
import {
  attacksPerSecond,
  bonus,
  simState,
  type AnalyticContext,
  type AttackHit,
  type TargetProfile,
  type DamageTag,
  type Modifier,
  type SimApi,
  BASE_CRIT_DAMAGE,
} from '../../engine/types';
import { procs, stacksOf, uptime } from '../../engine/analytic';
import { fmt } from '../util';
import { energizedAttack, energizedProcs, onEnergizedConsume } from './energized';
import { spellbladeProcs } from './offense';
import type { ItemBehavior } from './types';

const BOTRK = 'item:3153';
const KRAKEN = 'item:6672';
const GUINSOO = 'item:3124';
const TERMINUS = 'item:3302';
const WITS_END = 'item:3091';
const STATIKK = 'item:3087';
const RFC = 'item:3094';
const STORMRAZOR = 'item:3095';
const YUN_TAL = 'item:3032';
const FIENDHUNTER = 'item:2512';
const HEXOPTICS = 'item:2523';
const ESSENCE_REAVER = 'item:3508';

const ON_HIT: DamageTag[] = ['onHit', 'item'];
const ON_HIT_PROC: DamageTag[] = ['onHit', 'item', 'proc'];
/** Kraken Slayer's proc is tagged basic damage on the wiki (Hexoptics amplifies it). */
const KRAKEN_TAGS: DamageTag[] = ['onHit', 'item', 'proc'];
/** Fiendhunter's extra critical strike damage: part of the basic attack itself. */
const FIENDHUNTER_CRIT_TAGS: DamageTag[] = ['item'];
const FIENDHUNTER_TRUE_TAGS: DamageTag[] = ['item', 'proc'];

/** Wiki `{{rd|...|levels=1;9 to N}}`: flat until level 8, then +perLevel from level 9. */
const fromLevel9 = (base: number, perLevel: number, level: number, maxLevel: number) =>
  base + perLevel * Math.max(0, Math.min(level, maxLevel) - 8);

// ---------------------------------------------------------------- Phantom Hit support
//
// Guinsoo's Phantom Hit "applies on-hit effects" a second time. The engine can't re-run
// other effects' onAttack hooks, so:
//  - on-hit items in this file register a function that re-applies their full on-hit
//    effect (damage recomputed at the Phantom Hit, plus their stack side effects);
//  - other on-hit damage from the triggering attack (Nashor's, champion passives) is
//    re-dealt as recorded, excluding one-shot procs (tagged 'proc': Spellblade, Energized,
//    Grasp...), which the wiki says are consumed by the first strike.

type OnHitFn = (sim: SimApi, out: AttackHit) => void;
const onHitRegistry = simState(() => ({ fns: [] as OnHitFn[] }));
/** Effects whose on-hits are re-applied through the registry, not copied. */
const REGISTERED = new Set([BOTRK, KRAKEN, GUINSOO, TERMINUS, WITS_END]);
const registerOnHit = (fn: OnHitFn) => (sim: SimApi) => {
  sim.state(onHitRegistry).fns.push(fn);
};

// ------------------------------------------------------------- Blade of the Ruined King

// Mist's Edge: "Basic attacks deal bonus physical damage on-hit equal to 9% (melee) / 6% (ranged)
//  of the target's current health."
// Clawing Shadows: "Basic attacks on-hit against enemy champions apply a stack for 6 seconds,
//  stacking up to 3 times. The third stack consumes them all to slow the target by 30% for 1 second."
const botrkState = simState(() => ({ stacks: 0, until: -1, readyAt: 0 }));
const botrkOnHit: OnHitFn = (sim, out) => {
  // Damage is calculated at the start of the damage event (before this attack's damage).
  out.addOnHit({
    source: 'Blade of the Ruined King',
    effectId: BOTRK,
    type: 'physical',
    raw: (sim.isMelee ? 0.09 : 0.06) * Math.max(0, sim.target.hp),
    tags: ON_HIT,
  });
  const st = sim.state(botrkState);
  if (sim.t < st.readyAt) return; // Clawing Shadows: 15 s cooldown after the slow
  if (sim.t > st.until) st.stacks = 0;
  st.until = sim.t + 6;
  if (++st.stacks >= 3) {
    st.stacks = 0;
    st.until = -1;
    st.readyAt = sim.t + 15;
    sim.applyCC('slow', 1);
  }
};
export const bladeOfTheRuinedKing: ItemBehavior = {
  id: 3153,
  notes: [
    'Clawing Shadows applies its slow (it can trigger slow-based effects such as Bandlepipes).',
  ],
  analytic: {
    onHit: true,
    damage: (ctx, w) => ({ physical: w.attacks * (ctx.isMelee ? 0.09 : 0.06) * ctx.targetHp * ctx.target.maxHealth }),
  },
  hooks: {
    init: registerOnHit(botrkOnHit),
    onAttack: botrkOnHit,
  },
};

// ------------------------------------------------------------------------ Kraken Slayer

// Bring It Down: "Basic attacks on-hit (melee) / on-attack (ranged) grant a stack for 4 seconds,
//  up to 2 stacks. At 2 stacks, the next basic attack consumes all stacks to deal 150–210
//  (levels 1;9 to 20) (ranged: ×0.8) bonus physical damage on-hit, increased by 0%–75% (based on
//  target's missing health)."
const krakenState = simState(() => ({ stacks: 0, last: -99 }));
export const krakenSlayer: ItemBehavior = {
  id: 6672,
  notes: [
    'The missing-health bonus is linear (0% at full health, 75% at 0 health), using health before the attack lands.',
    "Guinsoo's Phantom Hit grants a stack but never the empowered hit (wiki).",
  ],
  analytic: {
    onHit: true,
    basic: true,
    // Every 3rd attack.
    damage: (ctx, w) => {
      const n = w.fresh ? Math.floor(w.attacks / 3) : w.attacks / 3;
      return { physical: n * (ctx.isMelee ? 1 : 0.8) * fromLevel9(150, 5, ctx.level, 20) * (1 + 0.75 * (1 - ctx.targetHp)) };
    },
  },
  hooks: {
    init: registerOnHit((sim) => {
      const st = sim.state(krakenState);
      if (sim.t - st.last > 4) st.stacks = 0;
      st.stacks = Math.min(2, st.stacks + 1);
      st.last = sim.t;
    }),
    onAttack(sim, hit) {
      const st = sim.state(krakenState);
      if (sim.t - st.last > 4) st.stacks = 0;
      st.last = sim.t;
      if (st.stacks < 2) {
        st.stacks++;
        return;
      }
      st.stacks = 0;
      const t = sim.target;
      const missing = Math.min(1, Math.max(0, 1 - t.hp / t.maxHp));
      hit.addOnHit({
        source: 'Kraken Slayer',
        effectId: KRAKEN,
        type: 'physical',
        raw: (sim.isMelee ? 1 : 0.8) * fromLevel9(150, 5, sim.level, 20) * (1 + 0.75 * missing),
        tags: KRAKEN_TAGS,
      });
    },
  },
};

// -------------------------------------------------------------------- Guinsoo's Rageblade

// Wrath: "Basic attacks deal 30 bonus magic damage on-hit."
// Seething Strike: "Basic attacks on-attack grant 8% bonus attack speed for 4 seconds, stacking up
//  to 4 times. At maximum stacks, basic attacks on-attack also grant a Phantom stack for 4 seconds,
//  up to 2 stacks. At 2 Phantom stacks, the next basic attack consumes all of those stacks on-attack
//  to trigger a Phantom Hit that applies on-hit effects to the target after a 0.15-second delay."
// (V26.14: Phantom stacks only once all 4 attack speed stacks are active: first Phantom Hit on the 7th attack.)
const guinsooAs: Modifier[][] = [0, 1, 2, 3, 4].map((n) => [
  { stat: 'attackSpeed', op: 'add', value: 8 * n, kind: 'buff', source: "Guinsoo's Rageblade" },
]);
const wrath: OnHitFn = (_sim, out) =>
  out.addOnHit({ source: "Guinsoo's Rageblade", effectId: GUINSOO, type: 'magic', raw: 30, tags: ON_HIT });

interface GuinsooState {
  stacks: number;
  phantom: number;
  last: number;
  pending: AttackHit | null;
  sink: AttackHit;
  fire: () => void;
}
const guinsooState = simState((sim): GuinsooState => {
  const st: GuinsooState = {
    stacks: 0,
    phantom: 0,
    last: -99,
    pending: null,
    // Phantom Hit on-hits are dealt directly.
    sink: { isFirstAttack: false, onHits: [], addOnHit: (inst) => void sim.deal(inst) },
    fire: () => phantomHit(sim, st),
  };
  return st;
});

function phantomHit(sim: SimApi, st: GuinsooState) {
  const hit = st.pending;
  st.pending = null;
  if (!sim.target.targetable) return;
  // On-hits recorded on the triggering attack.
  if (hit)
    for (const inst of hit.onHits)
      if (!REGISTERED.has(inst.effectId) && inst.tags.includes('onHit') && !inst.tags.includes('proc')) sim.deal(inst);
  for (const fn of sim.state(onHitRegistry).fns) fn(sim, st.sink);
}

export const guinsoosRageblade: ItemBehavior = {
  id: 3124,
  notes: [
    'Phantom Hit re-applies on-hit damage: on-hit items from the marksman set are fully re-applied (including their stacks); other on-hit damage of the triggering attack is repeated as dealt, without side effects such as champion passive stacks. One-shot procs (Spellblade, Energized) are not repeated.',
  ],
  analytic: {
    onHit: true,
    late: true,
    // Wrath on every attack; Phantom Hit every 3rd attack after 4 stacks repeats the attack's on-hit damage.
    damage: (ctx, w) => {
      const phantom = w.fresh ? Math.max(0, Math.floor((w.attacks - 4) / 3)) : w.attacks / 3;
      const perAttack = w.attacks > 0 ? ctx.dealtOnHit / w.attacks : 0;
      return { magic: (w.attacks + phantom) * 30, true: (phantom * perAttack) / ctx.mult('true') };
    },
    stats: (_ctx, w) => {
      const n = stacksOf(w.attacks, w, 4, 4);
      return n > 0 ? [{ stat: 'attackSpeed', op: 'add', value: 8 * n, kind: 'buff', source: "Guinsoo's Rageblade" }] : [];
    },
  },
  hooks: {
    init: registerOnHit(wrath),
    onAttack(sim, hit) {
      wrath(sim, hit);
      const st = sim.state(guinsooState);
      if (sim.t - st.last > 4) {
        st.stacks = 0;
        st.phantom = 0;
      }
      st.last = sim.t;
      if (st.stacks < 4) st.stacks++;
      else if (st.phantom < 2) st.phantom++;
      else {
        st.phantom = 0;
        st.pending = hit;
        sim.schedule(0.15, st.fire);
      }
      sim.setBuff(GUINSOO, guinsooAs[st.stacks], 4);
    },
  },
};

// ------------------------------------------------------------------------------- Terminus

// Shadow: "Basic attacks deal 30 (+10% bonus AD) (+10% AP) bonus magic damage on-hit."
// Juxtaposition: "Basic attacks on-hit against champions alternate between Light and Dark hits,
//  each one granting a bonus for 5 seconds that stacks up to 3 times. Light hits grant 6–8 (levels
//  1;11;14) bonus armor and bonus magic resistance while Dark hits grant 10% armor penetration and
//  magic penetration."
const lightPerStack = (level: number) => (level >= 14 ? 8 : level >= 11 ? 7 : 6);
/** Dark penetration (the engine stacks % penetration multiplicatively with other sources). */
const penMods = (pen: number): Modifier[] =>
  (['armorPenPct', 'magicPenPct'] as const).map((stat) => ({
    stat,
    op: 'add',
    stage: 3,
    kind: 'buff',
    source: 'Terminus',
    value: pen,
  }));
const darkMods: Modifier[][] = [0, 1, 2, 3].map((n) => penMods(10 * n));

interface TerminusState {
  nextLight: boolean;
  light: number;
  lightUntil: number;
  dark: number;
  darkUntil: number;
  lightMods: Modifier[][];
  /** Hits awaiting their Juxtaposition bonus (applied after the hit resolves). */
  queued: number;
  apply: () => void;
}
const terminusState = simState((sim): TerminusState => {
  const per = lightPerStack(sim.level);
  const st: TerminusState = {
    nextLight: true,
    light: 0,
    lightUntil: -1,
    dark: 0,
    darkUntil: -1,
    lightMods: [0, 1, 2, 3].map((n) => [
      { stat: 'armor', op: 'add', value: per * n, kind: 'buff', source: 'Terminus' },
      { stat: 'mr', op: 'add', value: per * n, kind: 'buff', source: 'Terminus' },
    ]),
    queued: 0,
    apply: () => {
      for (; st.queued > 0; st.queued--) {
        if (st.nextLight) {
          st.light = sim.t > st.lightUntil ? 1 : Math.min(3, st.light + 1);
          st.lightUntil = sim.t + 5;
          sim.setBuff('terminus:light', st.lightMods[st.light], 5);
        } else {
          st.dark = sim.t > st.darkUntil ? 1 : Math.min(3, st.dark + 1);
          st.darkUntil = sim.t + 5;
          sim.setBuff('terminus:dark', darkMods[st.dark], 5);
        }
        st.nextLight = !st.nextLight;
      }
    },
  };
  return st;
});
const terminusOnHit: OnHitFn = (sim, out) => {
  const s = sim.sheet;
  out.addOnHit({
    source: 'Terminus',
    effectId: TERMINUS,
    type: 'magic',
    raw: 30 + 0.1 * bonus(s, 'ad') + 0.1 * s.total.ap,
    tags: ON_HIT,
  });
  const st = sim.state(terminusState);
  if (st.queued++ === 0) sim.schedule(0, st.apply);
};
export const terminus: ItemBehavior = {
  id: 3302,
  options: [
    {
      id: 'lightStacks',
      label: 'Max Light stacks in eHP (+18–24 armor and MR)',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Juxtaposition ramps during the fight, starting with a Light hit; each bonus applies after the hit that grants it.',
    'Dark penetration stacks multiplicatively with other % penetration.',
  ],
  analytic: {
    onHit: true,
    damage: (ctx, w) => ({ magic: w.attacks * (30 + 0.1 * bonus(ctx.sheet, 'ad') + 0.1 * ctx.sheet.total.ap) }),
    // Dark: every other attack, 10% penetration per stack (5 s, up to 3).
    stats: (_ctx, w) => {
      const n = stacksOf(w.attacks / 2, w, 5, 3);
      return n > 0 ? penMods(10 * n) : [];
    },
  },
  hooks: {
    init: registerOnHit(terminusOnHit),
    onAttack: terminusOnHit,
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('lightStacks')) return undefined;
    const r = 3 * lightPerStack(ctx.sheet.level);
    return { armor: r, mr: r, describe: () => [`Terminus (Light ×3): +${fmt(r)} armor, +${fmt(r)} MR`] };
  },
};

// ------------------------------------------------------------------------------ Wit's End

// Fray: "Basic attacks deal 45 bonus magic damage on-hit."
const witsOnHit: OnHitFn = (_sim, out) =>
  out.addOnHit({ source: "Wit's End", effectId: WITS_END, type: 'magic', raw: 45, tags: ON_HIT });
export const witsEnd: ItemBehavior = {
  id: 3091,
  notes: ['Tenacity is not part of any metric.'],
  analytic: { onHit: true, damage: (_ctx, w) => ({ magic: 45 * w.attacks }) },
  hooks: { init: registerOnHit(witsOnHit), onAttack: witsOnHit },
};

// ------------------------------------------------------------------------------ Energized

// Statikk Shiv. Electroshock: "Basic attacks generate 9 bonus Energize stacks."
// Electrospark: "When fully Energized, your next basic attack on-hit is empowered to form chain
//  lightning, dealing 60 bonus magic damage [...] to up to 4–8 targets."
export const statikkShiv: ItemBehavior = {
  id: 3087,
  assumptions: ['movement'],
  notes: ['Chain lightning bounces to other targets are not part of a single-target fight.'],
  analytic: { onHit: true, damage: (ctx, w) => ({ magic: 60 * energizedProcs(ctx, w, 9) }) },
  hooks: {
    init(sim) {
      onEnergizedConsume(sim, (s) => s.deal({ source: 'Statikk Shiv', effectId: STATIKK, type: 'magic', raw: 60, tags: ['item', 'proc'] }));
    },
    onAttack(sim, hit) {
      if (energizedAttack(sim, hit, 9))
        hit.addOnHit({ source: 'Statikk Shiv', effectId: STATIKK, type: 'magic', raw: 60, tags: ON_HIT_PROC });
    },
  },
};

// Rapid Firecannon. Sharpshooter: "When fully Energized, your next basic attack deals 40 bonus magic
//  damage on-hit. Energized attacks gain 35% bonus range, capped at 150."
export const rapidFirecannon: ItemBehavior = {
  id: 3094,
  assumptions: ['movement'],
  notes: ['The bonus range is not part of any metric.'],
  analytic: { onHit: true, damage: (ctx, w) => ({ magic: 40 * energizedProcs(ctx, w) }) },
  hooks: {
    init(sim) {
      onEnergizedConsume(sim, (s) => s.deal({ source: 'Rapid Firecannon', effectId: RFC, type: 'magic', raw: 40, tags: ['item', 'proc'] }));
    },
    onAttack(sim, hit) {
      if (energizedAttack(sim, hit))
        hit.addOnHit({ source: 'Rapid Firecannon', effectId: RFC, type: 'magic', raw: 40, tags: ON_HIT_PROC });
    },
  },
};

// Stormrazor. Bolt: "When fully Energized, your next basic attack deals 100 bonus magic damage
//  on-hit and grants you 45% bonus movement speed for 1.5 seconds."
export const stormrazor: ItemBehavior = {
  id: 3095,
  assumptions: ['movement'],
  notes: ['The movement speed burst is not modeled (it would only speed up Energize charging while moving).'],
  analytic: { onHit: true, damage: (ctx, w) => ({ magic: 100 * energizedProcs(ctx, w) }) },
  hooks: {
    init(sim) {
      onEnergizedConsume(sim, (s) => s.deal({ source: 'Stormrazor', effectId: STORMRAZOR, type: 'magic', raw: 100, tags: ['item', 'proc'] }));
    },
    onAttack(sim, hit) {
      if (energizedAttack(sim, hit))
        hit.addOnHit({ source: 'Stormrazor', effectId: STORMRAZOR, type: 'magic', raw: 100, tags: ON_HIT_PROC });
    },
  },
};

// ------------------------------------------------------------------------ Navori Flickerblade

// Transcendence: "Basic attacks on-attack reduce the remaining cooldowns of your basic abilities by 15%."
const BASIC_SLOTS = ['Q', 'W', 'E'] as const;
/** Tiny probe used to measure an ability's total cooldown through `refundCooldown`. */
const PROBE = 1e-6;
/**
 * Reduce an ability's *remaining* cooldown by a fraction. The SimApi only refunds a fraction of
 * the *total* cooldown, so the total is measured with a tiny probe refund first.
 */
function reduceRemaining(sim: SimApi, slot: (typeof BASIC_SLOTS)[number], fraction: number) {
  const remaining = sim.cooldownRemaining(slot);
  if (remaining <= 1e-9) return;
  sim.refundCooldown(slot, PROBE);
  const probed = remaining - sim.cooldownRemaining(slot);
  if (probed <= 0) return;
  const rest = fraction * remaining - probed;
  if (rest > 0) sim.refundCooldown(slot, (rest * PROBE) / probed);
}
export const navoriFlickerblade: ItemBehavior = {
  id: 6675,
  analytic: {
    // Each attack cuts 15% of the remaining basic cooldown: with attacks at rate a, the remaining R
    // falls as dR/dt = −1 − kR (k = −a ln 0.85), clearing a cooldown C in ln(1 + kC)/k seconds.
    cooldownRate: (ctx, slot, _imm, cd) => {
      if (slot === 'R' || !(cd > 0)) return 1;
      const k = -attacksPerSecond(ctx.sheet) * Math.log(0.85);
      return k > 0 ? (k * cd) / Math.log(1 + k * cd) : 1;
    },
  },
  hooks: {
    onAttack(sim) {
      for (const slot of BASIC_SLOTS) reduceRemaining(sim, slot, 0.15);
    },
  },
};

// --------------------------------------------------------------------- Lord Dominik's Regards

// Giant Slayer: "Deal 0%–15% (1% per 100 bonus health, up to 15% at 1500 bonus health) increased
//  damage against enemy champions."
function giantSlayer(p: TargetProfile) {
  const c = champions[p.champion];
  const bonusHp = c ? p.maxHealth - statAtLevel(c.stats.hp, p.level) : 0;
  return Math.min(0.15, Math.max(0, bonusHp) / 10000);
}
const ldrState = simState((sim) => ({ amp: giantSlayer(sim.target.profile) }));
export const lordDominiksRegards: ItemBehavior = {
  id: 3036,
  notes: ["Giant Slayer is continuous (1% per 100 of the enemy's bonus health, set under Enemy)."],
  analytic: { amp: (ctx) => ({ all: giantSlayer(ctx.target) }) },
  hooks: { amp: (sim) => sim.state(ldrState).amp },
};

// ------------------------------------------------------------------------ Yun Tal Wildarrows

// Practice Makes Lethal: "Basic attacks on-attack grant 0.4% (melee) / 0.2% (ranged) critical strike
//  chance permanently, stacking up to 63 (melee) / 125 (ranged) times (capped at 25%)."
// Flurry: "Launching a basic attack against an enemy champion grants you 30% bonus attack speed for
//  6 seconds (30 second cooldown, reduced by 1 second on-hit and 2 seconds if the attack critically strikes)."
const YUN_TAL_CAP = 25;
const flurryMods: Modifier[] = [{ stat: 'attackSpeed', op: 'add', value: 30, kind: 'buff', source: 'Yun Tal Wildarrows' }];
const yunTalState = simState((sim) => ({
  readyAt: 0,
  /** Crit chance (%) gained during this fight, on top of the configured starting value. */
  gained: 0,
  room: Math.max(0, YUN_TAL_CAP - sim.opt<number>(YUN_TAL, 'critGained')),
}));
export const yunTalWildarrows: ItemBehavior = {
  id: 3032,
  options: [
    {
      id: 'critGained',
      label: 'Crit chance already gained (%)',
      type: 'number',
      default: 25,
      min: 0,
      max: 25,
      step: 1,
      affects: ['damage'],
      help: 'Practice Makes Lethal: 0.4% (melee) / 0.2% (ranged) per attack, up to 25%. Attacks in the fight keep stacking it.',
    },
  ],
  notes: ['Flurry cooldown reduction uses the expected value of critical strikes (1 s per hit, 2 s per crit).'],
  modifiers: (ctx) => [{ stat: 'critChance', op: 'add', value: Math.min(YUN_TAL_CAP, ctx.opt<number>('critGained')) }],
  analytic: {
    stats: (ctx, w) => {
      const mods: Modifier[] = [];
      // Practice Makes Lethal during the fight: the average over the window.
      const room = Math.max(0, YUN_TAL_CAP - ctx.opt<number>('critGained'));
      const per = ctx.isMelee ? 0.4 : 0.2;
      if (room > 0 && w.attacks > 0) {
        const gained = w.fresh ? Math.min(room, (per * w.attacks) / 2) : room;
        mods.push({ stat: 'critChance', op: 'add', value: gained, kind: 'buff', source: 'Yun Tal Wildarrows' });
      }
      // Flurry: 6 s of attack speed; its 30 s cooldown drops by 1 s per attack (2 s per crit).
      if (w.attacks > 0) {
        const rate = w.attacks / Math.max(1e-9, w.duration);
        const cycle = 30 / (1 + rate * (1 + Math.min(1, ctx.sheet.total.critChance / 100)));
        const up = uptime(w.fresh ? 1 + Math.floor(w.duration / cycle) : w.duration / cycle, w, 6);
        mods.push({ stat: 'attackSpeed', op: 'add', value: 30 * up, kind: 'buff', source: 'Yun Tal Wildarrows' });
      }
      return mods;
    },
  },
  hooks: {
    onAttack(sim) {
      const st = sim.state(yunTalState);
      if (st.room > 0) {
        st.gained = Math.min(st.room, st.gained + (sim.isMelee ? 0.4 : 0.2));
        if (st.gained >= st.room) st.room = 0;
        sim.setBuff(YUN_TAL, [{ stat: 'critChance', op: 'add', value: st.gained, kind: 'buff', source: 'Yun Tal Wildarrows' }], Infinity);
      }
      if (sim.t >= st.readyAt) {
        st.readyAt = sim.t + 30;
        sim.setBuff('yuntal:flurry', flurryMods, 6);
      }
      st.readyAt -= 1 + Math.min(1, sim.sheet.total.critChance / 100);
    },
  },
};

// ------------------------------------------------------------------------- Fiendhunter Bolts

// Night Vigil: "Gain 30 ultimate haste."
// Opening Barrage: "After casting your ultimate ability, your next 3 basic attacks on-attack within
//  8 seconds gain 50% bonus attack speed and are empowered to critically strike for 80% of critical
//  strike damage (60% + 80% of bonus critical damage). If an attack would have already critically
//  struck, it instead critically strikes for 100% of critical strike damage and deals bonus true
//  damage equal to 15% of the triggering attack's damage pre-mitigation."
const barrageMods: Modifier[] = [{ stat: 'attackSpeed', op: 'add', value: 50, kind: 'buff', source: 'Fiendhunter Bolts' }];
/** Opening Barrage's empowered attacks: forced crits (80% of total crit damage) or +15% true damage. */
function fiendhunterHit(ctx: AnalyticContext, n: number) {
  const s = ctx.sheet.total;
  const chance = Math.min(1, s.critChance / 100);
  const critDamage = BASE_CRIT_DAMAGE + s.critDamage / 100;
  return {
    physical: n * s.ad * (1 - chance) * Math.max(0, 0.8 * critDamage - 1),
    true: n * 0.15 * chance * s.ad * critDamage,
  };
}
const fiendhunterState = simState(() => ({ charges: 0, until: -1, readyAt: 0 }));
export const fiendhunterBolts: ItemBehavior = {
  id: 2512,
  notes: [
    'Critical strikes use expected values: attacks that would not crit are forced to crit for 80% of total critical damage; attacks that would crit add 15% of their damage as true damage.',
  ],
  modifiers: () => [{ stat: 'ultimateHaste', op: 'add', value: 30 }],
  analytic: {
    onHit: true,
    damage: (ctx, w) => {
      const n = Math.min(w.attacks, 3 * procs(w.castsBySlot.R ?? 0, w, 45));
      return fiendhunterHit(ctx, n);
    },
  },
  hooks: {
    onCast(sim, slot) {
      if (slot !== 'R') return;
      const st = sim.state(fiendhunterState);
      if (sim.t < st.readyAt) return; // Opening Barrage: 45 s cooldown
      st.readyAt = sim.t + 45;
      st.charges = 3;
      st.until = sim.t + 8;
      sim.setBuff('fiendhunter', barrageMods, 8);
    },
    onAttack(sim, hit) {
      const st = sim.state(fiendhunterState);
      if (st.charges <= 0 || sim.t > st.until) return;
      // Attacks that can't crit (and abilities applying on-hits) don't use a charge.
      if (!hit.basic || !hit.basic.canCrit) return;
      if (--st.charges === 0) sim.clearBuff('fiendhunter');
      const s = sim.sheet.total;
      const chance = Math.min(1, s.critChance / 100);
      const critDamage = BASE_CRIT_DAMAGE + s.critDamage / 100;
      const critBonus = critDamage - 1;
      hit.addOnHit({
        source: 'Fiendhunter Bolts (crit)',
        effectId: FIENDHUNTER,
        type: 'physical',
        // A non-crit is forced to crit for 80% of total critical damage: AD × (0.8 × critDamage − 1).
        raw: s.ad * (1 - chance) * Math.max(0, 0.8 * critDamage - 1),
        tags: FIENDHUNTER_CRIT_TAGS,
      });
      hit.addOnHit({
        source: 'Fiendhunter Bolts',
        effectId: FIENDHUNTER,
        type: 'true',
        raw: 0.15 * chance * s.ad * (1 + critBonus),
        tags: FIENDHUNTER_TRUE_TAGS,
      });
    },
  },
};

// --------------------------------------------------------------------------- Hexoptics C44

// Magnification: "Deal 0%–10% (1% per 50 units away, up to 10%) increased basic damage."
const MELEE_MAX_DISTANCE = 175;
const hexopticsState = simState((sim) => {
  const d = sim.opt<number>(HEXOPTICS, 'distance');
  return { amp: Math.min(0.1, Math.max(0, sim.isMelee ? Math.min(d, MELEE_MAX_DISTANCE) : d) / 5000) };
});
export const hexopticsC44: ItemBehavior = {
  id: 2523,
  options: [
    {
      id: 'distance',
      label: 'Distance to target (units, edge to edge)',
      type: 'number',
      default: 500,
      min: 0,
      max: 500,
      step: 25,
      affects: ['damage'],
      help: 'Attacking at max range puts this near your attack range. Melee champions are capped at 175.',
    },
  ],
  notes: [
    'Amplifies basic attack damage, Kraken Slayer and the Fiendhunter Bolts crit (basic damage). Linear in distance.',
    'Arcane Aim (range after a takedown) is not modeled.',
  ],
  analytic: {
    amp: (ctx) => {
      const d = ctx.opt<number>('distance');
      return { basic: Math.min(0.1, Math.max(0, ctx.isMelee ? Math.min(d, MELEE_MAX_DISTANCE) : d) / 5000) };
    },
  },
  hooks: {
    amp(sim, inst) {
      if (inst.tags !== KRAKEN_TAGS && inst.tags !== FIENDHUNTER_CRIT_TAGS && !inst.tags.includes('basic')) return 0;
      return sim.state(hexopticsState).amp;
    },
  },
};

// ---------------------------------------------------------------------------- Essence Reaver

// Spellblade: "After using an ability, your next basic attack within 10 seconds deals 125% base AD
//  (+ 0.5 per 1% critical strike chance) bonus physical damage on-hit and restores mana [...]
//  (1.5 second cooldown, starts after using the empowered attack)."
const reaverState = simState(() => ({ armedUntil: -1, readyAt: 0 }));
export const essenceReaver: ItemBehavior = {
  id: 3508,
  notes: ['Mana restored is not part of any metric.'],
  analytic: {
    onHit: true,
    damage: (ctx, w) => ({ physical: spellbladeProcs(w) * (1.25 * ctx.sheet.base.ad + 0.5 * Math.min(100, ctx.sheet.total.critChance)) }),
  },
  hooks: {
    onCast(sim) {
      const st = sim.state(reaverState);
      if (sim.t >= st.readyAt) st.armedUntil = sim.t + 10;
    },
    onAttack(sim, hit) {
      const st = sim.state(reaverState);
      if (sim.t > st.armedUntil) return;
      st.armedUntil = -1;
      st.readyAt = sim.t + 1.5;
      const s = sim.sheet;
      hit.addOnHit({
        source: 'Essence Reaver',
        effectId: ESSENCE_REAVER,
        type: 'physical',
        raw: 1.25 * s.base.ad + 0.5 * Math.min(100, s.total.critChance),
        tags: ON_HIT_PROC,
      });
    },
  },
};

// ----------------------------------------------------------------------- Lifeline / shields

// Lifeline: "If you would take damage that would reduce you below 30% of your maximum health, you
//  first gain a shield that absorbs 400–700 (levels 1;9 to 18) (ranged: ×0.8) damage for 3 seconds."
export const immortalShieldbow: ItemBehavior = {
  id: 6673,
  options: [{ id: 'lifeline', label: 'Count Lifeline shield', type: 'boolean', default: true, affects: ['ehp'] }],
  defense(ctx) {
    if (!ctx.opt<boolean>('lifeline')) return undefined;
    const shield = (ctx.isMelee ? 1 : 0.8) * fromLevel9(400, 30, ctx.sheet.level, 18);
    return { shield, describe: () => [`Immortal Shieldbow: ${fmt(shield)} Lifeline shield`] };
  },
};

// Ichorshield: "Convert the healing received from life steal in excess of maximum health into a
//  shield for up to 165 (+15 per level from level 9), which lasts until destroyed."
export const bloodthirster: ItemBehavior = {
  id: 3072,
  options: [
    {
      id: 'ichorshield',
      label: 'Ichorshield full at fight start',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: 'The shield is built by overhealing with life steal and lasts until destroyed.',
    },
  ],
  notes: ['The shield counts toward eHP when full.'],
  defense(ctx) {
    if (!ctx.opt<boolean>('ichorshield')) return undefined;
    const shield = fromLevel9(165, 15, ctx.sheet.level, 20);
    return { shield, describe: () => [`Bloodthirster: ${fmt(shield)} Ichorshield`] };
  },
};

// ------------------------------------------------------------------------ stats-only items

const statsComplete = (id: number, note?: string): ItemBehavior => ({
  id,
  statsComplete: true,
  notes: note ? [note] : undefined,
});

export const marksmanStatsComplete: ItemBehavior[] = [
  statsComplete(3046, 'Spectral Waltz (ghosting) is not part of any metric.'),
  statsComplete(3031),
  statsComplete(3033, 'Grievous Wounds is not part of any metric.'),
  statsComplete(6676, 'Death (execute below 5% health) and Taxes are kill effects, ignored in a single-target fight.'),
  statsComplete(
    3085,
    "Wind's Fury bolts hit other enemies only (each applying on-hit effects); they don't affect the single target.",
  ),
  statsComplete(3139, 'Quicksilver (cleanse, movement speed) is not part of any metric.'),
];
