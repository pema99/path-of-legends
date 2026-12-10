/**
 * Rune and stat shard effects. Values from the wiki's Template:Rune_data_* pages.
 * Rune ids match Data Dragon's runesReforged.json.
 */
import { icons, runesById } from '../../data';
import { bonus, isImmobilize, simState, type Effect, type DamageInstance, type SimApi } from '../../engine/types';
import { byLevel, fmt } from '../util';

type RuneBehavior = Omit<Effect, 'id' | 'name' | 'kind' | 'icon'>;

const rid = (id: number) => `rune:${id}`;

/** Adaptive damage type for runes like PTA: physical if adaptive resolved to AD. */
const adaptiveType = (sim: SimApi): DamageInstance['type'] => (sim.sheet.adaptiveAs === 'ad' ? 'physical' : 'magic');

// Per-simulation state of runes with cooldowns or stacks.
const graspState = simState((sim) => ({ readyAt: sim.opt<boolean>(rid(8437), 'charged') ? 0 : 4 }));
const aftershockState = simState(() => ({ readyAt: 0 }));
const conquerorState = simState(() => ({ stacks: 0, until: -1, lastCast: {} as Record<string, number> }));
const ptaState = simState(() => ({ hits: 0, lastHit: -99, readyAt: 0, exposed: false }));
const cometState = simState(() => ({ readyAt: 0 }));
const scorchState = simState(() => ({ readyAt: 0 }));

const behaviors: Record<number, RuneBehavior> = {
  // ------------------------------------------------------------ Resolve
  // Grasp: 3.5% (melee) / 1.4% (ranged) max health magic on-hit; +5 / +2 permanent health per proc.
  8437: {
    options: [
      { id: 'stacks', label: 'Permanent health procs so far', type: 'number', default: 15, min: 0, max: 200, step: 1, affects: ['damage', 'ehp'] },
      { id: 'charged', label: 'Charged at fight start', type: 'boolean', default: true, affects: ['damage'] },
    ],
    notes: ['Re-charges after 4 s of continuous combat. The heal is not part of any metric yet.'],
    modifiers: (ctx) => [{ stat: 'health', op: 'add', value: ctx.opt<number>('stacks') * (ctx.isMelee ? 5 : 2), kind: 'rune' }],
    hooks: {
      onAttack(sim, hit) {
        const st = sim.state(graspState);
        if (sim.t < st.readyAt) return;
        st.readyAt = sim.t + 4;
        hit.addOnHit({
          source: 'Grasp of the Undying',
          effectId: rid(8437),
          type: 'magic',
          raw: (sim.isMelee ? 0.035 : 0.014) * sim.sheet.total.health,
          tags: ['onHit', 'rune', 'proc'],
        });
      },
    },
  },
  // Aftershock: on immobilize, +45 (+75% bonus) resists capped at 80–150 for 2.5 s,
  // then 25–120 (+8% bonus health) magic damage. 20 s cooldown.
  8439: {
    options: [{ id: 'activeInEhp', label: 'Resist bonus active in eHP', type: 'boolean', default: false, affects: ['ehp'] }],
    hooks: {
      onCC(sim, kind) {
        if (!isImmobilize(kind)) return;
        const st = sim.state(aftershockState);
        if (sim.t < st.readyAt) return;
        st.readyAt = sim.t + 20;
        sim.schedule(2.5, () =>
          sim.deal({
            source: 'Aftershock',
            effectId: rid(8439),
            type: 'magic',
            raw: byLevel(25, 120, sim.level) + 0.08 * bonus(sim.sheet, 'health'),
            tags: ['rune', 'aoe'],
          }),
        );
      },
    },
    defense(ctx) {
      if (!ctx.opt<boolean>('activeInEhp')) return undefined;
      const cap = byLevel(80, 150, ctx.sheet.level);
      const armor = Math.min(cap, 45 + 0.75 * bonus(ctx.sheet, 'armor'));
      const mr = Math.min(cap, 45 + 0.75 * bonus(ctx.sheet, 'mr'));
      return { armor, mr, describe: () => [`Aftershock: +${fmt(armor)} armor, +${fmt(mr)} MR`] };
    },
  },
  // Conditioning: after 12 minutes, +8 armor and MR, and total armor/MR increased by 3%.
  8429: {
    assumptions: ['gameMinute'],
    modifiers: (ctx) =>
      ctx.gameMinute >= 12
        ? [
            { stat: 'armor', op: 'add', value: 8, kind: 'rune' },
            { stat: 'mr', op: 'add', value: 8, kind: 'rune' },
            { stat: 'armor', op: 'mul', value: 1.03 },
            { stat: 'mr', op: 'mul', value: 1.03 },
          ]
        : [],
  },
  // Overgrowth: 3 bonus health per stack; at 15 stacks base and bonus health +3.5%.
  8451: {
    options: [{ id: 'stacks', label: 'Overgrowth stacks', type: 'number', default: 25, min: 0, max: 100, step: 1, affects: ['damage', 'ehp'] }],
    modifiers: (ctx) => {
      const stacks = ctx.opt<number>('stacks');
      return [
        { stat: 'health', op: 'add', value: 3 * stacks, kind: 'rune' },
        ...(stacks >= 15 ? [{ stat: 'health' as const, op: 'mulAll' as const, value: 1.035 }] : []),
      ];
    },
  },

  // ---------------------------------------------------------- Precision
  // Conqueror: stacks (max 12) grant 1.8–4 adaptive (AP units) each.
  8010: {
    options: [{ id: 'startStacks', label: 'Stacks at fight start', type: 'number', default: 0, min: 0, max: 12, step: 1, affects: ['damage'] }],
    notes: ['Ability damage grants 2 stacks once per ability cast. The heal at max stacks is not modeled.'],
    hooks: {
      init(sim) {
        const st = sim.state(conquerorState);
        st.stacks = sim.opt<number>(rid(8010), 'startStacks');
        if (st.stacks > 0) applyConqueror(sim, st);
      },
      onDamage(sim, d) {
        const st = sim.state(conquerorState);
        let gain = 0;
        if (d.tags.includes('basic')) gain = sim.isMelee ? 2 : 1;
        else if (d.tags.includes('ability') && d.slot) {
          const last = st.lastCast[d.slot] ?? -99;
          if (sim.t - last > 0.3) gain = 2;
          st.lastCast[d.slot] = sim.t;
        } else if (d.tags.includes('ability')) gain = 2;
        if (!gain) return;
        if (sim.t > st.until) st.stacks = 0;
        st.stacks = Math.min(12, st.stacks + gain);
        applyConqueror(sim, st);
      },
    },
  },
  // Press the Attack: 3 attacks → 40–160 adaptive damage, then +8% damage. 6 s cooldown.
  8005: {
    hooks: {
      onAttack(sim, hit) {
        const st = sim.state(ptaState);
        if (sim.t < st.readyAt) return;
        if (sim.t - st.lastHit > 4) st.hits = 0;
        st.lastHit = sim.t;
        if (++st.hits < 3) return;
        st.hits = 0;
        st.readyAt = sim.t + 6;
        hit.addOnHit({
          source: 'Press the Attack',
          effectId: rid(8005),
          type: adaptiveType(sim),
          raw: byLevel(40, 160, sim.level),
          tags: ['onHit', 'rune', 'proc'],
        });
        sim.schedule(0, () => (st.exposed = true));
      },
      amp: (sim) => (sim.state(ptaState).exposed ? 0.08 : 0),
    },
  },
  9104: {
    options: [{ id: 'stacks', label: 'Legend stacks', type: 'number', default: 10, min: 0, max: 10, step: 1, affects: ['damage'] }],
    modifiers: (ctx) => [{ stat: 'attackSpeed', op: 'add', value: 3 + 1.5 * ctx.opt<number>('stacks'), kind: 'rune' }],
  },
  9105: {
    options: [{ id: 'stacks', label: 'Legend stacks', type: 'number', default: 10, min: 0, max: 10, step: 1, affects: ['damage'] }],
    // "Gain 1.5 basic ability haste per Legend stack" — basic abilities only, not R.
    modifiers: (ctx) => [{ stat: 'basicAbilityHaste', op: 'add', value: 1.5 * ctx.opt<number>('stacks'), kind: 'rune' }],
  },
  8014: {
    notes: ['Uses simulated target health (see Enemy → starting health).'],
    hooks: { amp: (sim) => (sim.target.hp / sim.target.maxHp < 0.4 ? 0.08 : 0) },
  },
  8017: {
    notes: ['Uses simulated target health (see Enemy → starting health).'],
    hooks: { amp: (sim) => (sim.target.hp / sim.target.maxHp > 0.6 ? 0.08 : 0) },
  },
  // Last Stand: 5% below 60% health, scaling to 11% below 30%.
  8299: {
    assumptions: ['selfHealthPct'],
    hooks: {
      amp(sim) {
        const hp = sim.setting<number>('selfHealthPct') / 100;
        if (hp >= 0.6) return 0;
        return 0.05 + 0.06 * Math.min(1, (0.6 - hp) / 0.3);
      },
    },
  },

  // ------------------------------------------------------------ Sorcery
  // Arcane Comet: 15–100 (+10% bonus AD) (+5% AP), up to double based on travel distance.
  8229: {
    options: [{ id: 'distance', label: 'Distance bonus (%)', type: 'number', default: 0, min: 0, max: 100, step: 10, affects: ['damage'] }],
    notes: ['The comet is assumed to hit.'],
    hooks: {
      onDamage(sim, d) {
        if (!d.tags.includes('ability')) return;
        const st = sim.state(cometState);
        if (sim.t < st.readyAt) return;
        st.readyAt = sim.t + byLevel(20, 8, sim.level);
        sim.schedule(0.8, () => {
          const s = sim.sheet;
          const adPart = 0.1 * bonus(s, 'ad');
          const apPart = 0.05 * s.total.ap;
          const mult = 1 + sim.opt<number>(rid(8229), 'distance') / 100;
          sim.deal({
            source: 'Arcane Comet',
            effectId: rid(8229),
            type: adPart > apPart ? 'physical' : 'magic',
            raw: (byLevel(15, 100, sim.level) + adPart + apPart) * mult,
            tags: ['rune'],
          });
        });
      },
    },
  },
  // Scorch: ability damage burns for 20–40 magic damage after 1 s. 10 s cooldown.
  8237: {
    hooks: {
      onDamage(sim, d) {
        if (!d.tags.includes('ability')) return;
        const st = sim.state(scorchState);
        if (sim.t < st.readyAt) return;
        st.readyAt = sim.t + 10;
        sim.schedule(1, () =>
          sim.deal({ source: 'Scorch', effectId: rid(8237), type: 'magic', raw: byLevel(20, 40, sim.level), tags: ['rune', 'dot'] }),
        );
      },
    },
  },
  8210: {
    modifiers: (ctx) => [
      { stat: 'abilityHaste', op: 'add', value: (ctx.level >= 5 ? 5 : 0) + (ctx.level >= 8 ? 5 : 0), kind: 'rune' },
    ],
    notes: ['The level 11 takedown cooldown refund is not modeled.'],
  },
  8233: {
    assumptions: ['selfHealthPct'],
    modifiers: (ctx) =>
      ctx.selfHealthPct > 70 ? [{ stat: 'adaptiveForce', op: 'add', value: byLevel(3, 30, ctx.level), kind: 'rune' }] : [],
  },
  // Gathering Storm: 4·x·(x−1) AP where x = 10-minute intervals + 1.
  8236: {
    assumptions: ['gameMinute'],
    modifiers: (ctx) => {
      const x = Math.floor(ctx.gameMinute / 10) + 1;
      return [{ stat: 'adaptiveForce', op: 'add', value: 4 * x * (x - 1), kind: 'rune' }];
    },
  },

  // -------------------------------------------------------- Inspiration
  8347: { modifiers: () => [{ stat: 'itemHaste', op: 'add', value: 10, kind: 'rune' }], notes: ['Item/summoner haste do not affect current metrics.'] },
  // Biscuits at 2:00, 4:00, 6:00; each consumed permanently grants +30 max health.
  8345: {
    assumptions: ['gameMinute'],
    modifiers: (ctx) => [{ stat: 'health', op: 'add', value: 30 * Math.min(3, Math.floor(ctx.gameMinute / 2)), kind: 'rune' }],
    notes: ['Assumes every biscuit has been consumed by the current game minute.'],
  },
  // Jack of All Trades: 1 AH per unique item stat type; 8 adaptive at 5, 20 at 10.
  8316: {
    modifiers: (ctx) => {
      const n = ctx.itemStatKeys.size;
      return [
        { stat: 'abilityHaste', op: 'add', value: n, kind: 'rune' },
        { stat: 'adaptiveForce', op: 'add', value: n >= 10 ? 20 : n >= 5 ? 8 : 0, kind: 'rune' },
      ];
    },
  },
};

function applyConqueror(sim: SimApi, st: { stacks: number; until: number }) {
  st.until = sim.t + 5;
  const per = byLevel(1.8, 4, sim.level);
  sim.setBuff('conqueror', [{ stat: 'adaptiveForce', op: 'add', value: per * st.stacks, kind: 'buff' }], 5);
}

const effectCache = new Map<number, Effect>();

export const isRuneModeled = (id: number) => id in behaviors;

export function runeEffect(id: number): Effect {
  const cached = effectCache.get(id);
  if (cached) return cached;
  const data = runesById[id];
  const b = behaviors[id] ?? {};
  const e: Effect = {
    id: rid(id),
    name: data?.name ?? `Rune ${id}`,
    kind: 'rune',
    icon: data ? icons.rune(data.icon) : undefined,
    ...b,
    modifiers: b.modifiers ? (ctx) => b.modifiers!(ctx).map((m) => ({ kind: 'rune' as const, ...m })) : undefined,
  };
  effectCache.set(id, e);
  return e;
}

// ------------------------------------------------------------- stat shards

export interface ShardDef {
  id: string;
  name: string;
  icon: string;
  describe: (level: number) => string;
  effect: Effect;
}

const shard = (
  id: string,
  name: string,
  iconFile: string,
  describe: (level: number) => string,
  mods: Effect['modifiers'],
): ShardDef => ({
  id,
  name,
  icon: icons.shard(iconFile),
  describe,
  effect: { id: `shard:${id}`, name, kind: 'shard', modifiers: mods },
});

export const SHARDS: Record<string, ShardDef> = {
  adaptive: shard('adaptive', 'Adaptive Force', 'statmodsadaptiveforceicon.png', () => '+9 Adaptive Force', () => [
    { stat: 'adaptiveForce', op: 'add', value: 9, kind: 'shard' },
  ]),
  attackSpeed: shard('attackSpeed', 'Attack Speed', 'statmodsattackspeedicon.png', () => '+10% Attack Speed', () => [
    { stat: 'attackSpeed', op: 'add', value: 10, kind: 'shard' },
  ]),
  abilityHaste: shard('abilityHaste', 'Ability Haste', 'statmodscdrscalingicon.png', () => '+8 Ability Haste', () => [
    { stat: 'abilityHaste', op: 'add', value: 8, kind: 'shard' },
  ]),
  moveSpeed: shard('moveSpeed', 'Move Speed', 'statmodsmovementspeedicon.png', () => '+2.5% Move Speed', () => [
    { stat: 'moveSpeedPct', op: 'add', value: 2.5, kind: 'shard' },
  ]),
  healthScaling: shard('healthScaling', 'Health Scaling', 'statmodshealthscalingicon.png', (l) => `+${10 * l} Health (10–180)`, (ctx) => [
    { stat: 'health', op: 'add', value: 10 * ctx.level, kind: 'shard' },
  ]),
  health: shard('health', 'Health', 'statmodshealthplusicon.png', () => '+65 Health', () => [
    { stat: 'health', op: 'add', value: 65, kind: 'shard' },
  ]),
  tenacity: shard('tenacity', 'Tenacity and Slow Resist', 'statmodstenacityicon.png', () => '+15% Tenacity and Slow Resist', () => [
    { stat: 'tenacity', op: 'add', value: 15, kind: 'shard' },
  ]),
};

export const SHARD_ROWS: string[][] = [
  ['adaptive', 'attackSpeed', 'abilityHaste'],
  ['adaptive', 'moveSpeed', 'healthScaling'],
  ['health', 'tenacity', 'healthScaling'],
];
