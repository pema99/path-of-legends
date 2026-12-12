/** Domination tree. Values from the wiki's Template:Rune_data_* pages. */
import { bonus, simState, type AnalyticWindow, type Modifier, type SimApi, type CCKind } from '../../engine/types';
import { procs } from '../../engine/analytic';
import { byLevel } from '../util';
import { adaptiveOf, adaptiveType, isNonProc, notesOnly, rid, variableType, type RuneBehavior } from './shared';

const ELECTROCUTE = rid(8112);
const DARK_HARVEST = rid(8128);
const HAIL_OF_BLADES = rid(9923);
const CHEAP_SHOT = rid(8126);
const SUDDEN_IMPACT = rid(8143);

const electrocuteState = simState(() => ({
  readyAt: 0,
  /** Times of the two most recent stacks (older, newer). */
  older: -99,
  newer: -99,
  /** Casts that already gave a stack (one per cast instance, whatever its number of hits). */
  counted: new Set<number>(),
  /** Last stack time from an item effect (several items hitting at once count once). */
  lastItem: -99,
}));
const darkHarvestState = simState((sim) => ({ readyAt: 0, souls: sim.opt<number>(DARK_HARVEST, 'souls') }));
const hailState = simState(() => ({ readyAt: 0, stacks: 0, until: -1 }));
const tasteState = simState(() => ({ readyAt: 0 }));
const cheapShotState = simState(() => ({ readyAt: 0 }));
const suddenImpactState = simState((sim) => {
  const mode = sim.opt<string>(SUDDEN_IMPACT, 'trigger');
  return { mode, readyAt: mode === 'never' ? Infinity : 0, armedUntil: -1 };
});

// Hail of Blades: 90% (melee) / 60% (ranged) bonus attack speed while active.
const HOB_BUFF = 'rune:hailOfBlades';
const HOB_MELEE: Modifier[] = [{ stat: 'attackSpeed', op: 'add', value: 90, kind: 'buff' }];
const HOB_RANGED: Modifier[] = [{ stat: 'attackSpeed', op: 'add', value: 60, kind: 'buff' }];

function electrocuteStrike(sim: SimApi) {
  if (!sim.target.targetable) return;
  const s = sim.sheet;
  const adPart = 0.1 * bonus(s, 'ad');
  const apPart = 0.05 * s.total.ap;
  sim.deal({
    source: 'Electrocute',
    effectId: ELECTROCUTE,
    type: variableType(adPart, apPart),
    raw: byLevel(70, 240, sim.level) + adPart + apPart,
    tags: ['rune', 'proc'],
  });
}

function hailOnHit(sim: SimApi) {
  const s = sim.sheet;
  return {
    source: 'Hail of Blades',
    effectId: HAIL_OF_BLADES,
    type: 'true' as const,
    raw: byLevel(2, 20, sim.level) + 0.12 * bonus(s, 'ad') + 0.1 * s.total.ap,
    tags: ['onHit' as const, 'rune' as const, 'proc' as const],
  };
}

/** Hail of Blades cycles: 3 attacks, then 10 s of cooldown. */
function hailCycles(w: AnalyticWindow) {
  if (!(w.attacks > 0)) return 0;
  const gap = w.duration / w.attacks;
  return procs(w.attacks / 3, w, 10 + 3 * gap);
}

const CC_KINDS: CCKind[] = ['slow', 'silence', 'stun', 'knockup', 'suppress', 'root', 'fear', 'charm', 'taunt', 'sleep'];

export const domination: Record<number, RuneBehavior> = {
  // Electrocute: "Damaging basic attacks, abilities, item effects [...] apply stacks against enemy
  // champions, up to one per cast instance. Applying 3 stacks within 3 seconds causes them to be
  // struck by lightning after a 0.25-second delay, dealing 60 + 10 × level (+10% bonus AD)
  // (+5% AP) physical or magic damage" (variable damage). 20 s cooldown.
  8112: {
    notes: [
      'Stacks: one per basic attack, one per ability or item-active cast (all its hits, ticks and pets count once), one per item effect hit. Crowd control alone adds no stacks.',
    ],
    analytic: {
      // 3 stacks within 3 s, then 20 s of cooldown.
      damage: (ctx, w) => {
        let events = w.attacks + w.casts;
        for (const k in w.itemActions) events += w.itemActions[k as keyof typeof w.itemActions] ?? 0;
        if (events < (w.fresh ? 3 : 1e-9)) return {};
        const gap = w.duration / events;
        if (2 * gap > 3) return {};
        const s = ctx.sheet;
        const adPart = 0.1 * bonus(s, 'ad');
        const apPart = 0.05 * s.total.ap;
        return { [variableType(adPart, apPart)]: procs(events / 3, w, 20 + 2 * gap) * (byLevel(70, 240, ctx.level) + adPart + apPart) };
      },
    },
    hooks: {
      onDamage(sim, d) {
        const st = sim.state(electrocuteState);
        const t = sim.t;
        if (t < st.readyAt) return;
        const tags = d.tags;
        if (tags.includes('basic')) {
          // the attack itself; its on-hit effects are part of the same instance
        } else if (tags.includes('ability') || (d.castId > 0 && tags.includes('item') && !tags.includes('onHit'))) {
          if (d.castId > 0) {
            if (st.counted.has(d.castId)) return;
            st.counted.add(d.castId);
          }
        } else if (tags.includes('item') && !tags.includes('dot') && !tags.includes('onHit')) {
          if (st.lastItem === t) return;
          st.lastItem = t;
        } else return;
        if (st.older >= t - 3) {
          st.older = st.newer = -99;
          st.readyAt = t + 20;
          sim.schedule(0.25, () => electrocuteStrike(sim));
        } else {
          st.older = st.newer;
          st.newer = t;
        }
      },
    },
  },
  // Dark Harvest: "Dealing pet or non-proc damage against enemy champions below 50% of their
  // maximum health deals 30 (+11 per Soul) (+10% bonus AD) (+5% AP) bonus adaptive damage and,
  // after a 1.75-second delay, reaps 1 Soul. 35 s cooldown (resets on takedown)."
  8128: {
    options: [{ id: 'souls', label: 'Souls at fight start', type: 'number', default: 10, min: 0, max: 100, step: 1, affects: ['damage'] }],
    notes: [
      'Uses simulated target health (see Enemy → starting health). Souls reaped during the fight count; the takedown cooldown reset does not (DESIGN §8 #24).',
    ],
    analytic: {
      // Every 35 s while the target is below 50% health.
      damage: (ctx, w) => {
        if (!(ctx.targetBelow(0.5) > 0) || !(w.attacks + w.abilityHits > 0)) return {};
        const s = ctx.sheet;
        const n = procs(Infinity, w, 35);
        return { [adaptiveOf(s)]: n * (30 + 11 * ctx.opt<number>('souls') + 0.1 * bonus(s, 'ad') + 0.05 * s.total.ap) };
      },
    },
    hooks: {
      onDamage(sim, d) {
        const st = sim.state(darkHarvestState);
        if (sim.t < st.readyAt || !isNonProc(d.tags)) return;
        if (sim.target.hp >= 0.5 * sim.target.maxHp) return;
        st.readyAt = sim.t + 35;
        const s = sim.sheet;
        sim.deal({
          source: 'Dark Harvest',
          effectId: DARK_HARVEST,
          type: adaptiveType(sim),
          raw: 30 + 11 * st.souls + 0.1 * bonus(s, 'ad') + 0.05 * s.total.ap,
          tags: ['rune', 'proc'],
        });
        sim.schedule(1.75, () => st.souls++);
      },
    },
  },
  // Hail of Blades: "Starting an attack against an enemy champion triggers Hail of Blades [...]
  // you gain 2 stacks for 3 seconds, refreshing on attacks until all stacks are consumed. Stacks
  // are consumed per basic attack. While active, gain 90% (melee) / 60% (ranged) bonus attack
  // speed, may exceed the attack speed cap, and basic attacks deal 2–20 (+12% bonus AD) (+10% AP)
  // bonus true damage. The triggering attack benefits." Cooldown 10 s after the effect ends.
  9923: {
    notes: [
      'The triggering attack and the 2 following attacks deal the bonus true damage.',
      'The attack speed applies from the attack after the triggering one landed until the last stack is consumed on landing (attack timers are set when an attack starts).',
      'The attack speed cap is not lifted, and attack resets do not add stacks.',
    ],
    analytic: {
      onHit: true,
      damage: (ctx, w) => {
        const s = ctx.sheet;
        const hits = Math.min(w.attacks, 3 * hailCycles(w));
        return { true: hits * (byLevel(2, 20, ctx.level) + 0.12 * bonus(s, 'ad') + 0.1 * s.total.ap) };
      },
      // The attack speed covers the two attacks after the first.
      stats: (ctx, w) => {
        if (!(w.attacks > 0)) return [];
        const boost = ctx.isMelee ? 90 : 60;
        const fast = (2 * (w.duration / w.attacks)) / (1 + boost / 100);
        const up = Math.min(1, (hailCycles(w) * fast) / w.duration);
        return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: boost * up, kind: 'buff' }] : [];
      },
    },
    hooks: {
      onAttack(sim, hit) {
        const st = sim.state(hailState);
        if (st.stacks > 0 && sim.t > st.until) {
          // Expired unused: the cooldown started when the buff ran out.
          st.readyAt = st.until + 10;
          st.stacks = 0;
        }
        if (st.stacks > 0) {
          hit.addOnHit(hailOnHit(sim));
          if (--st.stacks === 0) {
            sim.clearBuff(HOB_BUFF);
            st.readyAt = sim.t + 10;
          } else {
            st.until = sim.t + 3;
            sim.setBuff(HOB_BUFF, sim.isMelee ? HOB_MELEE : HOB_RANGED, 3);
          }
        } else if (sim.t >= st.readyAt) {
          hit.addOnHit(hailOnHit(sim));
          st.stacks = 2;
          st.until = sim.t + 3;
          sim.setBuff(HOB_BUFF, sim.isMelee ? HOB_MELEE : HOB_RANGED, 3);
        }
      },
    },
  },
  // Cheap Shot: "Non-proc damage deals 10–45 bonus true damage to enemy champions affected by
  // [immobilize, slow, ...]. The target must already be impaired prior to the damaging attack."
  // 4 s cooldown.
  8126: {
    notes: ['Triggers on slows and immobilizes applied by your own kit (blinds, silences etc. are not tracked).'],
    analytic: {
      // A hit on a crowd-controlled target: about one per crowd control, at most one per 4 s.
      damage: (ctx, w) => ({ true: procs(Math.min(w.cc, w.attacks + w.abilityHits), w, 4) * byLevel(10, 45, ctx.level) }),
    },
    hooks: {
      onDamage(sim, d) {
        const st = sim.state(cheapShotState);
        if (sim.t < st.readyAt || !isNonProc(d.tags)) return;
        const tg = sim.target;
        // Any crowd control qualifies (slows, silences and every immobilize).
        if (!CC_KINDS.some((k) => tg.hasDebuff(k))) return;
        st.readyAt = sim.t + 4;
        sim.deal({ source: 'Cheap Shot', effectId: CHEAP_SHOT, type: 'true', raw: byLevel(10, 45, sim.level), tags: ['rune', 'proc'] });
      },
    },
  },
  // Taste of Blood: "Damaging an enemy champion heals you for 16–40 (+ 10% bonus AD) (+ 5% AP).
  // Does not trigger at full health." 20 s cooldown.
  8139: {
    assumptions: ['selfHealthPct'],
    analytic: {
      restore: (ctx, w) => {
        if (ctx.setting<number>('selfHealthPct') >= 100) return [];
        const s = ctx.sheet;
        const n = procs(w.attacks + w.abilityHits, w, 20);
        return [{ type: 'heal', amount: n * (byLevel(16, 40, ctx.level) + 0.1 * bonus(s, 'ad') + 0.05 * s.total.ap) }];
      },
    },
    hooks: {
      onDamage(sim) {
        if (sim.setting<number>('selfHealthPct') >= 100) return;
        const st = sim.state(tasteState);
        if (sim.t < st.readyAt) return;
        st.readyAt = sim.t + 20;
        const s = sim.sheet;
        sim.heal(byLevel(16, 40, sim.level) + 0.1 * bonus(s, 'ad') + 0.05 * s.total.ap, { source: 'Taste of Blood', effectId: rid(8139) });
      },
    },
  },
  // Sudden Impact: "Dealing damage to an enemy champion within 4 seconds of using a dash or blink,
  // or exiting stealth, deals 20–80 bonus true damage." 10 s cooldown, starting after the damage.
  8143: {
    options: [
      {
        id: 'trigger',
        label: 'Dash / blink before damage',
        type: 'select',
        default: 'dash',
        choices: [
          { value: 'dash', label: 'When you dash or blink (simulated)' },
          { value: 'opener', label: 'Once, to start the fight' },
          { value: 'cooldown', label: 'Whenever Sudden Impact is ready' },
          { value: 'never', label: 'Never' },
        ],
        affects: ['damage'],
        help: 'Simulated: triggered by abilities that dash or blink (e.g. Abyssal Dive). The other choices assume a dash or stealth you do outside the rotation.',
      },
    ],
    analytic: {
      damage: (ctx, w) => {
        const hits = w.attacks + w.abilityHits;
        if (!(hits > 0)) return {};
        const mode = ctx.opt<string>('trigger');
        const n =
          mode === 'dash' ? procs(Math.min(w.dashes, hits), w, 10)
          : mode === 'cooldown' ? procs(hits, w, 10)
          : mode === 'opener' && w.fresh ? 1
          : 0;
        return { true: n * byLevel(20, 80, ctx.level) };
      },
    },
    hooks: {
      onDash(sim) {
        const st = sim.state(suddenImpactState);
        if (st.mode === 'dash') st.armedUntil = sim.t + 4;
      },
      onDamage(sim, d) {
        const st = sim.state(suddenImpactState);
        if (sim.t < st.readyAt || d.effectId === SUDDEN_IMPACT) return;
        if (st.mode === 'dash') {
          if (sim.t > st.armedUntil) return;
          st.armedUntil = -1;
          st.readyAt = sim.t + 10;
        } else st.readyAt = st.mode === 'cooldown' ? sim.t + 10 : Infinity;
        sim.deal({ source: 'Sudden Impact', effectId: SUDDEN_IMPACT, type: 'true', raw: byLevel(20, 80, sim.level), tags: ['rune', 'proc'] });
      },
    },
  },
  8137: notesOnly('Ward tracking: vision does not affect any metric.'),
  8140: notesOnly('Trinket haste per takedown: does not affect any metric.'),
  8141: notesOnly('Ward health and duration: vision does not affect any metric.'),
  8135: notesOnly('Gold on unique takedowns: does not affect any metric (build cost is what you pay).'),
  8105: notesOnly('Out-of-combat movement speed: does not affect any metric.'),
  // Ultimate Hunter: "Gain 6 (+5 per Bounty Hunter stack) ultimate haste, up to 31 at 5 stacks."
  8106: {
    options: [
      {
        id: 'stacks',
        label: 'Bounty Hunter stacks (unique takedowns)',
        type: 'number',
        default: 5,
        min: 0,
        max: 5,
        step: 1,
        affects: ['damage'],
      },
    ],
    modifiers: (ctx) => [{ stat: 'ultimateHaste', op: 'add', value: 6 + 5 * ctx.opt<number>('stacks'), kind: 'rune' }],
  },
};
