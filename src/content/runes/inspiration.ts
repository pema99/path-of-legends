/** Inspiration tree. Values from the wiki's Template:Rune_data_* pages. */
import { isImmobilize, simState } from '../../engine/types';
import { notesOnly, rid, type RuneBehavior } from './shared';

const FIRST_STRIKE = rid(8369);

const glacialState = simState(() => ({ readyAt: 0 }));
const firstStrikeState = simState((sim) => ({
  // Only a fight that starts now can be initiated (not the expression model's mid-combat start).
  // Created by the init hook, so this reads the start time.
  armed: sim.opt<boolean>(FIRST_STRIKE, 'strikeFirst') && sim.combatTime === 0,
  until: -1,
}));

export const inspiration: Record<number, RuneBehavior> = {
  // Glacial Augment: "Immobilizing an enemy champion creates icy zones that last 3 (+100% of the
  // immobilize duration) seconds. Enemies within are slowed [...] and deal 15% less damage to your
  // allies, excluding yourself." 25 s cooldown.
  8351: {
    notes: [
      'The target is assumed to stay in the icy zone: it is slowed for 3 s plus the immobilize duration (this matters for Cheap Shot and slow-triggered items).',
      'The damage reduction only protects allies, not you.',
    ],
    // Its slow only feeds slow-triggered effects; no damage.
    analytic: {},
    hooks: {
      onCC(sim, kind, duration) {
        if (!isImmobilize(kind)) return;
        const st = sim.state(glacialState);
        if (sim.t < st.readyAt) return;
        st.readyAt = sim.t + 25;
        sim.applyCC('slow', 3 + duration);
      },
    },
  },
  8360: notesOnly('Summoner spell swaps: summoner spells are not modeled.'),
  // First Strike: "Initiating combat with an enemy champion grants First Strike for 3 seconds,
  // causing all of your post-mitigation damage against champions to deal 7% bonus true damage."
  8369: {
    options: [{ id: 'strikeFirst', label: 'You start the fight (combos)', type: 'boolean', default: true, affects: ['damage'] }],
    notes: [
      'Active for the first 3 s after your first damage of the fight, so it only affects combo damage (one fight, so the cooldown never comes back).',
      'The 7% is of damage after amplifiers, and amplifiers apply again to the bonus. The gold is not modeled.',
    ],
    analytic: {
      late: true,
      // 7% of the damage of the first 3 s of a fight, as true damage (amplified again).
      damage: (ctx, w) =>
        w.fresh && ctx.opt<boolean>('strikeFirst') && w.duration > 0 ? { true: 0.07 * ctx.dealt * Math.min(1, 3 / w.duration) } : {},
    },
    hooks: {
      // Create the state at fight start (it reads the start time).
      init: (sim) => void sim.state(firstStrikeState),
      onDamage(sim, d) {
        if (d.effectId === FIRST_STRIKE) return;
        const st = sim.state(firstStrikeState);
        if (st.armed) {
          st.armed = false;
          st.until = sim.t + 3;
        }
        if (sim.t > st.until) return;
        sim.deal({ source: 'First Strike', effectId: FIRST_STRIKE, type: 'true', raw: 0.07 * d.final, tags: ['rune', 'proc'] });
      },
    },
  },
  8306: notesOnly('Hexflash: summoner spells and movement are not modeled.'),
  8304: notesOnly('Free boots and +10 movement speed on boots: gold and movement speed do not affect any metric.'),
  8321: notesOnly('Gold refund on legendary items: build cost (per-gold metrics) uses the full item price.'),
  // Triple Tonic: Elixir of Avarice at 3, Elixir of Force at 6 ("Grants 25 adaptive force for 60
  // seconds"), Elixir of Skill at 9 (one skill point).
  8313: {
    options: [{ id: 'force', label: 'Elixir of Force active (level 6+)', type: 'boolean', default: false, affects: ['damage'] }],
    notes: ['Elixir of Skill: add its skill point in the skill order yourself. Elixir of Avarice (gold) is not modeled.'],
    modifiers: (ctx) =>
      ctx.opt<boolean>('force') && ctx.level >= 6 ? [{ stat: 'adaptiveForce', op: 'add', value: 25, kind: 'rune' }] : [],
  },
  8352: notesOnly('Potions are not part of the fight.'),
  // Biscuits at 2:00, 4:00, 6:00; each consumed permanently grants +30 max health.
  8345: {
    assumptions: ['gameMinute'],
    modifiers: (ctx) => [{ stat: 'health', op: 'add', value: 30 * Math.min(3, Math.floor(ctx.gameMinute / 2)), kind: 'rune' }],
    notes: ['Assumes every biscuit has been consumed by the current game minute.'],
  },
  8347: { modifiers: () => [{ stat: 'itemHaste', op: 'add', value: 10, kind: 'rune' }], notes: ['Summoner spell haste is not part of any metric. Item haste shortens item active cooldowns.'] },
  8410: notesOnly('Movement speed toward impaired enemies: does not affect any metric.'),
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
