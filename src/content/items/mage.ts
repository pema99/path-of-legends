/**
 * Mage items. See DESIGN.md §7.1 for conventions.
 * Values from the wiki's Module:ItemData (patch in meta.json); passive text quoted above each behavior.
 */
import {
  bonus,
  isImmobilize,
  simState,
  type AbilitySlot,
  type DamageInstance,
  type DamageTag,
  type Modifier,
  type SimApi,
  type SimHooks,
  type StatSheet,
} from '../../engine/types';
import { covered, procs, uptime } from '../../engine/analytic';
import { byLevel, fmt } from '../util';
import { spellbladeProcs } from './offense';
import type { ItemBehavior } from './types';

const eid = (id: number) => `item:${id}`;

/**
 * Stat conversions from mana (Awe). Mana only receives flat additions (stage 1), so the
 * conversion can run in stage 2: later conversions (Riftmaker's AP from bonus health) and
 * adaptive force resolution then see the converted stat.
 */
const MANA_CONVERSION_STAGE = 2;

/** Manaflow cap: an item transforms at 360 bonus mana from Manaflow. */
const MANAFLOW_MAX = 360;

const manaflowOption = (transformsInto: string, affects: ('damage' | 'ehp')[]) => ({
  id: 'manaflow',
  label: `Manaflow bonus mana (${MANAFLOW_MAX} = ${transformsInto})`,
  type: 'number' as const,
  default: MANAFLOW_MAX,
  min: 0,
  max: MANAFLOW_MAX,
  step: 10,
  affects,
  help: `At ${MANAFLOW_MAX} the item has transformed into ${transformsInto}, whose stats and passive replace the Manaflow mana.`,
});

const BASIC_SLOTS: AbilitySlot[] = ['Q', 'W', 'E'];
const isAbilitySlot = (s: string | undefined): s is AbilitySlot => s === 'Q' || s === 'W' || s === 'E' || s === 'R';

// ------------------------------------------------------------ Manaflow items

// Archangel's Staff — "Awe: Grants ability power equal to 1% bonus mana."
// "Manaflow: ... up to a maximum of 360 bonus mana." "Transforms into Seraph's Embrace at 360 bonus mana."
// Seraph's Embrace (1000 mana) — "Awe: Grants ability power equal to 2% bonus mana."
// "Lifeline: If you would take damage that would reduce you below 30% of your maximum health, you first
//  gain a shield for 3 seconds that absorbs damage equal to 18% maximum mana."
// Seraph's Embrace is not a buildable item in the data, so the transformed form is modeled here.
// Manamune. Awe: "Grants bonus attack damage equal to 2% maximum mana." Manaflow: up to 360 bonus mana,
// then it transforms into Muramana (1000 mana instead of 500), whose Shock adds "1.2% maximum mana bonus
// physical damage" to basic attacks on-hit against champions.
const MANAMUNE = 'item:3004';
export const manamune: ItemBehavior = {
  id: 3004,
  options: [manaflowOption('Muramana', ['damage'])],
  notes: ['Transformed (360 Manaflow mana): Muramana, 1000 mana; the Manaflow mana is replaced, not kept.'],
  modifiers(ctx) {
    const flow = ctx.opt<number>('manaflow');
    const transformed = flow >= MANAFLOW_MAX;
    return [
      { stat: 'mana', op: 'add', value: transformed ? 1000 - 500 : flow, kind: 'item' },
      { stat: 'ad', op: 'add', stage: MANA_CONVERSION_STAGE, kind: 'item', value: (s) => 0.02 * s.total.mana },
    ];
  },
  analytic: {
    onHit: true,
    damage: (ctx, w) => ({ physical: ctx.opt<number>('manaflow') < MANAFLOW_MAX ? 0 : w.attacks * 0.012 * ctx.sheet.total.mana }),
  },
  hooks: {
    onAttack(sim, hit) {
      if (!hit.basic || sim.opt<number>(MANAMUNE, 'manaflow') < MANAFLOW_MAX) return;
      hit.addOnHit({ source: 'Muramana', effectId: MANAMUNE, type: 'physical', raw: 0.012 * sim.sheet.total.mana, tags: ['onHit', 'item'] });
    },
  },
};

export const archangelsStaff: ItemBehavior = {
  id: 3003,
  options: [
    manaflowOption("Seraph's Embrace", ['damage', 'ehp']),
    {
      id: 'lifeline',
      label: "Count Seraph's Lifeline shield",
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: "Only once transformed into Seraph's Embrace.",
    },
  ],
  notes: [
    "Transformed (360 Manaflow mana): Seraph's Embrace, 1000 mana and Awe at 2% bonus mana; the Manaflow mana is replaced, not kept.",
  ],
  modifiers(ctx) {
    const flow = ctx.opt<number>('manaflow');
    const transformed = flow >= MANAFLOW_MAX;
    const ratio = transformed ? 0.02 : 0.01;
    return [
      { stat: 'mana', op: 'add', value: transformed ? 1000 - 600 : flow, kind: 'item' },
      { stat: 'ap', op: 'add', stage: MANA_CONVERSION_STAGE, kind: 'item', value: (s) => ratio * bonus(s, 'mana') },
    ];
  },
  defense(ctx) {
    if (ctx.opt<number>('manaflow') < MANAFLOW_MAX || !ctx.opt<boolean>('lifeline')) return undefined;
    const s = 0.18 * ctx.sheet.total.mana;
    return { shield: s, describe: () => [`Seraph's Embrace: ${fmt(s)} Lifeline shield`] };
  },
};

// Winter's Approach — "Awe: Grants bonus health equal to 15% bonus mana." Transforms into Fimbulwinter
// (1000 mana) at 360 bonus mana. Fimbulwinter — "Everlasting: Immobilizing, or slowing if you are melee,
// an enemy champion grants a 100 (+ 4.5% current mana) shield for 3 seconds (8 second cooldown). The
// shield's strength is increased by 80% if there is more than one enemy champion within 1200 units."
// Fimbulwinter is not in the item data, so the transformed form is modeled here.
export const wintersApproach: ItemBehavior = {
  id: 3119,
  options: [
    manaflowOption('Fimbulwinter', ['ehp']),
    {
      id: 'everlasting',
      label: 'Count one Everlasting shield',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: 'Only once transformed into Fimbulwinter. Needs you to immobilize (or, melee, slow) an enemy champion.',
    },
  ],
  notes: [
    'Transformed (360 Manaflow mana): Fimbulwinter, 1000 mana; the Manaflow mana is replaced, not kept.',
    'Everlasting shield: single-enemy strength (no +80% for several enemies), current mana assumed full.',
  ],
  modifiers(ctx) {
    const flow = ctx.opt<number>('manaflow');
    return [
      { stat: 'mana', op: 'add', value: flow >= MANAFLOW_MAX ? 1000 - 500 : flow, kind: 'item' },
      { stat: 'health', op: 'add', stage: MANA_CONVERSION_STAGE, kind: 'item', value: (s) => 0.15 * bonus(s, 'mana') },
    ];
  },
  defense(ctx) {
    if (ctx.opt<number>('manaflow') < MANAFLOW_MAX || !ctx.opt<boolean>('everlasting')) return undefined;
    const s = 100 + 0.045 * ctx.sheet.total.mana;
    return { shield: s, describe: () => [`Fimbulwinter: ${fmt(s)} Everlasting shield`] };
  },
};

// Whispering Circlet — "Harmony: Grants heal and shield power equal to 0.5% bonus mana." Manaflow up to
// 360 bonus mana, then transforms into Diadem of Songs (1000 mana, 100% base mana regen). Consonance:
// "Heal the nearest and most wounded allied champion within 900 units for 0.8% of your maximum mana
// if you or any allied champion you have healed or shielded in the last 3 seconds is in combat with
// enemy champions (1 second cooldown for triggering the heal)."
const CIRCLET = eid(2526);
const harmony: Modifier = { stat: 'healShieldPower', op: 'add', stage: 3, value: (s) => 0.005 * bonus(s, 'mana'), kind: 'item', source: 'Harmony' };
export const whisperingCirclet: ItemBehavior = {
  id: 2526,
  options: [manaflowOption('Diadem of Songs', ['damage'])],
  notes: [
    'Transformed (360 Manaflow mana): Diadem of Songs, 1000 mana and 100% base mana regen; the Manaflow mana is replaced.',
    'Consonance heals an ally every second of the fight.',
  ],
  modifiers(ctx) {
    const flow = ctx.opt<number>('manaflow');
    if (flow < MANAFLOW_MAX) return [{ stat: 'mana', op: 'add', value: flow, kind: 'item' }, harmony];
    return [
      { stat: 'mana', op: 'add', value: 1000 - 300, kind: 'item' },
      { stat: 'manaRegen', op: 'add', value: 100 - 75, kind: 'item' },
      harmony,
    ];
  },
  analytic: {
    restore: (ctx, w) =>
      ctx.opt<number>('manaflow') < MANAFLOW_MAX
        ? []
        : [{ type: 'heal', ally: true, amount: (w.fresh ? Math.floor(w.duration) : w.duration) * 0.008 * ctx.sheet.total.mana }],
  },
  hooks: {
    periodic: {
      interval: 1,
      fn(sim) {
        if (sim.opt<number>(CIRCLET, 'manaflow') < MANAFLOW_MAX) return;
        sim.heal(0.008 * sim.sheet.total.mana, { source: 'Diadem of Songs', effectId: CIRCLET, ally: true });
      },
    },
  },
};

// Rod of Ages — "Timeless: This item gains 10 bonus health, 30 bonus mana, and 3 ability power every minute,
// up to 10 times ... Upon reaching maximum stacks, gain a level ..." Eternity (mana restore, heal) is ignored.
export const rodOfAges: ItemBehavior = {
  id: 6657,
  options: [
    { id: 'stacks', label: 'Timeless stacks', type: 'number', default: 10, min: 0, max: 10, step: 1, affects: ['damage', 'ehp'] },
  ],
  notes: [
    'The extra champion level at 10 stacks is not modeled.',
    'Eternity restores mana from damage taken and heals from mana spent, neither of which is simulated.',
  ],
  modifiers(ctx) {
    const n = ctx.opt<number>('stacks');
    return [
      { stat: 'health', op: 'add', value: 10 * n, kind: 'item' },
      { stat: 'mana', op: 'add', value: 30 * n, kind: 'item' },
      { stat: 'ap', op: 'add', value: 3 * n, kind: 'item' },
    ];
  },
};

// Dawncore — "First Light: Gain 2% heal and shield power and 15 ability power for every additional 100%
// base mana regeneration." (Continuous: the wiki totals 15 AP for Dawncore's own 100%.)
export const dawncore: ItemBehavior = {
  id: 6621,
  modifiers: () => [
    { stat: 'ap', op: 'add', stage: MANA_CONVERSION_STAGE, kind: 'item', value: (s) => 0.15 * s.total.manaRegen },
  ],
};

// ------------------------------------------------------------ damage passives

// Luden's Echo — "Echo: Gain 6 Echo stacks. Dealing ability damage to an enemy consumes all Echo stacks to deal
// 75 (+ 5% AP) bonus magic damage ... If the number of additional targets fired at is less than the number of
// stacks consumed, deal an additional 15 – 75 (based on remaining Echo stacks) (+ 1% – 5% AP) magic damage to
// the primary target" (12 second cooldown). Wiki notes: the remaining charges hit at 0.25 s intervals.
const LUDENS = eid(6655);
const LUDENS_TAGS: DamageTag[] = ['item', 'proc'];
const ludensState = simState((sim) => {
  const st = {
    readyAt: 0,
    left: 0,
    tick: () => {
      if (sim.target.targetable)
        sim.deal({ source: "Luden's Echo", effectId: LUDENS, type: 'magic', raw: 15 + 0.01 * sim.sheet.total.ap, tags: LUDENS_TAGS });
      if (--st.left > 0) sim.schedule(0.25, st.tick);
    },
  };
  return st;
});
export const ludensEcho: ItemBehavior = {
  id: 6655,
  notes: [
    'Single target: all 6 Echo stacks hit the target (primary hit, then 5 extra hits 0.25 s apart).',
    'Charged at fight start; recharges 12 s after each proc.',
  ],
  analytic: {
    damage: (ctx, w) => {
      const ap = ctx.sheet.total.ap;
      return { magic: procs(w.abilityHits, w, 12) * (75 + 0.05 * ap + 5 * (15 + 0.01 * ap)) };
    },
  },
  hooks: {
    onDamage(sim, d) {
      if (!d.tags.includes('ability')) return;
      const st = sim.state(ludensState);
      if (sim.t < st.readyAt) return;
      st.readyAt = sim.t + 12;
      sim.deal({ source: "Luden's Echo", effectId: LUDENS, type: 'magic', raw: 75 + 0.05 * sim.sheet.total.ap, tags: LUDENS_TAGS });
      st.left = 5;
      sim.schedule(0.25, st.tick);
    },
  },
};

// Malignance — "Scorn: Gain 20 ultimate haste." "Hatefog: Dealing non-proc damage or pet damage to enemy champions
// with your ultimate ability creates a scorched zone beneath them for 3 seconds, applying a Curse to enemies
// within that deals 15 (+ 1.25% AP) magic damage every 0.25 seconds and reduces their magic resistance by 10
// (3 second cooldown per target, starts on zone creation)." Wiki notes: the zone ticks once instantly; ultimate
// damage against the zone's owner refreshes the zone; the first ultimate hit doesn't benefit from the shred.
const MALIGNANCE = eid(3118);
const HATEFOG_TAGS: DamageTag[] = ['item', 'dot', 'aoe', 'proc'];
const HATEFOG_SHRED = { flat: 10 };
const malignanceState = simState((sim) => {
  const st = {
    cursedUntil: -1,
    ticking: false,
    tick: () => {
      if (sim.target.targetable)
        sim.deal({
          source: 'Malignance · Hatefog',
          effectId: MALIGNANCE,
          type: 'magic',
          raw: 15 + 0.0125 * sim.sheet.total.ap,
          tags: HATEFOG_TAGS,
        });
      if (sim.t + 0.25 < st.cursedUntil - 1e-9) sim.schedule(0.25, st.tick, 'dot');
      else st.ticking = false;
    },
  };
  return st;
});
export const malignance: ItemBehavior = {
  id: 3118,
  notes: ['The target stays in the Hatefog zone for its whole duration (12 ticks).'],
  modifiers: () => [{ stat: 'ultimateHaste', op: 'add', value: 20, kind: 'item' }],
  analytic: {
    // Each ultimate: a 3 s zone, ticking every 0.25 s from the start (12 ticks), shredding 10 MR.
    damage: (ctx, w) => ({ magic: 4 * covered(w.castsBySlot.R ?? 0, w, 3) * (15 + 0.0125 * ctx.sheet.total.ap) }),
    shred: (_ctx, type, w) => (type === 'magic' ? { flat: 10 * uptime(w.castsBySlot.R ?? 0, w, 3) } : undefined),
  },
  hooks: {
    onDamage(sim, d) {
      if (d.slot !== 'R' || !d.tags.includes('ability')) return;
      const st = sim.state(malignanceState);
      // A new zone, or (target still in the zone) a refresh of the current one.
      st.cursedUntil = sim.t + 3;
      if (st.ticking) return;
      st.ticking = true;
      sim.schedule(0, st.tick, 'dot');
    },
    resistReduction(sim, type) {
      if (type !== 'magic') return undefined;
      return sim.t < sim.state(malignanceState).cursedUntil ? HATEFOG_SHRED : undefined;
    },
  },
};

// Shadowflame — "Cinderbloom: Your magic and true damage will critically strike for 120% damage against enemies
// below 40% maximum health." Wiki notes: the extra 20% is scaled by critical damage modifiers (Infinity Edge: 26%).
export const shadowflame: ItemBehavior = {
  id: 4645,
  notes: ['Uses simulated target health (see Enemy → starting health).'],
  analytic: {
    amp: (ctx) => {
      const k = 0.2 * (1 + ctx.sheet.total.critDamage / 100) * ctx.targetBelow(0.4);
      return { magic: k, true: k };
    },
  },
  hooks: {
    amp(sim, inst) {
      if (inst.type === 'physical' || sim.target.hp >= 0.4 * sim.target.maxHp) return 0;
      return 0.2 * (1 + sim.sheet.total.critDamage / 100);
    },
  },
};

// Stormsurge — "Stormraider: Dealing damage to an enemy champion equal to 25% of their maximum health within
// 2.5 seconds inflicts them with Squall (30 second cooldown, starts on Squall's application)."
// "Squall: After 2 seconds of having applied Squall, strike the target with lightning, dealing 125 (+ 10% AP)
// magic damage to them."
const STORMSURGE = eid(4646);
const SQUALL_TAGS: DamageTag[] = ['item', 'proc'];
const STORM_WINDOW = 2.5;
const STORM_BUF = 128;
const stormsurgeState = simState((sim) => {
  const st = {
    readyAt: 0,
    // Ring buffer of recent damage (time, post-mitigation amount) within the 2.5 s window.
    times: new Float64Array(STORM_BUF),
    amounts: new Float64Array(STORM_BUF),
    head: 0,
    len: 0,
    sum: 0,
    strike: () =>
      sim.deal({ source: 'Stormsurge · Squall', effectId: STORMSURGE, type: 'magic', raw: 125 + 0.1 * sim.sheet.total.ap, tags: SQUALL_TAGS }),
  };
  return st;
});
export const stormsurge: ItemBehavior = {
  id: 4646,
  notes: ['Counts post-mitigation damage from every source. The kill effect (electric field) is ignored.'],
  analytic: {
    late: true,
    // Squall when 25% of max health is dealt within 2.5 s (at the window's average rate), every 30 s at most.
    damage: (ctx, w) => {
      const need = 0.25 * ctx.target.maxHealth;
      const burst = w.fresh && w.duration <= 2.5 ? ctx.dealt : (ctx.dealt / Math.max(1e-9, w.duration)) * 2.5;
      return { magic: burst >= need ? procs(1, w, 30) * (125 + 0.1 * ctx.sheet.total.ap) : 0 };
    },
  },
  hooks: {
    onDamage(sim, d) {
      const st = sim.state(stormsurgeState);
      // Damage before (cooldown end − window) can never count toward the next Squall.
      if (sim.t < st.readyAt - STORM_WINDOW) return;
      const from = sim.t - STORM_WINDOW;
      while (st.len && st.times[st.head] < from) {
        st.sum -= st.amounts[st.head];
        st.head = (st.head + 1) % STORM_BUF;
        st.len--;
      }
      if (st.len === STORM_BUF) {
        st.sum -= st.amounts[st.head];
        st.head = (st.head + 1) % STORM_BUF;
        st.len--;
      }
      const i = (st.head + st.len) % STORM_BUF;
      st.times[i] = sim.t;
      st.amounts[i] = d.final;
      st.len++;
      st.sum += d.final;
      if (sim.t < st.readyAt || st.sum < 0.25 * sim.target.maxHp) return;
      st.readyAt = sim.t + 30;
      st.len = 0;
      st.sum = 0;
      sim.schedule(2, st.strike);
    },
  },
};

/**
 * AP before percentage multipliers: every flat AP addition plus adaptive force resolved as AP.
 * (Item and rune AP all arrive as `add` modifiers; the only AP multiplier is Rabadon's, stage 4.)
 */
function apBeforeMultipliers(s: StatSheet) {
  let ap = s.adaptiveAs === 'ap' ? s.total.adaptiveForce : 0;
  const byKind = s.flatByKind;
  for (const k in byKind) ap += byKind[k as keyof typeof byKind]?.ap ?? 0;
  return ap;
}

// Blackfire Torch — "Baleful Blaze: Dealing ability damage burns enemies, causing them to take 10 (+ 1% AP)
// magic damage every 0.5 seconds over 3 seconds." "Blackfire: For each champion ... afflicted with Baleful
// Blaze's burn, increase your ability power by 4%." Wiki notes: Blackfire stacks additively with other % AP
// (Rabadon's), so it is added after Rabadon's as 4% of AP before multipliers.
const BLACKFIRE = eid(2503);
const BLAZE_TAGS: DamageTag[] = ['item', 'dot', 'proc'];
const BLACKFIRE_BUFF = 'item:2503:blackfire';
const BLACKFIRE_MODS: Modifier[] = [
  { stat: 'ap', op: 'add', stage: 5, kind: 'buff', source: 'Blackfire Torch', value: (s) => 0.04 * apBeforeMultipliers(s) },
];
const blackfireState = simState((sim) => {
  const st = {
    until: -1,
    ticking: false,
    tick: () => {
      sim.deal({ source: 'Blackfire Torch', effectId: BLACKFIRE, type: 'magic', raw: 10 + 0.01 * sim.sheet.total.ap, tags: BLAZE_TAGS });
      if (sim.t + 0.5 <= st.until + 1e-9) sim.schedule(0.5, st.tick, 'dot');
      else st.ticking = false;
    },
  };
  return st;
});
export const blackfireTorch: ItemBehavior = {
  id: 2503,
  notes: ['Burn refreshes on re-application (no stacking). Single target: Blackfire gives at most +4% AP.'],
  analytic: {
    // The burn ticks every 0.5 s while ability damage keeps refreshing it (3 s); Blackfire's AP for as long.
    damage: (ctx, w) => ({ magic: 2 * covered(w.abilityHits, w, 3) * (10 + 0.01 * ctx.sheet.total.ap) }),
    stats: (_ctx, w) => {
      const up = uptime(w.abilityHits, w, 3);
      return up > 0 ? [{ stat: 'ap', op: 'add', stage: 5, kind: 'buff', value: (s) => up * 0.04 * apBeforeMultipliers(s) }] : [];
    },
  },
  hooks: {
    onDamage(sim, d) {
      if (!d.tags.includes('ability')) return;
      const st = sim.state(blackfireState);
      st.until = sim.t + 3;
      sim.setBuff(BLACKFIRE_BUFF, BLACKFIRE_MODS, 3);
      if (st.ticking) return;
      st.ticking = true;
      sim.schedule(0.5, st.tick, 'dot');
    },
  },
};

// Horizon Focus — "Hypershot: Dealing ability damage to a champion with a champion ability at 600 or more units
// away from the cast position marks them for 6 seconds, revealing them and increasing your damage dealt to them
// by 10%." Wiki notes: the triggering ability also benefits.
const horizonState = simState((sim) => {
  const mode = sim.opt<string>(eid(4628), 'hypershot');
  return { on: mode === 'always' || (mode === 'ranged' && !sim.isMelee), until: -1 };
});
export const horizonFocus: ItemBehavior = {
  id: 4628,
  options: [
    {
      id: 'hypershot',
      label: 'Abilities hit from 600+ units (Hypershot)',
      type: 'select',
      default: 'ranged',
      choices: [
        { value: 'ranged', label: 'Always, for ranged champions' },
        { value: 'always', label: 'Always' },
        { value: 'never', label: 'Never' },
      ],
      affects: ['damage'],
      help: 'When on, every champion ability hit marks the target.',
    },
  ],
  analytic: {
    amp: (ctx, w) => {
      const mode = ctx.opt<string>('hypershot');
      const on = mode === 'always' || (mode === 'ranged' && !ctx.isMelee);
      return { all: on ? 0.1 * uptime(w.abilityHits, w, 6) : 0 };
    },
  },
  hooks: {
    amp(sim, inst) {
      const st = sim.state(horizonState);
      if (!st.on) return 0;
      if (inst.tags.includes('ability')) st.until = sim.t + 6;
      return sim.t <= st.until ? 0.1 : 0;
    },
  },
};

// ------------------------------------------------------------ Spellblade

/**
 * Spellblade dealing magic damage: after an ability, the next attack within 10 s deals bonus magic damage
 * on-hit (1.5 s cooldown, starts after the empowered attack). `onArm`/`onProc` add item-specific behavior.
 */
function magicSpellblade(
  id: number,
  name: string,
  adRatio: number,
  apRatio: number,
  extra: { onArm?: (sim: SimApi) => void; onProc?: (sim: SimApi) => void } = {},
): Pick<SimHooks, 'onCast' | 'onAttack'> {
  const effectId = eid(id);
  const state = simState(() => ({ armedUntil: -1, readyAt: 0 }));
  return {
    onCast(sim) {
      const st = sim.state(state);
      if (sim.t < st.readyAt) return;
      st.armedUntil = sim.t + 10;
      extra.onArm?.(sim);
    },
    onAttack(sim, hit) {
      const st = sim.state(state);
      if (sim.t > st.armedUntil) return;
      st.armedUntil = -1;
      st.readyAt = sim.t + 1.5;
      const s = sim.sheet;
      hit.addOnHit({
        source: name,
        effectId,
        type: 'magic',
        raw: adRatio * s.base.ad + apRatio * s.total.ap,
        tags: ['onHit', 'item', 'proc'],
      });
      extra.onProc?.(sim);
    },
  };
}

// Lich Bane — "Spellblade: After using an ability, your next basic attack within 10 seconds gains 50% bonus attack
// speed and deals 75% base AD (+ 45% AP) bonus magic damage on-hit (1.5 second cooldown, starts after using the
// empowered attack)." Wiki notes: the attack speed lasts as long as the Spellblade buff.
const LICH_BANE_AS = 'item:3100:as';
const LICH_BANE_AS_MODS: Modifier[] = [{ stat: 'attackSpeed', op: 'add', value: 50, kind: 'buff', source: 'Lich Bane' }];
export const lichBane: ItemBehavior = {
  id: 3100,
  notes: ['Movement speed is not part of any metric.'],
  analytic: {
    onHit: true,
    armedAttackSpeed: 50,
    damage: (ctx, w) => ({ magic: spellbladeProcs(w) * (0.75 * ctx.sheet.base.ad + 0.45 * ctx.sheet.total.ap) }),
  },
  hooks: magicSpellblade(3100, 'Lich Bane', 0.75, 0.45, {
    onArm: (sim) => sim.setBuff(LICH_BANE_AS, LICH_BANE_AS_MODS, 10),
    onProc: (sim) => sim.clearBuff(LICH_BANE_AS),
  }),
};

// Dusk and Dawn — "Spellblade: After using an ability, your next basic attack within 10 seconds deals 75% base AD
// (+ 10% AP) bonus magic damage and heals you for 10% AP (+ 3% bonus health) on-hit, and applies on-hit effects to
// the target again after a 0.2-second delay (1.5 second cooldown, starts after using the empowered attack)."
const duskRepeatState = simState(() => ({ captureAt: -1 }));
const duskSpellblade = magicSpellblade(2510, 'Dusk and Dawn', 0.75, 0.1, {
  onProc: (sim) => {
    sim.state(duskRepeatState).captureAt = sim.t;
    // "heals you for 10% AP (+ 3% bonus health)"
    sim.heal(0.1 * sim.sheet.total.ap + 0.03 * (sim.sheet.total.health - sim.sheet.base.health), { source: 'Dusk and Dawn', effectId: 'item:2510' });
  },
});
export const duskAndDawn: ItemBehavior = {
  id: 2510,
  notes: [
    'The repeat application re-deals the on-hit damage of the empowered attack (same amounts, 0.2 s later); side effects such as stacks are not repeated, nor are once-per-cooldown procs.',
  ],
  analytic: {
    onHit: true,
    // Late: the empowered attack's other on-hit effects (dealt, an attack's share) apply again.
    late: true,
    damage: (ctx, w) => {
      const n = spellbladeProcs(w);
      return [
        { source: 'Dusk and Dawn', magic: n * (0.75 * ctx.sheet.base.ad + 0.1 * ctx.sheet.total.ap) },
        { source: 'Dusk and Dawn', true: w.attacks > 0 ? (n * ctx.dealtOnHit) / w.attacks : 0 },
      ];
    },
    restore: (ctx, w) => [
      { type: 'heal', amount: spellbladeProcs(w) * (0.1 * ctx.sheet.total.ap + 0.03 * (ctx.sheet.total.health - ctx.sheet.base.health)) },
    ],
  },
  hooks: {
    ...duskSpellblade,
    onDamage(sim, d) {
      const st = sim.state(duskRepeatState);
      if (d.time !== st.captureAt || !d.tags.includes('onHit') || d.tags.includes('proc')) return;
      const again: DamageInstance = { source: d.source, effectId: d.effectId, type: d.type, raw: d.raw, tags: d.tags, slot: d.slot };
      sim.schedule(0.2, () => {
        if (sim.target.targetable) sim.deal(again);
      });
    },
  },
};

// ------------------------------------------------------------ actives

// Hextech Gunblade — "Lightning Bolt: Shocks the target enemy champion with a bolt of lightning, dealing 175 – 253
// (based on level) (+ 30% AP) magic damage and slowing them by 25% for 1.5 seconds." (60 s cooldown)
const GUNBLADE = eid(3146);
const ACTIVE_TAGS: DamageTag[] = ['item'];
export const hextechGunblade: ItemBehavior = {
  id: 3146,
  analytic: { damage: (ctx, w) => ({ magic: (w.itemActions['item:3146'] ?? 0) * (byLevel(175, 253, ctx.level) + 0.3 * ctx.sheet.total.ap) }) },
  active: {
    name: 'Lightning Bolt',
    cooldown: 60,
    targetsEnemy: true,
    cc: 1,
    cast(sim) {
      sim.deal({
        source: 'Hextech Gunblade',
        effectId: GUNBLADE,
        type: 'magic',
        raw: byLevel(175, 253, sim.level) + 0.3 * sim.sheet.total.ap,
        tags: ACTIVE_TAGS,
      });
      sim.applyCC('slow', 1.5);
    },
  },
};

// Hextech Rocketbelt — "Supersonic: Dash 275 units in the target direction ... then unleash an arc of 7 rockets
// ... Enemies within 85 units of your dash and ones hit by any rocket's explosion are dealt 135 (+ 15% AP) magic
// damage, once per cast." (50 s cooldown)
const ROCKETBELT = eid(3152);
const ROCKET_TAGS: DamageTag[] = ['item', 'aoe'];
export const hextechRocketbelt: ItemBehavior = {
  id: 3152,
  notes: ['The rockets are assumed to hit. The basic attack reset is not modeled.'],
  analytic: { aoe: true, damage: (ctx, w) => ({ magic: (w.itemActions['item:3152'] ?? 0) * (135 + 0.15 * ctx.sheet.total.ap) }) },
  active: {
    name: 'Supersonic',
    cooldown: 50,
    targetsEnemy: true,
    cast(sim) {
      sim.deal({
        source: 'Hextech Rocketbelt',
        effectId: ROCKETBELT,
        type: 'magic',
        raw: 135 + 0.15 * sim.sheet.total.ap,
        tags: ROCKET_TAGS,
      });
    },
  },
};

// Actualizer — "Mana Made Real: For 8 seconds, your mana is Empowered. While Empowered: your abilities cost 100%
// more mana; you gain 15% (+ 0.5% per 100 bonus mana) increased ability and pet damage, healing, and shielding;
// and your basic abilities' cooldowns progress 30% faster." (60 s cooldown)
const ACTUALIZER_DURATION = 8;
const ACTUALIZER_RATE = 1.3;
const actualizerState = simState(() => ({ until: -1, total: { Q: 0, W: 0, E: 0, R: 0 } as Record<AbilitySlot, number> }));
/** Cooldown saved over the rest of the window when `remaining` seconds progress 30% faster for `window` seconds. */
const actualizerSaving = (remaining: number, window: number) =>
  Math.min(remaining - remaining / ACTUALIZER_RATE, (ACTUALIZER_RATE - 1) * window);
export const actualizer: ItemBehavior = {
  id: 2522,
  notes: [
    'Mana costs are ignored (mana is not a constraint).',
    'Faster cooldown progress is applied as a cooldown refund when a basic ability is cast during, or is on cooldown at the start of, Mana Made Real.',
  ],
  analytic: {
    amp: (ctx, w) => ({
      ability: (0.15 + 0.005 * (bonus(ctx.sheet, 'mana') / 100)) * uptime(w.itemActions['item:2522'] ?? 0, w, ACTUALIZER_DURATION),
    }),
    // Basic cooldowns progress 30% faster for 8 s of every use (on cooldown, after item haste).
    cooldownRate: (ctx, slot) => {
      if (slot === 'R') return 1;
      const cd = (60 * 100) / (100 + ctx.sheet.total.itemHaste);
      return 1 + (ACTUALIZER_RATE - 1) * Math.min(1, ACTUALIZER_DURATION / cd);
    },
  },
  active: {
    name: 'Mana Made Real',
    cooldown: 60,
    targetsEnemy: false,
    cast(sim) {
      const st = sim.state(actualizerState);
      st.until = sim.t + ACTUALIZER_DURATION;
      for (const slot of BASIC_SLOTS) {
        const remaining = sim.cooldownRemaining(slot);
        const total = st.total[slot];
        if (remaining > 0 && total > 0) sim.refundCooldown(slot, actualizerSaving(remaining, ACTUALIZER_DURATION) / total);
      }
    },
  },
  hooks: {
    onCast(sim, slot) {
      if (slot === 'R' || !isAbilitySlot(slot)) return;
      const st = sim.state(actualizerState);
      const total = sim.cooldownRemaining(slot);
      st.total[slot] = total;
      if (sim.t < st.until && total > 0) sim.refundCooldown(slot, actualizerSaving(total, st.until - sim.t) / total);
    },
    amp(sim, inst) {
      const st = sim.state(actualizerState);
      if (sim.t > st.until || !inst.tags.includes('ability')) return 0;
      return 0.15 + 0.005 * (bonus(sim.sheet, 'mana') / 100);
    },
  },
};

// Imperial Mandate — "Control: Abilities with immobilizing effects have their cooldown reduced equivalent to 20
// ability haste." "Command: Immobilizing an enemy champion marks them as Vulnerable for 4 seconds, increasing the
// damage they take from all sources by 7%. Subsequent immobilizes against a target extend the duration."
const mandateState = simState(() => ({
  vulnUntil: -1,
  castSlot: '' as string,
  dmgSlot: '' as string | undefined,
  dmgTime: -1,
  immobilizes: { Q: false, W: false, E: false, R: false } as Record<AbilitySlot, boolean>,
  /** Has the current cast of each slot already been shortened by Control? */
  reduced: { Q: false, W: false, E: false, R: false } as Record<AbilitySlot, boolean>,
}));
/** Refund (as a fraction of the cooldown) equivalent to +20 ability haste. */
function controlRefund(sim: SimApi, slot: AbilitySlot) {
  const s = sim.sheet.total;
  const haste = s.abilityHaste + (slot === 'R' ? s.ultimateHaste : s.basicAbilityHaste);
  sim.refundCooldown(slot, 20 / (120 + haste));
}
export const imperialMandate: ItemBehavior = {
  id: 4005,
  notes: [
    'Control: an ability counts as immobilizing once it has immobilized the target in this fight; the cast that does so is refunded at that moment.',
    'Command: re-immobilizing refreshes Vulnerable to 4 s.',
  ],
  analytic: {
    amp: (_ctx, w) => ({ all: 0.07 * uptime(w.immobilizes, w, 4) }),
    // Control: immobilizing abilities get the cooldown of +20 ability haste.
    cooldownRate: (ctx, slot, immobilizes) => {
      if (!immobilizes) return 1;
      const s = ctx.sheet.total;
      const h = 100 + s.abilityHaste + (slot === 'R' ? s.ultimateHaste : s.basicAbilityHaste);
      return (h + 20) / h;
    },
  },
  hooks: {
    onCast(sim, slot) {
      if (!isAbilitySlot(slot)) return;
      const st = sim.state(mandateState);
      st.castSlot = slot;
      st.reduced[slot] = st.immobilizes[slot];
      if (st.immobilizes[slot]) controlRefund(sim, slot);
    },
    onDamage(sim, d) {
      if (d.slot === undefined) return;
      const st = sim.state(mandateState);
      st.dmgSlot = d.slot;
      st.dmgTime = d.time;
    },
    onCC(sim, kind) {
      if (!isImmobilize(kind)) return;
      const st = sim.state(mandateState);
      st.vulnUntil = Math.max(st.vulnUntil, sim.t + 4);
      // Attribute the CC to the ability that just dealt damage, else to the last ability cast.
      const slot = st.dmgTime === sim.t && isAbilitySlot(st.dmgSlot) ? st.dmgSlot : st.castSlot;
      if (!isAbilitySlot(slot)) return;
      st.immobilizes[slot] = true;
      if (!st.reduced[slot] && sim.cooldownRemaining(slot) > 0) {
        st.reduced[slot] = true;
        controlRefund(sim, slot);
      }
    },
    amp: (sim) => (sim.t <= sim.state(mandateState).vulnUntil ? 0.07 : 0),
  },
};

// ------------------------------------------------------------ stats only

const statsComplete = (id: number, note: string): ItemBehavior => ({ id, statsComplete: true, notes: [note] });

export const mageStatsComplete: ItemBehavior[] = [
  // Spelldance: bonus movement speed after dealing magic or true damage.
  statsComplete(4629, 'Spelldance movement speed is not part of any metric.'),
  // Time Stop: stasis for 2.5 s.
  statsComplete(3157, 'Time Stop (stasis) is not part of any metric.'),
  // Annul: spell shield that blocks the next hostile ability.
  statsComplete(3102, 'Annul (spell shield) is not part of any metric.'),
  // Grievous Wounds on magic damage.
  statsComplete(3165, 'Grievous Wounds is not part of any metric.'),
  // Rapids: healing or shielding allies grants you and them 40 AP and 15 AH for 6 s.
  statsComplete(6616, 'Rapids needs healing or shielding allies, which is outside a single-champion fight.'),
];
