/**
 * Energized (Statikk Shiv, Rapid Firecannon, Stormrazor, Voltaic Cyclosword).
 *
 * Wiki (Template:Energized info): each basic attack generates 6 Energize stacks, and
 * 1 stack is generated per 24 units traveled, up to 100. At 100 the next basic attack
 * consumes them all to trigger every Energized effect on-hit. All Energized items share
 * one stack pool.
 *
 * Assumptions (DESIGN.md §8 #22): the fight starts fully charged; movement only charges
 * stacks under the global "movement" setting ('moving' = moving at full speed the whole
 * fight, which is optimistic; 'still' = attacks only).
 */
import { simState, type SimApi } from '../../engine/types';

const MAX = 100;
const PER_ATTACK = 6;
const UNITS_PER_STACK = 24;

const energizedState = simState((sim) => ({
  stacks: MAX, // charged at fight start
  lastUpdate: sim.t,
  /** Time of the attack already counted (several items see the same attack). */
  countedAttack: -1,
  /** Time of the attack that consumed a full charge. */
  procAt: -1,
}));

const moveSpeed = (sim: SimApi) => sim.sheet.total.moveSpeed * (1 + sim.sheet.total.moveSpeedPct / 100);

/** Add movement stacks accumulated since the last update. */
function chargeFromMovement(sim: SimApi, st: { stacks: number; lastUpdate: number }) {
  if (sim.setting<string>('movement') === 'moving')
    st.stacks = Math.min(MAX, st.stacks + ((sim.t - st.lastUpdate) * moveSpeed(sim)) / UNITS_PER_STACK);
  st.lastUpdate = sim.t;
}

/**
 * Call from an Energized item's `onAttack`. Returns true if this attack consumes a full
 * charge (so the item adds its Energized on-hit effect). `bonusStacks` is the item's own
 * extra stacks per attack (Statikk Shiv: 9).
 */
export function energizedAttack(sim: SimApi, bonusStacks = 0): boolean {
  const st = sim.state(energizedState);
  if (st.countedAttack !== sim.t) {
    st.countedAttack = sim.t;
    chargeFromMovement(sim, st);
    if (st.stacks >= MAX) {
      st.procAt = sim.t;
      st.stacks = 0;
    }
    st.stacks = Math.min(MAX, st.stacks + PER_ATTACK);
  }
  if (bonusStacks) st.stacks = Math.min(MAX, st.stacks + bonusStacks);
  return st.procAt === sim.t;
}

/**
 * Consume a full charge outside a basic attack (Voltaic Cyclosword's Galvanize: ability
 * damage triggers Energized effects if ready). Returns true if it fired.
 */
export function energizedConsume(sim: SimApi): boolean {
  const st = sim.state(energizedState);
  chargeFromMovement(sim, st);
  if (st.stacks < MAX) return false;
  st.stacks = 0;
  st.procAt = sim.t;
  return true;
}
