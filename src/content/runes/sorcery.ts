/** Sorcery tree. Values from the wiki's Template:Rune_data_* pages. */
import { bonus, simState, type DamageInstance, type SimApi } from '../../engine/types';
import { covered, procs } from '../../engine/analytic';
import { byLevel } from '../util';
import { adaptiveOf, adaptiveType, notesOnly, rid, variableType, type RuneBehavior } from './shared';

const AERY = rid(8214);
const DEATHFIRE = rid(8992);

const cometState = simState(() => ({ readyAt: 0 }));
const scorchState = simState(() => ({ readyAt: 0 }));
const aeryState = simState(() => ({ readyAt: 0 }));

// Deathfire Touch burn: one tick closure per simulation, so ticking allocates nothing.
const DEATHFIRE_TAGS: DamageInstance['tags'] = ['rune', 'dot'];
const deathfireState = simState((sim) => {
  const st = {
    /** Burn ends after this time. */
    until: -1,
    /** When the current continuous burn began (for the +75% after 3 s). */
    start: 0,
    /** A tick is scheduled. */
    ticking: false,
    tick: () => {},
    /** Reused for every tick (deal() copies what it keeps). */
    hit: { source: 'Deathfire Touch', effectId: DEATHFIRE, type: 'magic', raw: 0, tags: DEATHFIRE_TAGS } as DamageInstance,
  };
  st.tick = () => {
    if (sim.t > st.until + 1e-9) {
      st.ticking = false;
      return;
    }
    if (sim.target.targetable) {
      const s = sim.sheet;
      const mult = sim.t - st.start >= 3 - 1e-9 ? 1.75 : 1;
      st.hit.raw = mult * (byLevel(1.5, 6, sim.level) + 0.035 * bonus(s, 'ad') + 0.0125 * s.total.ap);
      sim.deal(st.hit);
    }
    if (sim.t + 0.5 <= st.until + 1e-9) sim.schedule(0.5, st.tick, 'dot');
    else st.ticking = false;
  };
  return st;
});

/** Aery's return flight speed: 200 at levels 1–5, 300 at 6–10, 600 at 11+. */
const aeryReturnSpeed = (level: number) => (level >= 11 ? 600 : level >= 6 ? 300 : 200);

function aeryPounce(sim: SimApi) {
  if (!sim.target.targetable) return;
  const s = sim.sheet;
  sim.deal({
    source: 'Summon Aery',
    effectId: AERY,
    type: adaptiveType(sim),
    raw: byLevel(10, 50, sim.level) + 0.1 * bonus(s, 'ad') + 0.05 * s.total.ap,
    tags: ['rune', 'proc'],
  });
}

export const sorcery: Record<number, RuneBehavior> = {
  // Summon Aery: "Damaging basic attacks, abilities, and item effects against an enemy champion
  // signal Aery to pounce at them over 0.45 seconds, dealing 10–50 (+10% bonus AD) (+5% AP)
  // adaptive damage. She then lingers on the target for 2 seconds before flying back, and cannot be
  // sent out again until she returns. Return speed 200 / 300 / 600 at levels 1–5 / 6–10 / 11+;
  // she is picked up within 200 units of the user. Does not trigger on persistent proc damage."
  8214: {
    notes: [
      'Aery is sent again 0.45 s (pounce) + 2 s (linger) + return flight after each pounce. The return flight is 0 for melee and 350 units at the level-based return speed for ranged champions (550 range, picked up at 200 units).',
      'The ally shield is not modeled.',
    ],
    analytic: {
      damage: (ctx, w) => {
        let events = w.attacks + w.abilityHits;
        for (const k in w.itemActions) events += w.itemActions[k as keyof typeof w.itemActions] ?? 0;
        if (!(events > 0)) return {};
        const away = 0.45 + 2 + (ctx.isMelee ? 0 : 350 / aeryReturnSpeed(ctx.level));
        const s = ctx.sheet;
        const n = procs(events, w, away + (w.fresh ? 0 : 0.5 * (w.duration / events)));
        return { [adaptiveOf(s)]: n * (byLevel(10, 50, ctx.level) + 0.1 * bonus(s, 'ad') + 0.05 * s.total.ap) };
      },
    },
    hooks: {
      onDamage(sim, d) {
        const st = sim.state(aeryState);
        if (sim.t < st.readyAt) return;
        const tags = d.tags;
        if (!(tags.includes('basic') || tags.includes('ability') || (tags.includes('item') && !tags.includes('dot')))) return;
        const returnTime = sim.isMelee ? 0 : 350 / aeryReturnSpeed(sim.level);
        st.readyAt = sim.t + 0.45 + 2 + returnTime;
        sim.schedule(0.45, () => aeryPounce(sim));
      },
    },
  },
  // Arcane Comet: 15–100 (+10% bonus AD) (+5% AP), up to double based on travel distance.
  8229: {
    options: [{ id: 'distance', label: 'Distance bonus (%)', type: 'number', default: 0, min: 0, max: 100, step: 10, affects: ['damage'] }],
    notes: ['The comet is assumed to hit.'],
    analytic: {
      damage: (ctx, w) => {
        const s = ctx.sheet;
        const adPart = 0.1 * bonus(s, 'ad');
        const apPart = 0.05 * s.total.ap;
        const mult = 1 + ctx.opt<number>('distance') / 100;
        const n = procs(w.abilityHits, w, byLevel(20, 8, ctx.level));
        return { [variableType(adPart, apPart)]: n * (byLevel(15, 100, ctx.level) + adPart + apPart) * mult };
      },
    },
    hooks: {
      onDamage(sim, d) {
        if (!d.tags.includes('ability')) return;
        const st = sim.state(cometState);
        if (sim.t < st.readyAt) return;
        st.readyAt = sim.t + byLevel(20, 8, sim.level);
        sim.schedule(0.8, () => {
          if (!sim.target.targetable) return; // e.g. devoured meanwhile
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
  8230: notesOnly('Movement speed and slow resist: do not affect any metric.'),
  // Deathfire Touch: "Dealing ability damage to enemy champions inflicts a burn that deals
  // 1.5–6 (+3.5% bonus AD) (+1.25% AP) magic damage every 0.5 seconds. After the burn has lingered
  // for 3 seconds, its damage is increased by 75%. Duration: spell damage 4 s, area damage 2 s,
  // persistent damage 1 s; refreshed on subsequent applications."
  8992: {
    notes: [
      "Burn duration from the damage's tags: damage over time 1 s, area 2 s, otherwise 4 s. A refresh never shortens the burn.",
      'Ticks are skipped while the target is untargetable (e.g. Devoured).',
    ],
    analytic: {
      // Burns (4 s) refreshed by ability hits, ticking every 0.5 s; +75% once a burn has lasted 3 s.
      damage: (ctx, w) => {
        const hits = w.abilityHits;
        if (!(hits > 0)) return {};
        const up = covered(hits, w, 4);
        const chains = w.fresh ? 1 : Math.max(1e-9, hits * Math.exp((-hits / w.duration) * 4));
        const len = up / chains;
        const late = len > 3 ? (len - 3) / len : 0;
        const s = ctx.sheet;
        const tick = byLevel(1.5, 6, ctx.level) + 0.035 * bonus(s, 'ad') + 0.0125 * s.total.ap;
        return { magic: 2 * up * tick * (1 + 0.75 * late) };
      },
    },
    hooks: {
      onDamage(sim, d) {
        const tags = d.tags;
        if (!tags.includes('ability')) return;
        const st = sim.state(deathfireState);
        const duration = tags.includes('dot') ? 1 : tags.includes('aoe') ? 2 : 4;
        if (sim.t > st.until + 1e-9) st.start = sim.t;
        st.until = Math.max(st.until, sim.t + duration);
        if (!st.ticking) {
          st.ticking = true;
          sim.schedule(0.5, st.tick, 'dot');
        }
      },
    },
  },
  // Axiom Arcanist: "Your ultimate has 12% increased damage (reduced to 8% for area of effect
  // abilities), healing and shielding." Wiki notes: "will not amplify self-healing effects".
  8224: {
    notes: ['The takedown cooldown refund is not modeled (DESIGN §8 #24).'],
    analytic: {
      amp: () => ({ R: 0.12, Raoe: 0.08 }),
      restoreAmp: (_ctx, type, ally, _w, slot) => (slot === 'R' && (type === 'shield' || ally) ? 0.12 : 0),
    },
    hooks: {
      amp: (_sim, inst) => (inst.slot === 'R' ? (inst.tags.includes('aoe') ? 0.08 : 0.12) : 0),
      restoreAmp: (_sim, type, o) => (o.slot === 'R' && (type === 'shield' || o.ally) ? 0.12 : 0),
    },
  },
  8226: notesOnly('Bonus mana and mana restoration: mana is not a constraint (DESIGN §8 #19).'),
  8275: notesOnly('Movement speed after summoner spells: does not affect any metric.'),
  8210: {
    modifiers: (ctx) => [
      { stat: 'abilityHaste', op: 'add', value: (ctx.level >= 5 ? 5 : 0) + (ctx.level >= 8 ? 5 : 0), kind: 'rune' },
    ],
    notes: ['The level 11 takedown cooldown refund is not modeled.'],
  },
  // Celerity: "All movement speed bonuses increase in effectiveness by 7%. Additionally, you gain
  // 1% bonus movement speed." Movement only matters for Energized charging while moving.
  8234: {
    notes: ['Movement speed only matters for Energized charge under the "Moving" setting.'],
    modifiers: () => [
      { stat: 'moveSpeedPct', op: 'add', value: 1, kind: 'rune' },
      { stat: 'moveSpeedPct', op: 'mul', value: 1.07 },
      { stat: 'moveSpeed', op: 'mulBonus', value: 1.07 },
    ],
  },
  8233: {
    assumptions: ['selfHealthPct'],
    modifiers: (ctx) =>
      ctx.selfHealthPct > 70 ? [{ stat: 'adaptiveForce', op: 'add', value: byLevel(3, 30, ctx.level), kind: 'rune' }] : [],
  },
  // Scorch: ability damage burns for 20–40 magic damage after 1 s. 10 s cooldown.
  8237: {
    analytic: { damage: (ctx, w) => ({ magic: procs(w.abilityHits, w, 10) * byLevel(20, 40, ctx.level) }) },
    hooks: {
      onDamage(sim, d) {
        if (!d.tags.includes('ability')) return;
        const st = sim.state(scorchState);
        if (sim.t < st.readyAt) return;
        st.readyAt = sim.t + 10;
        sim.schedule(1, () => {
          if (sim.target.targetable)
            sim.deal({ source: 'Scorch', effectId: rid(8237), type: 'magic', raw: byLevel(20, 40, sim.level), tags: ['rune', 'dot'] });
        });
      },
    },
  },
  // Waterwalking: "While in the river, gain 10 bonus movement speed and 13–30 adaptive force."
  8232: {
    options: [{ id: 'inRiver', label: 'Fighting in the river', type: 'boolean', default: false, affects: ['damage'] }],
    modifiers: (ctx) =>
      ctx.opt<boolean>('inRiver')
        ? [
            { stat: 'adaptiveForce', op: 'add', value: byLevel(13, 30, ctx.level), kind: 'rune' },
            { stat: 'moveSpeed', op: 'add', value: 10, kind: 'rune' },
          ]
        : [],
  },
  // Gathering Storm: 4·x·(x−1) AP where x = 10-minute intervals + 1.
  8236: {
    assumptions: ['gameMinute'],
    modifiers: (ctx) => {
      const x = Math.floor(ctx.gameMinute / 10) + 1;
      return [{ stat: 'adaptiveForce', op: 'add', value: 4 * x * (x - 1), kind: 'rune' }];
    },
  },
};
