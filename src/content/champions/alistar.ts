/**
 * Alistar — numbers from CommunityDragon game data (reference/kits/Alistar.json, 16.24),
 * mechanics from the League Wiki.
 */
import { attacksPerSecond, simState, type ChampionKit, type Effect, type SimApi, type AnalyticContext } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Alistar';

const Q_BASE = [60, 100, 140, 180, 220];
const Q_AP = 0.8;
const Q_CD = [14, 13, 12, 11, 10];
const Q_CAST = 0.25;

const W_BASE = [55, 110, 165, 220, 275];
const W_AP = 1;
const W_CD = [14, 13, 12, 11, 10];
const W_DASH = 0.3; // dash time to a target ~400 units away (1200–1544 speed)

const E_TOTAL = [80, 110, 140, 170, 200];
const E_AP = 0.7;
const E_CD = [12, 11.5, 11, 10.5, 10];
const E_TICKS = 10; // 5 s, every 0.5 s
const E_INTERVAL = 0.5;
const E_MAX_STACKS = 5;
const E_CHARGED = 5; // game data FullChargeDuration 5 (wiki: 6 s)
const E_STUN = 1;

const R_DR = [0.55, 0.65, 0.75];
const R_CD = [120, 100, 80];

/** Trample's empowered attack: 20 + 15 per level (game data levelBreakpoints L1 20, +15/lvl). */
export const trampleProc = (level: number) => 20 + 15 * (Math.min(18, level) - 1);
const eTick = (rank: number, ap: number) => (rankValue(E_TOTAL, rank) + E_AP * ap) / E_TICKS;

/** Trample stacks this cast; empowered attack pending (identified by its charge time). */
const eState = simState(() => ({ cast: 0, stacks: 0, chargedAt: -1, pending: false }));

function consumeProc(sim: SimApi, tags: ('onHit' | 'basic')[]) {
  const st = sim.state(eState);
  st.pending = false;
  sim.applyCC('stun', E_STUN);
  return hit(ID, 'E', 'E · Trample (empowered attack)', 'magic', trampleProc(sim.level), tags);
}

/**
 * Triumphant Roar: a stack per enemy champion stunned or displaced by his abilities; at 7 stacks he
 * heals himself for 5% and nearby allies for 7% of his maximum health (3 s cooldown). Stacks
 * from nearby deaths aren't simulated (single-target fight).
 */
const roarState = simState(() => ({ stacks: 0, readyAt: 0 }));
const ROAR_STACKS = 7;
const ROAR_SELF = 0.05;
const ROAR_ALLY = 0.07;

const eHits = (ctx: AnalyticContext) => Math.max(0, Math.min(E_TICKS, Math.round(ctx.opt<number>('eTicks'))));

const effect: Effect = {
  id: ID,
  name: 'Alistar',
  kind: 'kit',
  analytic: {
    // Triumphant Roar: every 7 stuns or knock-ups.
    restore: (ctx, w) => {
      const n = w.fresh ? Math.floor(w.immobilizes / ROAR_STACKS) : w.immobilizes / ROAR_STACKS;
      const hp = ctx.sheet.total.health;
      return [
        { type: 'heal', source: 'P · Triumphant Roar', amount: n * ROAR_SELF * hp },
        { type: 'heal', source: 'P · Triumphant Roar', amount: n * ROAR_ALLY * hp, ally: true },
      ];
    },
  },
  options: [
    {
      id: 'eTicks',
      label: 'Trample ticks that hit the target (of 10)',
      type: 'number',
      default: E_TICKS,
      min: 0,
      max: E_TICKS,
      step: 1,
      affects: ['damage'],
      help: '5 hits charge the empowered attack (bonus damage and stun).',
    },
    {
      id: 'rActive',
      label: 'Unbreakable Will (R) active in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Trample hits the first ticks of its duration; the empowered attack counts even if no attack follows.',
    'Pulverize after Headbutt uses the normal 0.25 s cast time (in game 0.15 s when buffered).',
  ],
  hooks: {
    onCC(sim, kind) {
      if (kind !== 'stun' && kind !== 'knockup') return;
      const r = sim.state(roarState);
      r.stacks = Math.min(ROAR_STACKS, r.stacks + 1);
      if (r.stacks < ROAR_STACKS || sim.t < r.readyAt) return;
      r.stacks = 0;
      r.readyAt = sim.t + 3;
      const hp = sim.sheet.total.health;
      heal(sim, 'Alistar', 'P', 'P · Triumphant Roar', ROAR_SELF * hp);
      heal(sim, 'Alistar', 'P', 'P · Triumphant Roar', ROAR_ALLY * hp, { ally: true });
    },
    onAttack(sim, h) {
      const st = sim.state(eState);
      if (!st.pending || sim.t > st.chargedAt + E_CHARGED) return;
      h.addOnHit(consumeProc(sim, ['onHit']));
    },
  },
  defense(ctx) {
    const rank = ctx.rank('R');
    if (!ctx.opt<boolean>('rActive') || rank <= 0) return undefined;
    const dr = rankValue(R_DR, rank);
    return {
      reduction: { physical: dr, magic: dr },
      describe: () => [`Unbreakable Will: ${fmt(dr * 100)}% less physical and magic damage for 7 s`],
    };
  },
};

export const alistar: ChampionKit = {
  key: 'Alistar',
  effect,
  passive: {
    name: 'Triumphant Roar',
    icon: kitIcon('Alistar', 'P'),
    describe() {
      return ['Heals Alistar for 5% and allies for 7% of his maximum health after 7 stacks from crowd control and nearby deaths.'];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['W', 'Q', 'E', 'AA', 'AA', 'AA'],
  defaultPriority: ['W', 'Q', 'E', 'AA'],
  abilities: {
    // "Alistar smashes the ground, dealing 60–220 (+80% AP) magic damage and knocking up and
    // stunning nearby enemies for 1 s." Cast time 0.25 s.
    Q: {
      slot: 'Q',
      name: 'Pulverize',
      icon: kitIcon('Alistar', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: rankValue(Q_BASE, rank) + Q_AP * ctx.sheet.total.ap }),
        aoe: true,
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Pulverize', 'magic', rankValue(Q_BASE, rank) + Q_AP * sim.sheet.total.ap, ['ability', 'aoe']));
          sim.applyCC('knockup', 1);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap)}, 1 s knockup`];
      },
    },
    // "Alistar dashes to the target, dealing 55–275 (+100% AP) magic damage, knocking it back
    // and stunning it for 0.75 s."
    W: {
      slot: 'W',
      name: 'Headbutt',
      icon: kitIcon('Alistar', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_DASH,
      analytic: {
        damage: (rank, ctx) => ({ magic: rankValue(W_BASE, rank) + W_AP * ctx.sheet.total.ap }),
        cc: 1,
        immobilize: 1,
        dash: 1,
      },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(W_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Headbutt', 'magic', rankValue(W_BASE, rank) + W_AP * sim.sheet.total.ap));
          sim.applyCC('stun', 0.75);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rankValue(W_BASE, rank) + W_AP * sheet.total.ap)}, knockback and 0.75 s stun`];
      },
    },
    // "For 5 s, Alistar tramples every 0.5 s, dealing 80–200 (+70% AP) magic damage in total.
    // Each tick hitting a champion grants a stack (max 5). At 5 stacks his next attack against a
    // champion deals 20–275 (based on level) bonus magic damage and stuns for 1 s."
    E: {
      slot: 'E',
      name: 'Trample',
      icon: kitIcon('Alistar', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        // Ticks, then (5 hits) the empowered attack's damage and stun.
        damage: (rank, ctx) => [
          { source: 'E · Trample', magic: eHits(ctx) * eTick(rank, ctx.sheet.total.ap), aoe: true },
          { source: 'E · Trample (empowered attack)', magic: eHits(ctx) >= E_MAX_STACKS ? trampleProc(ctx.level) : 0 },
        ],
        hits: (_rank, ctx) => eHits(ctx),
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        const st = sim.state(eState);
        const cast = ++st.cast;
        st.stacks = 0;
        const hits = Math.max(0, Math.min(E_TICKS, Math.round(sim.opt<number>(ID, 'eTicks'))));
        for (let i = 1; i <= hits; i++)
          sim.schedule(i * E_INTERVAL, () => {
            if (st.cast !== cast || !sim.target.targetable) return;
            sim.deal(hit(ID, 'E', 'E · Trample', 'magic', eTick(rank, sim.sheet.total.ap), ['ability', 'aoe']));
            if (++st.stacks !== E_MAX_STACKS) return;
            const chargedAt = sim.t;
            st.pending = true;
            st.chargedAt = chargedAt;
            // No attack within one attack period (no AA in the combo, or analytical mode):
            // count the empowered attack's bonus anyway, as Garen's Decisive Strike does.
            sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
              if (!st.pending || st.chargedAt !== chargedAt || !sim.target.targetable) return;
              sim.deal(consumeProc(sim, ['basic']));
            });
          });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(rankValue(E_TOTAL, rank) + E_AP * sheet.total.ap)} over 5 s (10 ticks)`,
          `After 5 champion hits, next attack: +${fmt(trampleProc(sheet.level))} magic and 1 s stun`,
        ];
      },
    },
    // "Alistar removes all crowd control from himself and takes 55/65/75% reduced physical and
    // magic damage for 7 s."
    R: {
      slot: 'R',
      name: 'Unbreakable Will',
      icon: kitIcon('Alistar', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank) {
        return [`Damage reduction: ${fmt(rankValue(R_DR, rank) * 100)}% (physical and magic) for 7 s`];
      },
    },
  },
};
