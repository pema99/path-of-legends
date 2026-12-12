/**
 * Neeko — numbers from CommunityDragon game data (reference/kits/Neeko.json, 16.24),
 * mechanics from the League Wiki.
 */
import { bonus, simState, type ChampionKit, type Effect, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Neeko';

const Q_ZONE = [60, 110, 160, 210, 260];
const Q_ZONE_AP = 0.6;
const Q_BLOOM = [35, 60, 85, 110, 135];
const Q_BLOOM_AP = 0.25;
const Q_CD = [9, 8.5, 8, 7.5, 7];
const Q_CAST = 0.25;
const Q_TRAVEL = 0.3; // ~600 units at 2000 speed
const Q_REPEAT = 0.75;

// Shapesplitter passive (V26.24): every third attack deals bonus magic damage.
const W_BASE = [30, 65, 100, 135, 170];
const W_AP = 0.6;
const W_BONUS_AD = 0.3;
const W_STACKS = 2;
const W_CD = [16, 15, 14, 13, 12];

const E_BASE = [80, 115, 150, 185, 220];
const E_AP = 0.65;
const E_CD = [12, 11.5, 11, 10.5, 10];
const E_ROOT = [0.9, 1.1, 1.3, 1.5, 1.7];
const E_CAST = 0.25;
const E_TRAVEL = 0.45; // ~600 units at 1300 speed

const R_BASE = [150, 350, 550];
const R_AP = 1.2;
const R_CD = [120, 105, 90];
const R_WINDUP = 1.25;
const R_LEAP = 0.6;
const R_SHIELD = [75, 100, 125];
const R_SHIELD_AP = 0.75;
const R_SHIELD_CHAMP = [40, 60, 80];
const R_SHIELD_CHAMP_AP = 0.4;

const qZone = (rank: number, ap: number) => rankValue(Q_ZONE, rank) + Q_ZONE_AP * ap;
const qBloom = (rank: number, ap: number) => rankValue(Q_BLOOM, rank) + Q_BLOOM_AP * ap;
export const shapesplitter = (rank: number, sheet: StatSheet) =>
  rankValue(W_BASE, rank) + W_AP * sheet.total.ap + W_BONUS_AD * bonus(sheet, 'ad');
const eDamage = (rank: number, ap: number) => rankValue(E_BASE, rank) + E_AP * ap;
const rDamage = (rank: number, ap: number) => rankValue(R_BASE, rank) + R_AP * ap;
const rShield = (rank: number, ap: number) =>
  rankValue(R_SHIELD, rank) + R_SHIELD_AP * ap + rankValue(R_SHIELD_CHAMP, rank) + R_SHIELD_CHAMP_AP * ap;

/** Shapesplitter passive stacks (attacks since the last empowered one). */
const wState = simState(() => ({ stacks: 0 }));

const bloomsOf = (ctx: AnalyticContext) => Math.max(1, Math.min(3, Math.round(ctx.opt<number>('qBlooms'))));
/** Shapesplitter: every 3rd attack. */
const splits = (w: AnalyticWindow) => (w.fresh ? Math.floor(w.autos / (W_STACKS + 1)) : w.autos / (W_STACKS + 1));

const effect: Effect = {
  id: ID,
  name: 'Neeko',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => (ctx.rank('W') > 0 ? [{ source: 'W · Shapesplitter', magic: splits(w) * shapesplitter(ctx.rank('W'), ctx.sheet), onHit: true }] : {}),
  },
  options: [
    {
      id: 'qBlooms',
      label: 'Blooming Burst blooms hitting the target',
      type: 'number',
      default: 2,
      min: 1,
      max: 3,
      step: 1,
      affects: ['damage'],
      help: 'Each bloom that hits a champion blooms again 0.75 s later (up to 3). A rooted target takes all three.',
    },
    {
      id: 'rShield',
      label: 'Pop Blossom shield in eHP (one champion hit)',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: ['Neeko can cast but not attack during Pop Blossom’s wind-up and leap.'],
  hooks: {
    onAttack(sim, h) {
      const rank = sim.rank('W');
      if (!h.basic || rank <= 0) return;
      const st = sim.state(wState);
      if (st.stacks < W_STACKS) {
        st.stacks++;
        return;
      }
      st.stacks = 0;
      h.addOnHit(hit(ID, 'W', 'W · Shapesplitter', 'magic', shapesplitter(rank, sim.sheet), ['onHit']));
    },
  },
  defense(ctx) {
    const rank = ctx.rank('R');
    if (rank <= 0 || !ctx.opt<boolean>('rShield')) return undefined;
    const shield = rShield(rank, ctx.sheet.total.ap);
    return { shield, describe: () => [`Pop Blossom: ${fmt(shield)} shield`] };
  },
};

export const neeko: ChampionKit = {
  key: 'Neeko',
  effect,
  passive: {
    name: 'Inherent Glamour',
    icon: kitIcon('Neeko', 'P'),
    describe() {
      return ['Neeko can disguise herself as an allied champion or other units (no damage).'];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'Q', 'AA', 'R', 'AA', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'AA'],
  abilities: {
    // "Neeko throws a seed dealing 60–260 (+60% AP) magic damage. If it hits a champion it blooms
    // again 0.75 s later for 35–135 (+25% AP), up to 2 times."
    Q: {
      slot: 'Q',
      name: 'Blooming Burst',
      icon: kitIcon('Neeko', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: qZone(rank, ctx.sheet.total.ap) + (bloomsOf(ctx) - 1) * qBloom(rank, ctx.sheet.total.ap) }),
        aoe: true,
        hits: (_rank, ctx) => bloomsOf(ctx),
      },
      cast(sim, rank) {
        const blooms = Math.max(1, Math.min(3, Math.round(sim.opt<number>(ID, 'qBlooms'))));
        for (let i = 0; i < blooms; i++)
          sim.schedule(Q_CAST + Q_TRAVEL + i * Q_REPEAT, () => {
            if (!sim.target.targetable) return;
            const ap = sim.sheet.total.ap;
            sim.deal(hit(ID, 'Q', 'Q · Blooming Burst', 'magic', i === 0 ? qZone(rank, ap) : qBloom(rank, ap), ['ability', 'aoe']));
          });
      },
      describe(rank, sheet) {
        const ap = sheet.total.ap;
        return [`Magic damage: ${fmt(qZone(rank, ap))}, then ${fmt(qBloom(rank, ap))} per extra bloom (${fmt(qZone(rank, ap) + 2 * qBloom(rank, ap))} max)`];
      },
    },
    // "Passive: every third attack deals 30–170 (+60% AP) (+30% bonus AD) bonus magic damage.
    // Active: sends a clone (no damage)." The cooldown starts after the clone expires.
    W: {
      slot: 'W',
      name: 'Shapesplitter',
      icon: kitIcon('Neeko', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank, sheet) {
        return [`Every third attack: +${fmt(shapesplitter(rank, sheet))} magic`];
      },
    },
    // "Neeko slings a tangle dealing 80–220 (+65% AP) magic damage and rooting for 0.9–1.7 s
    // (2–3 s once it has passed through an enemy)."
    E: {
      slot: 'E',
      name: 'Tangle-Barbs',
      icon: kitIcon('Neeko', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet.total.ap) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST + E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Tangle-Barbs', 'magic', eDamage(rank, sim.sheet.total.ap), ['ability', 'aoe']));
          sim.applyCC('root', rankValue(E_ROOT, rank));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet.total.ap))}; ${fmt(rankValue(E_ROOT, rank), 1)} s root`];
      },
    },
    // "After 1.25 s Neeko leaps, knocking up nearby enemies; on landing (0.6 s) she deals
    // 150/350/550 (+120% AP) magic damage and stuns for 0.75 s. Shield: 75–125 (+75% AP) plus
    // 40–80 (+40% AP) per champion hit."
    R: {
      slot: 'R',
      name: 'Pop Blossom',
      icon: kitIcon('Neeko', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet.total.ap) }),
        aoe: true,
        cc: 2,
        immobilize: 2,
        lockout: () => R_WINDUP + R_LEAP,
        restore: (rank, ctx) => [{ type: 'shield', amount: rShield(rank, ctx.sheet.total.ap), inEhp: ctx.opt<boolean>('rShield') }],
      },
      cast(sim, rank) {
        sim.blockAttacks(R_WINDUP + R_LEAP);
        sim.schedule(R_WINDUP, () => {
          if (!sim.target.targetable) return;
          sim.applyCC('knockup', R_LEAP);
          shield(sim, 'Neeko', 'R', 'R · Pop Blossom', rShield(rank, sim.sheet.total.ap), { inEhp: sim.opt<boolean>(ID, 'rShield') });
        });
        sim.schedule(R_WINDUP + R_LEAP, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Pop Blossom', 'magic', rDamage(rank, sim.sheet.total.ap), ['ability', 'aoe']));
          sim.applyCC('stun', 0.75);
        });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(rDamage(rank, sheet.total.ap))} after 1.85 s; 0.75 s stun`,
          `Shield (one champion hit): ${fmt(rShield(rank, sheet.total.ap))}`,
        ];
      },
    },
  },
};
