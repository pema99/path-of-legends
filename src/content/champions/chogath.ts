/**
 * Cho'Gath — numbers from CommunityDragon game data (reference/kits/Chogath.json, 16.24),
 * mechanics from the League Wiki.
 */
import { simState, type ChampionKit, type Effect, type EffectContext, type StatSheet, bonus, attacksPerSecond, type AnalyticContext } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Chogath';

const Q_BASE = [80, 135, 190, 245, 300];
const Q_AP = 1;
const Q_CD = 6;
const Q_CAST = 0.5;
const Q_DELAY = 0.627; // after the cast time (wiki)
const Q_KNOCKUP = 1;

// Game data has no per-rank W damage values (effect2); numbers from the wiki.
const W_BASE = [80, 130, 180, 230, 280];
const W_AP = 0.7;
const W_CD = [11, 10.5, 10, 9.5, 9];
const W_CAST = 0.5;
const W_SILENCE = [1.6, 1.7, 1.8, 1.9, 2];

const E_BASE = [30, 50, 70, 90, 110];
const E_AP = 0.3;
const E_PCT = [0.025, 0.0285, 0.032, 0.0355, 0.039];
const E_PCT_PER_STACK = 0.005;
const E_CD = [8, 7, 6, 5, 4];
const E_ATTACKS = 3;
const E_WINDOW = 6;

const R_BASE = [300, 475, 650];
const R_AP = 0.5;
const R_BONUS_HP = 0.1;
const R_CD = [80, 70, 60];
const R_CAST = 0.25;
const R_HP_PER_STACK = [80, 120, 160];

const stacksOf = (n: number) => Math.max(0, Math.floor(n));

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * s.total.ap;
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + W_AP * s.total.ap;
const eFlat = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_AP * s.total.ap;
const ePct = (rank: number, stacks: number) => rankValue(E_PCT, rank) + E_PCT_PER_STACK * stacks;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_AP * s.total.ap + R_BONUS_HP * bonus(s, 'health');

/** Vorpal Spikes empowerments left from the latest cast (identified by cast id). */
const eState = simState(() => ({ id: 0, left: 0, until: -1 }));

const spike = (rank: number, ctx: AnalyticContext) =>
  eFlat(rank, ctx.sheet) + ePct(rank, stacksOf(ctx.opt<number>('feastStacks'))) * ctx.target.maxHealth;

const effect: Effect = {
  id: ID,
  name: "Cho'Gath",
  kind: 'kit',
  analytic: {},
  options: [
    {
      id: 'feastStacks',
      label: 'Feast stacks',
      type: 'number',
      default: 6,
      min: 0,
      max: 40,
      step: 1,
      affects: ['damage', 'ehp'],
      help: 'Up to 6 from minions and monsters, unlimited from champions. Each gives 80/120/160 health (by R rank) and +0.5% max-health damage on Vorpal Spikes.',
    },
  ],
  notes: [
    'Feast health per stack uses the current R rank for every stack.',
    'Vorpal Spikes empowerments not used by attacks are still counted when they expire (with damage-over-time tail on).',
  ],
  modifiers(ctx: EffectContext) {
    const rank = ctx.rank('R');
    const n = stacksOf(ctx.opt<number>('feastStacks'));
    if (rank <= 0 || n <= 0) return [];
    return [{ stat: 'health', op: 'add', value: n * rankValue(R_HP_PER_STACK, rank), kind: 'kit', source: 'Feast' }];
  },
  hooks: {
    onAttack(sim, h) {
      const st = sim.state(eState);
      if (!h.basic || st.left <= 0 || sim.t > st.until) return;
      st.left--;
      if (st.left === 0) sim.restartCooldown('E');
      const rank = sim.rank('E');
      const raw = eFlat(rank, sim.sheet) + ePct(rank, stacksOf(sim.opt<number>(ID, 'feastStacks'))) * sim.target.maxHp;
      // The spikes are a separate area spell launched on attack (not on-hit).
      sim.deal(hit(ID, 'E', 'E · Vorpal Spikes', 'magic', raw, ['ability', 'aoe']));
      sim.applyCC('slow', 1.5);
    },
  },
};

export const chogath: ChampionKit = {
  key: 'Chogath',
  effect,
  passive: {
    name: 'Carnivore',
    icon: kitIcon('Chogath', 'P'),
    describe() {
      return ['Restores health and mana on kills.'];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['Q', 'W', 'E', 'AA', 'AA', 'AA', 'R'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Ruptures the ground after a 0.627 s delay, dealing 80–300 (+100% AP) magic damage,
    // knocking up for 1 s and slowing by 60% for 1.5 s."
    Q: {
      slot: 'Q',
      name: 'Rupture',
      icon: kitIcon('Chogath', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), aoe: true, cc: 2, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_DELAY, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Rupture', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('knockup', Q_KNOCKUP);
          sim.applyCC('slow', 1.5);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}; 1 s knock-up after 0.627 s`];
      },
    },
    // "Deals 80–280 (+70% AP) magic damage in a cone and silences for 1.6–2 s."
    W: {
      slot: 'W',
      name: 'Feral Scream',
      icon: kitIcon('Chogath', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.schedule(W_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Feral Scream', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('silence', rankValue(W_SILENCE, rank));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}; ${fmt(rankValue(W_SILENCE, rank), 1)} s silence`];
      },
    },
    // "The next 3 basic attacks within 6 s launch spikes dealing 30–110 (+30% AP) (+2.5–3.9%
    // (+0.5% per Feast stack) of the target's max health) magic damage. Resets the attack timer."
    E: {
      slot: 'E',
      name: 'Vorpal Spikes',
      icon: kitIcon('Chogath', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        // Three empowered attacks; the cooldown starts after the third.
        damage: (rank, ctx) => ({ magic: E_ATTACKS * spike(rank, ctx) }),
        hits: E_ATTACKS,
        aoe: true,
        cc: E_ATTACKS,
        resets: 1,
        cycleExtra: (_rank, ctx) => (E_ATTACKS - 1) / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        const st = sim.state(eState);
        const id = ++st.id;
        st.left = E_ATTACKS;
        st.until = sim.t + E_WINDOW;
        sim.resetAttack();
        // Cooldown starts post-effect (wiki): after the last spike or when the window ends.
        sim.setCooldownRemaining('E', E_WINDOW);
        // Empowerments no attack used are counted when the buff expires (unless recast), so the
        // ability deals its damage in combos without autos and in the analytical model.
        sim.schedule(
          E_WINDOW,
          () => {
            if (st.id !== id || st.left <= 0) return;
            sim.restartCooldown('E');
            if (!sim.target.targetable) return;
            const pct = ePct(rank, stacksOf(sim.opt<number>(ID, 'feastStacks')));
            const raw = st.left * (eFlat(rank, sim.sheet) + pct * sim.target.maxHp);
            st.left = 0;
            sim.deal(hit(ID, 'E', 'E · Vorpal Spikes', 'magic', raw, ['ability', 'aoe']));
          },
          'dot',
        );
      },
      describe(rank, sheet, target) {
        const flat = eFlat(rank, sheet);
        const pct = rankValue(E_PCT, rank);
        return [
          `Per attack (×3): ${fmt(flat)} + ${fmt(pct * 100, 2)}% max health (+0.5% per Feast stack) magic`,
          `= ${fmt(flat + pct * target.maxHealth)} against this target, before Feast stacks`,
        ];
      },
    },
    // "Deals 300/475/650 (+50% AP) (+10% bonus health) true damage to a champion. Each stack
    // grants 80/120/160 bonus health."
    R: {
      slot: 'R',
      name: 'Feast',
      icon: kitIcon('Chogath', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ true: rDamage(rank, ctx.sheet) }) },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (sim.target.targetable) sim.deal(hit(ID, 'R', 'R · Feast', 'true', rDamage(rank, sim.sheet)));
        });
      },
      describe(rank, sheet) {
        return [
          `True damage: ${fmt(rDamage(rank, sheet))}`,
          `+${fmt(rankValue(R_HP_PER_STACK, rank))} health per Feast stack`,
        ];
      },
    },
  },
};
