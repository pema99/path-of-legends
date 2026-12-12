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
import { simState, type AnalyticContext, type AnalyticWindow, type AttackHit, type SimApi } from '../../engine/types';

const MAX = 100;
const PER_ATTACK = 6;
const UNITS_PER_STACK = 24;

const energizedState = simState((sim) => ({
  stacks: MAX, // charged at fight start
  lastUpdate: sim.t,
  /** The attack already counted (several items see the same attack). */
  counted: null as AttackHit | null,
  /** The attack that consumed a full charge. */
  procHit: null as AttackHit | null,
  /** Each Energized item's effect, for charges spent outside an attack (Galvanize). */
  effects: [] as ((sim: SimApi) => void)[],
}));

const moveSpeed = (sim: SimApi) => sim.sheet.total.moveSpeed * (1 + sim.sheet.total.moveSpeedPct / 100);

/** Add movement stacks accumulated since the last update. */
function chargeFromMovement(sim: SimApi, st: { stacks: number; lastUpdate: number }) {
  if (sim.setting<string>('movement') === 'moving')
    st.stacks = Math.min(MAX, st.stacks + ((sim.t - st.lastUpdate) * moveSpeed(sim)) / UNITS_PER_STACK);
  st.lastUpdate = sim.t;
}

/**
 * Call from an Energized item's `onAttack` with the attack. Returns true if this attack
 * consumes a full charge (so the item adds its Energized on-hit effect). One attack counts once,
 * however many items or same-time strikes see it. `bonusStacks` is the item's own extra stacks
 * per attack (Statikk Shiv: 9).
 */
export function energizedAttack(sim: SimApi, hit: AttackHit, bonusStacks = 0): boolean {
  const st = sim.state(energizedState);
  if (st.counted !== hit) {
    st.counted = hit;
    chargeFromMovement(sim, st);
    if (st.stacks >= MAX) {
      st.procHit = hit;
      st.stacks = 0;
    }
    st.stacks = Math.min(MAX, st.stacks + PER_ATTACK);
  }
  if (bonusStacks) st.stacks = Math.min(MAX, st.stacks + bonusStacks);
  return st.procHit === hit;
}

/**
 * Register an Energized item's effect (from its `init` hook), dealt when a full charge is spent
 * outside a basic attack.
 */
export function onEnergizedConsume(sim: SimApi, effect: (sim: SimApi) => void) {
  sim.state(energizedState).effects.push(effect);
}

/**
 * Consume a full charge outside a basic attack (Voltaic Cyclosword's Galvanize: ability damage
 * "triggers the effects of Energized attacks"): every registered Energized effect fires.
 * Returns true if it fired.
 */
export function energizedConsume(sim: SimApi): boolean {
  const st = sim.state(energizedState);
  chargeFromMovement(sim, st);
  if (st.stacks < MAX) return false;
  st.stacks = 0;
  for (const effect of st.effects) effect(sim);
  return true;
}

/**
 * Energized procs over a window in closed form: charge comes from attacks (6 + the item's own
 * bonus each) and, under "Moving", from movement; every 100 is a proc. A fight starts charged
 * (one proc on the first attack). `galvanize`: ability hits spend charges too (Voltaic Cyclosword).
 */
export function energizedProcs(ctx: AnalyticContext, w: AnalyticWindow, bonusStacks = 0, galvanize = false) {
  const spenders = w.attacks + (galvanize ? w.abilityHits : 0);
  if (!(spenders > 0)) return 0;
  const s = ctx.sheet.total;
  const moving = ctx.setting<string>('movement') === 'moving' ? (s.moveSpeed * (1 + s.moveSpeedPct / 100)) / UNITS_PER_STACK : 0;
  const charge = w.attacks * (PER_ATTACK + bonusStacks) + moving * w.duration;
  return Math.min(spenders, (w.fresh ? 1 : 0) + charge / MAX);
}
