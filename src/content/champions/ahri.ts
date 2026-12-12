/**
 * Ahri — numbers from CommunityDragon game data (reference/kits/Ahri.json, 16.24), mechanics
 * from the League Wiki (Ahri page, Template:Data_Ahri/*).
 */
import { simState, type AnalyticContext, type ChampionKit, type Effect, type SimApi, type StatSheet } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Ahri';

// Orb of Deception
const Q_BASE = [35, 60, 85, 110, 135];
const Q_AP = 0.5;
const Q_CD = 7;
const Q_CAST = 0.25;
const Q_OUT = 0.35; // outgoing pass reaches the target
const Q_BACK = 1.1; // returning pass reaches the target

// Fox-Fire
const W_BASE = [40, 60, 80, 100, 120];
const W_AP = 0.4;
const W_REPEAT = 0.4; // RepeatDamageMod: later flames on the same target
const W_CD = [9, 8, 7, 6, 5];
// Game data (AhriW castTime 0.25); the wiki lists no cast time.
const W_CAST = 0.25;
const W_FLAMES = [0.5, 0.6, 0.7]; // hit times after the cast

// Charm
const E_BASE = [80, 120, 160, 200, 240];
const E_AP = 0.85;
const E_CHARM = [1.2, 1.35, 1.5, 1.65, 1.8];
const E_CD = 12;
const E_CAST = 0.25;
const E_TRAVEL = 0.35;

// Spirit Rush
const R_BASE = [75, 125, 175];
const R_AP = 0.35;
const R_CD = [140, 120, 100]; // starts on the first cast
const R_WINDOW = 15;
const R_GAP = 1; // static cooldown between dashes
const R_DASH_DISTANCE = 500;
const R_BOLT = 0.15; // bolt travel after the dash

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + W_AP * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AP * sheet.total.ap;

/** Dash time: 500 units at 1200 + 100% move speed. */
const rDashTime = (sheet?: StatSheet) =>
  R_DASH_DISTANCE / (1200 + (sheet ? sheet.total.moveSpeed * (1 + sheet.total.moveSpeedPct / 100) : 330));

const st = simState(() => ({ rAt: -Infinity }));

/** One Spirit Rush dash: a bolt hits the target after the dash. */
function spiritRush(sim: SimApi, rank: number) {
  sim.dash();
  sim.schedule(rDashTime(sim.sheet) + R_BOLT, () => {
    if (!sim.target.targetable) return;
    sim.deal(hit(ID, 'R', 'R · Spirit Rush', 'magic', rDamage(rank, sim.sheet)));
  });
}

const rDashes = (ctx: AnalyticContext) => Math.min(3, Math.max(1, Math.round(ctx.opt<number>('rDashes'))));

const rGapLeft = (sim: SimApi) => Math.max(0, sim.state(st).rAt + R_GAP - sim.t);

const effect: Effect = {
  id: ID,
  name: 'Ahri',
  kind: 'kit',
  options: [
    {
      id: 'qReturn',
      label: 'Orb of Deception hits on the way back (true damage)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'wFlames',
      label: 'Fox-Fire flames hitting the target',
      type: 'number',
      default: 3,
      min: 1,
      max: 3,
      step: 1,
      affects: ['damage'],
      help: 'Flames after the first on the same target deal 40%.',
    },
    {
      id: 'rDashes',
      label: 'Spirit Rush dashes used',
      type: 'number',
      default: 3,
      min: 1,
      max: 3,
      step: 1,
      affects: ['damage'],
    },
  ],
  notes: [
    'The second R press dashes twice (1 s apart); the third dash does not count as an ability cast.',
  ],
};

export const ahri: ChampionKit = {
  key: 'Ahri',
  effect,
  passive: {
    name: 'Essence Theft',
    icon: kitIcon('Ahri', 'P'),
    describe(sheet, level) {
      return [
        `Heals ${fmt(byLevel(75, 165, level) + 0.3 * sheet.total.ap)} on champion takedowns.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['E', 'Q', 'W', 'R', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'W', 'AA'],
  abilities: {
    /**
     * "Ahri throws her orb, dealing 35–135 (+50% AP) magic damage on the way out and the same
     * amount as true damage on the way back." Each pass hits an enemy once.
     */
    Q: {
      slot: 'Q',
      name: 'Orb of Deception',
      icon: kitIcon('Ahri', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet), true: ctx.opt<boolean>('qReturn') ? qDamage(rank, ctx.sheet) : 0 }),
        hits: 2,
        aoe: true,
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_OUT, () => {
          if (sim.target.targetable) sim.deal(hit(ID, 'Q', 'Q · Orb of Deception', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
        if (!sim.opt<boolean>(ID, 'qReturn')) return;
        sim.schedule(Q_CAST + Q_BACK, () => {
          if (sim.target.targetable) sim.deal(hit(ID, 'Q', 'Q · Orb of Deception (return)', 'true', qDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet);
        return [`${fmt(d)} magic out + ${fmt(d)} true back`];
      },
    },
    /**
     * "Ahri releases three fox-fires that lock onto nearby enemies, dealing 40–120 (+40% AP)
     * magic damage; additional flames on the same target deal 40% damage."
     */
    W: {
      slot: 'W',
      name: 'Fox-Fire',
      icon: kitIcon('Ahri', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => {
          const flames = Math.min(3, Math.max(1, Math.round(ctx.opt<number>('wFlames'))));
          return { magic: wDamage(rank, ctx.sheet) * (1 + W_REPEAT * (flames - 1)) };
        },
        hits: 3,
      },
      cast(sim, rank) {
        const flames = Math.min(3, Math.max(1, Math.round(sim.opt<number>(ID, 'wFlames'))));
        for (let i = 0; i < flames; i++)
          sim.schedule(W_FLAMES[i], () => {
            if (!sim.target.targetable) return;
            const raw = wDamage(rank, sim.sheet) * (i === 0 ? 1 : W_REPEAT);
            sim.deal(hit(ID, 'W', 'W · Fox-Fire', 'magic', raw));
          });
      },
      describe(rank, sheet) {
        const d = wDamage(rank, sheet);
        return [`Magic damage: ${fmt(d)} first flame, ${fmt(d * W_REPEAT)} each after (${fmt(d * (1 + 2 * W_REPEAT))} with 3)`];
      },
    },
    /** "Ahri blows a kiss that deals 80–240 (+85% AP) magic damage and charms the first enemy hit for 1.2–1.8 s." */
    E: {
      slot: 'E',
      name: 'Charm',
      icon: kitIcon('Ahri', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST + E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Charm', 'magic', eDamage(rank, sim.sheet)));
          sim.applyCC('charm', rankValue(E_CHARM, rank));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}; charm ${fmt(rankValue(E_CHARM, rank), 2)} s`];
      },
    },
    /**
     * "Ahri dashes and fires essence bolts at up to 3 nearby enemies, each dealing 75–175
     * (+35% AP) magic damage. Can be recast twice more within 15 s (1 s static cooldown)."
     * Cooldown starts on the first cast.
     */
    R: {
      slot: 'R',
      name: 'Spirit Rush',
      icon: kitIcon('Ahri', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: (_rank, sheet) => rDashTime(sheet),
      analytic: {
        // Every dash fires a bolt; the 2nd press dashes twice, 1 s apart.
        damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) * rDashes(ctx) }),
        hits: 3,
        dash: 3,
        lockout: (_rank, ctx) => rDashTime(ctx.sheet) * Math.min(2, rDashes(ctx)) + (rDashes(ctx) > 1 ? Math.max(0, R_GAP - rDashTime(ctx.sheet)) : 0),
      },
      cast(sim, rank) {
        sim.state(st).rAt = sim.t;
        spiritRush(sim, rank);
      },
      // ENGINE-GAP: one recast per ability; the second press dashes and schedules the third
      // dash 1 s later.
      recast: {
        window: R_WINDOW,
        canRecast: (sim) => sim.opt<number>(ID, 'rDashes') >= 2,
        lockout: (_rank, sheet, sim) => (sim ? rGapLeft(sim) : 0) + rDashTime(sheet),
        cast(sim, rank) {
          const wait = rGapLeft(sim);
          sim.schedule(wait, () => spiritRush(sim, rank));
          if (sim.opt<number>(ID, 'rDashes') >= 3) sim.schedule(wait + R_GAP, () => spiritRush(sim, rank));
        },
      },
      describe(rank, sheet) {
        const d = rDamage(rank, sheet);
        return [`Magic damage per dash: ${fmt(d)} (${fmt(3 * d)} over 3 dashes)`];
      },
    },
  },
};
