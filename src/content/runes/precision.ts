/** Precision tree. Values from the wiki's Template:Rune_data_* pages. */
import { bonus, simState, type AnalyticWindow, type DamageInstance, type Modifier, type SimApi } from '../../engine/types';
import { stacksOf } from '../../engine/analytic';
import { energizedAttack, energizedProcs } from '../items/energized';
import { byLevel, byLevelGrowth } from '../util';
import { adaptiveOf, adaptiveType, notesOnly, rid, type RuneBehavior } from './shared';

const conquerorState = simState(() => ({ stacks: 0, until: -1, lastCast: {} as Record<number, number> }));
const ptaState = simState(() => ({ hits: 0, lastHit: -99, readyAt: 0, exposed: false }));
const lethalTempoState = simState((sim) => ({
  stacks: 0,
  last: -99,
  /** The bolt, reused for every attack (deal() copies what it keeps). */
  bolt: { source: 'Lethal Tempo', effectId: rid(8008), type: adaptiveType(sim), raw: 0, tags: LT_TAGS } as DamageInstance,
}));
const LT_TAGS: DamageInstance['tags'] = ['onHit', 'rune', 'proc'];

// Lethal Tempo: 6% (melee) / 4.8% (ranged) bonus attack speed per stack, max 6.
// One modifier list per stack count, built once, so refreshing the buff allocates nothing.
const LT_MAX = 6;
const LT_BUFF = 'rune:lethalTempo';
const ltMods = (perStack: number): Modifier[][] =>
  Array.from({ length: LT_MAX + 1 }, (_, n) => [{ stat: 'attackSpeed', op: 'add', value: perStack * n, kind: 'buff' }]);
const LT_MODS_MELEE = ltMods(6);
const LT_MODS_RANGED = ltMods(4.8);

export const precision: Record<number, RuneBehavior> = {
  // Conqueror: stacks (max 12) grant 1.8–4 adaptive (AP units) each.
  8010: {
    options: [{ id: 'startStacks', label: 'Stacks at fight start', type: 'number', default: 0, min: 0, max: 12, step: 1, affects: ['damage'] }],
    notes: ['Ability damage grants 2 stacks once per ability cast.'],
    analytic: {
      stats: (ctx, w) => {
        const n = conquerorStacks(ctx.isMelee, w, ctx.opt<number>('startStacks'));
        return n > 0 ? [{ stat: 'adaptiveForce', op: 'add', value: byLevel(1.8, 4, ctx.level) * n, kind: 'buff' }] : [];
      },
      late: true,
      // At 12 stacks, heals for 8% (melee) / 5% of damage dealt.
      restore: (ctx, w) => {
        const full = conquerorStacks(ctx.isMelee, w, ctx.opt<number>('startStacks')) / 12;
        const share = Math.max(0, (full - 0.75) / 0.25); // the part of the window spent at 12
        return [{ type: 'heal', power: true, amount: share * ctx.dealt * (ctx.isMelee ? 0.08 : 0.05) }];
      },
    },
    hooks: {
      init(sim) {
        const st = sim.state(conquerorState);
        st.stacks = sim.opt<number>(rid(8010), 'startStacks');
        if (st.stacks > 0) applyConqueror(sim, st);
      },
      onDamage(sim, d) {
        const st = sim.state(conquerorState);
        // Fully stacked: "heal for 8% (melee) / 5% (ranged) of the post-mitigation damage dealt".
        if (st.stacks >= 12 && sim.t <= st.until)
          sim.heal(d.final * (sim.isMelee ? 0.08 : 0.05), { source: 'Conqueror', effectId: rid(8010) });
        let gain = 0;
        if (d.tags.includes('basic')) gain = sim.isMelee ? 2 : 1;
        else if (d.tags.includes('ability')) {
          // "Up to once every 4 seconds per cast instance."
          const last = st.lastCast[d.castId] ?? -99;
          if (d.castId === 0 || sim.t - last >= 4) {
            gain = 2;
            st.lastCast[d.castId] = sim.t;
          }
        }
        if (!gain) return;
        if (sim.t > st.until) st.stacks = 0;
        st.stacks = Math.min(12, st.stacks + gain);
        applyConqueror(sim, st);
      },
    },
  },
  // Press the Attack: 3 attacks → 40–160 adaptive damage, then +8% damage. 6 s cooldown.
  8005: {
    analytic: {
      onHit: true,
      damage: (ctx, w) => ({ [adaptiveOf(ctx.sheet)]: ptaProcs(w) * byLevel(40, 160, ctx.level) }),
      // Exposed (+8%) from the first proc on.
      amp: (_ctx, w) => {
        if (!w.fresh) return { all: 0.08 };
        if (w.attacks < 3) return {};
        return { all: 0.08 * Math.max(0, 1 - 3 / w.attacks) };
      },
    },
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
  // Lethal Tempo: "Basic attacks on-attack against enemy champions grant a stack for 6 seconds,
  // refreshing on subsequent attacks and stacking up to 6 times. Gain 6% (melee) / 4.8% (ranged)
  // bonus attack speed for each stack. At maximum stacks, basic attacks fire a bolt that deals
  // 9–30 (melee) / 6–21.66 (ranged) bonus adaptive damage, increased by 1% per 1% bonus attack speed.
  // When the duration ends, one stack expires immediately and the rest one by one every 0.3 s."
  8008: {
    options: [{
      id: 'startStacks',
      label: 'Stacks at fight start',
      type: 'number',
      default: 0,
      min: 0,
      max: 6,
      step: 1,
      affects: ['damage'],
      help: 'Stacks still up from attacking just before the combo.',
    }],
    notes: [
      'The attack that reaches 6 stacks already fires the bolt.',
      'After 6 s without attacking, the attack speed buff drops all at once (stacks still decay one per 0.3 s for the next attack).',
    ],
    analytic: {
      onHit: true,
      // Attacks at 6 stacks fire the bolt.
      damage: (ctx, w) => {
        const start = ctx.opt<number>('startStacks');
        const at6 = w.fresh ? Math.max(0, w.attacks - Math.max(0, LT_MAX - 1 - start)) : w.attacks;
        const base = byLevel(9, 30, ctx.level) * (ctx.isMelee ? 1 : 0.667);
        return { [adaptiveOf(ctx.sheet)]: at6 * base * (1 + ctx.sheet.total.attackSpeed / 100) };
      },
      stats: (ctx, w) => {
        const n = Math.min(LT_MAX, stacksOf(w.attacks, w, 6, LT_MAX, ctx.opt<number>('startStacks')) + (w.fresh && w.attacks > 0 ? 1 : 0));
        return n > 0 ? [{ stat: 'attackSpeed', op: 'add', value: (ctx.isMelee ? 6 : 4.8) * n, kind: 'buff' }] : [];
      },
    },
    hooks: {
      init(sim) {
        const n = sim.opt<number>(rid(8008), 'startStacks');
        if (n <= 0) return;
        const st = sim.state(lethalTempoState);
        st.stacks = n;
        st.last = sim.t;
        sim.setBuff(LT_BUFF, (sim.isMelee ? LT_MODS_MELEE : LT_MODS_RANGED)[n], 6);
      },
      onAttack(sim, hit) {
        const st = sim.state(lethalTempoState);
        const idle = sim.t - st.last - 6;
        if (idle > 0 && st.stacks > 0) st.stacks = Math.max(0, st.stacks - 1 - Math.floor(idle / 0.3));
        st.last = sim.t;
        if (st.stacks < LT_MAX) st.stacks++;
        sim.setBuff(LT_BUFF, (sim.isMelee ? LT_MODS_MELEE : LT_MODS_RANGED)[st.stacks], 6);
        if (st.stacks < LT_MAX) return;
        const base = byLevel(9, 30, sim.level) * (sim.isMelee ? 1 : 0.667);
        st.bolt.type = adaptiveType(sim);
        st.bolt.raw = base * (1 + sim.sheet.total.attackSpeed / 100);
        hit.addOnHit(st.bolt);
      },
    },
  },
  // Fleet Footwork: an Energized effect (heal + movement speed). Shares the Energized charge
  // pool with items, but adds no charge of its own.
  8021: {
    notes: ['The movement speed is not part of any metric. Shares the Energized charge with items.'],
    analytic: {
      restore: (ctx, w) => {
        const s = ctx.sheet;
        const melee = ctx.isMelee;
        const heal = byLevelGrowth(15, 160, ctx.level) * (melee ? 1 : 0.6) + (melee ? 0.1 : 0.06) * bonus(s, 'ad') + (melee ? 0.05 : 0.03) * s.total.ap;
        return [{ type: 'heal', amount: energizedProcs(ctx, w) * heal }];
      },
    },
    hooks: {
      onAttack(sim, hit) {
        if (!energizedAttack(sim, hit)) return;
        // "heal you for 15–160 (ranged: 60%) (+ 10% / 6% bonus AD) (+ 5% / 3% AP)" (level, growth curve).
        const s = sim.sheet;
        const melee = sim.isMelee;
        const heal = byLevelGrowth(15, 160, sim.level) * (melee ? 1 : 0.6) + (melee ? 0.1 : 0.06) * bonus(s, 'ad') + (melee ? 0.05 : 0.03) * s.total.ap;
        sim.heal(heal, { source: 'Fleet Footwork', effectId: rid(8021) });
      },
    },
  },
  9101: notesOnly('Heals on kills, which a single-target fight never has (DESIGN §8 #24).'),
  9111: notesOnly('Takedown heal and gold: not part of any metric (DESIGN §8 #24).'),
  8009: notesOnly('Mana and energy restoration: mana is not a constraint (DESIGN §8 #19).'),
  9104: {
    options: [{ id: 'stacks', label: 'Legend stacks', type: 'number', default: 10, min: 0, max: 10, step: 1, affects: ['damage'] }],
    modifiers: (ctx) => [{ stat: 'attackSpeed', op: 'add', value: 3 + 1.5 * ctx.opt<number>('stacks'), kind: 'rune' }],
  },
  9105: {
    options: [{ id: 'stacks', label: 'Legend stacks', type: 'number', default: 10, min: 0, max: 10, step: 1, affects: ['damage'] }],
    // "Gain 1.5 basic ability haste per Legend stack" — basic abilities only, not R.
    modifiers: (ctx) => [{ stat: 'basicAbilityHaste', op: 'add', value: 1.5 * ctx.opt<number>('stacks'), kind: 'rune' }],
  },
  // Legend: Bloodline: 0.45% life steal per Legend stack (max 15); 85 bonus health at max stacks.
  9103: {
    options: [{ id: 'stacks', label: 'Legend stacks', type: 'number', default: 15, min: 0, max: 15, step: 1, affects: ['damage', 'ehp'] }],
    modifiers: (ctx) => {
      const stacks = ctx.opt<number>('stacks');
      return [
        { stat: 'lifeSteal', op: 'add', value: 0.45 * stacks, kind: 'rune' },
        { stat: 'health', op: 'add', value: stacks >= 15 ? 85 : 0, kind: 'rune' },
      ];
    },
  },
  8014: {
    notes: ['Uses simulated target health (see Enemy → starting health).'],
    analytic: { amp: (ctx) => ({ all: 0.08 * ctx.targetBelow(0.4) }) },
    hooks: { amp: (sim) => (sim.target.hp / sim.target.maxHp < 0.4 ? 0.08 : 0) },
  },
  8017: {
    notes: ['Uses simulated target health (see Enemy → starting health).'],
    analytic: { amp: (ctx) => ({ all: 0.08 * (1 - ctx.targetBelow(0.6)) }) },
    hooks: { amp: (sim) => (sim.target.hp / sim.target.maxHp > 0.6 ? 0.08 : 0) },
  },
  // Last Stand: 5% below 60% health, scaling to 11% below 30%.
  8299: {
    assumptions: ['selfHealthPct'],
    analytic: {
      amp: (ctx) => {
        const hp = ctx.setting<number>('selfHealthPct') / 100;
        return { all: hp >= 0.6 ? 0 : 0.05 + 0.06 * Math.min(1, (0.6 - hp) / 0.3) };
      },
    },
    hooks: {
      amp(sim) {
        const hp = sim.setting<number>('selfHealthPct') / 100;
        if (hp >= 0.6) return 0;
        return 0.05 + 0.06 * Math.min(1, (0.6 - hp) / 0.3);
      },
    },
  },
};

/** Conqueror's average stacks: 2 per melee attack (1 ranged) and per ability cast, 5 s, up to 12. */
function conquerorStacks(melee: boolean, w: AnalyticWindow, start: number) {
  const perAttack = melee ? 2 : 1;
  const gain = w.attacks * perAttack + w.casts * 2;
  const events = w.attacks + w.casts;
  if (w.fresh) return stacksOf(gain, w, 5, 12, start);
  const g = events > 0 ? gain / events : 1;
  return g * stacksOf(events, w, 5, 12 / g);
}

/** Press the Attack procs: every 3rd attack; attacks during its 6 s cooldown don't count. */
function ptaProcs(w: AnalyticWindow) {
  if (!(w.attacks > 0)) return 0;
  const perCycle = 3 + 6 * (w.attacks / w.duration);
  return w.fresh ? (w.attacks >= 3 ? 1 + Math.floor((w.attacks - 3) / perCycle) : 0) : w.attacks / perCycle;
}

function applyConqueror(sim: SimApi, st: { stacks: number; until: number }) {
  st.until = sim.t + 5;
  const per = byLevel(1.8, 4, sim.level);
  sim.setBuff('conqueror', [{ stat: 'adaptiveForce', op: 'add', value: per * st.stacks, kind: 'buff' }], 5);
}
