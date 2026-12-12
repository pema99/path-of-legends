/**
 * Ornn — numbers from CommunityDragon game data (reference/kits/Ornn.json, 16.24),
 * mechanics from the League Wiki.
 */
import { bonus, isImmobilize, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Ornn';
const BRITTLE = 'ornn.brittle';
const BRITTLE_DURATION = 3;
const BRITTLE_CC_MULT = 1.3;

const P_STAT_AMP = 0.1;
const P_MASTERWORK_AMP = 0.04;
const P_MASTERWORK_LEVEL = 13;

const Q_BASE = [20, 45, 70, 95, 120];
const Q_AD = 1.1;
const Q_CD = [9, 8.5, 8, 7.5, 7];
const Q_CAST = 0.3; // game data (wiki: 0.25)

const W_PCT_TICK = [0.024, 0.026, 0.028, 0.03, 0.032];
const W_MIN_TICK = [16, 26, 36, 46, 56];
const W_TICKS = 5;
const W_DURATION = 0.75;
const W_CD = [12, 11.5, 11, 10.5, 10];

const E_BASE = [80, 125, 170, 215, 260];
const E_RESIST_RATIO = 0.4;
const E_CD = [14, 13.5, 13, 12.5, 12];
const E_CAST = 0.35;
const E_HIT = 0.55; // cast + ~0.2 s of the 1600-speed dash
const E_IMPACT = 0.75; // terrain collision at the end of the dash
const E_LOCKOUT = 1.25; // cast + dash + 0.5 s lockout after the dash (wiki)
const E_KNOCKUP = 1.25;

const R_BASE = [125, 175, 225];
const R_AP = 0.2;
const R_CD = [140, 120, 100];
const R_CAST = 0.5;
const R_HIT = 1.0; // the elemental reaches the target ~0.5 s after the cast
const R_RECAST_AFTER = 1.25;
const R_WINDOW = 3.5; // until the elemental reaches Ornn
const R_DASH = 0.75; // recast dash + 0.5 s lockout
const R_RECAST_HIT = 0.5;
const R_STUN = 1;

/** Brittle damage: 9–17% of the target's max health by Ornn's level (game data; wiki text says 17.94%). */
export const brittlePct = (level: number) => byLevel(0.09, 0.17, level);

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AD * s.total.ad;
const wTick = (rank: number, maxHp: number) => Math.max(rankValue(W_MIN_TICK, rank), rankValue(W_PCT_TICK, rank) * maxHp);
const eDamage = (rank: number, s: StatSheet) =>
  rankValue(E_BASE, rank) + E_RESIST_RATIO * bonus(s, 'armor') + E_RESIST_RATIO * bonus(s, 'mr');
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_AP * s.total.ap;

const rState = simState(() => ({ castAt: -1 }));

const isBrittle = (sim: SimApi) => sim.target.getStacks(BRITTLE) > 0;
const applyBrittle = (sim: SimApi) => sim.target.setStacks(BRITTLE, 1, BRITTLE_DURATION);
const brittleHit = (sim: SimApi) =>
  hit(ID, 'P', 'Passive · Brittle', 'magic', brittlePct(sim.level) * sim.target.maxHp, ['proc']);

/** Ornn's own crowd control lasts 30% longer on Brittle enemies (and consumes Brittle via onCC). */
function ornnCC(sim: SimApi, kind: Parameters<SimApi['applyCC']>[0], duration: number) {
  sim.applyCC(kind, isBrittle(sim) ? duration * BRITTLE_CC_MULT : duration);
}

const masterworks = (level: number, opt: number) => (level >= P_MASTERWORK_LEVEL ? Math.max(0, Math.min(5, opt)) : 0);

/** Brittle procs: Bellows Breath's last tick and each pass of Call of the Forge God apply it; the next attack or crowd control pops it. */
const brittles = (w: AnalyticWindow) => (w.castsBySlot.W ?? 0) + 2 * (w.castsBySlot.R ?? 0);

const effect: Effect = {
  id: ID,
  name: 'Ornn',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · Brittle', magic: brittles(w) * brittlePct(ctx.level) * ctx.target.maxHealth }],
    adjust: (_ctx, w) => {
      w.cc += brittles(w);
      w.immobilizes += brittles(w);
    },
  },
  options: [
    {
      id: 'masterworks',
      label: 'Masterwork upgrades made (from level 13)',
      type: 'number',
      default: 1,
      min: 0,
      max: 5,
      step: 1,
      affects: ['damage', 'ehp'],
      help: 'Living Forge: +10% bonus armor, MR and health, +4% per upgrade. Ornn upgrades his first item at level 13.',
    },
    {
      id: 'eWall',
      label: 'Searing Charge hits terrain or a pillar (knock-up)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'The shockwave knocks up and consumes Brittle; its damage doesn’t hit an enemy the charge already hit.',
    },
  ],
  notes: ['Masterwork items’ extra stats are not modelled, only Living Forge’s percentage per upgrade.'],
  modifiers(ctx) {
    const amp = 1 + P_STAT_AMP + P_MASTERWORK_AMP * masterworks(ctx.level, ctx.opt<number>('masterworks'));
    return (['armor', 'mr', 'health'] as const).map((stat) => ({
      stat,
      op: 'mulBonus' as const,
      value: amp,
      stage: 2,
      kind: 'kit' as const,
      source: 'Living Forge',
    }));
  },
  hooks: {
    onAttack(sim, h) {
      // Basic attacks on Brittle enemies knock them back (airborne): it consumes Brittle.
      if (!isBrittle(sim)) return;
      sim.target.clearStacks(BRITTLE);
      h.addOnHit(brittleHit(sim));
      sim.applyCC('knockup', 0.4);
    },
    onCC(sim, kind) {
      if (!(isImmobilize(kind) || kind === 'silence') || !isBrittle(sim)) return;
      sim.target.clearStacks(BRITTLE);
      sim.deal(brittleHit(sim));
    },
  },
};

export const ornn: ChampionKit = {
  key: 'Ornn',
  effect,
  passive: {
    name: 'Living Forge',
    icon: kitIcon('Ornn', 'P'),
    describe(_sheet, level) {
      return [
        'Bonus armor, magic resist and health from all sources increased by 10% (+4% per Masterwork upgrade).',
        `Brittle: immobilizing a Brittle enemy (or attacking it) deals ${fmt(brittlePct(level) * 100, 1)}% of its max health as magic damage.`,
      ];
    },
  },
  defaultMaxOrder: ['W', 'Q', 'E'],
  // W makes the target Brittle, the knock-back attack consumes it; R1 → R2 stun consumes and reapplies it.
  defaultCombo: ['Q', 'AA', 'W', 'AA', 'E', 'R', 'R', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'E', 'AA'],
  abilities: {
    // "Ornn slams the ground, dealing 20–120 (+110% AD) physical damage and slowing by 40% for 2 s.
    // A pillar erupts at the end of the fissure."
    Q: {
      slot: 'Q',
      name: 'Volcanic Rupture',
      icon: kitIcon('Ornn', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Volcanic Rupture', 'physical', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 2);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // "Ornn lunges for 0.75 s breathing fire: 12–16% of the target's max health magic damage over
    // 5 ticks (minimum 80–280). The final gout makes enemies Brittle for 3 s." Ornn can't act.
    W: {
      slot: 'W',
      name: 'Bellows Breath',
      icon: kitIcon('Ornn', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_DURATION,
      analytic: { damage: (rank, ctx) => ({ magic: W_TICKS * wTick(rank, ctx.target.maxHealth) }), aoe: true, hits: W_TICKS },
      cast(sim, rank) {
        for (let i = 1; i <= W_TICKS; i++)
          sim.schedule((i * W_DURATION) / W_TICKS, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'W', 'W · Bellows Breath', 'magic', wTick(rank, sim.target.maxHp), ['ability', 'aoe']));
            if (i === W_TICKS) applyBrittle(sim);
          });
      },
      describe(rank, _sheet, target) {
        return [
          `Magic damage: ${fmt(rankValue(W_PCT_TICK, rank) * W_TICKS * 100)}% max health over 0.75 s` +
            ` (${fmt(W_TICKS * wTick(rank, target.maxHealth))} vs this target)`,
          'The last tick makes the target Brittle for 3 s.',
        ];
      },
    },
    // "Ornn charges, dealing 80–260 (+40% bonus armor) (+40% bonus MR) physical damage. Hitting
    // terrain creates a shockwave that knocks up for 1.25 s (same damage to enemies not already hit)."
    E: {
      slot: 'E',
      name: 'Searing Charge',
      icon: kitIcon('Ornn', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_LOCKOUT,
      analytic: {
        damage: (rank, ctx) => ({ physical: eDamage(rank, ctx.sheet) }),
        aoe: true,
        dash: 1,
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => sim.dash());
        sim.schedule(E_HIT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Searing Charge', 'physical', eDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
        if (sim.opt<boolean>(ID, 'eWall'))
          sim.schedule(E_IMPACT, () => {
            if (sim.target.targetable) ornnCC(sim, 'knockup', E_KNOCKUP);
          });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDamage(rank, sheet))}; knock-up 1.25 s on terrain impact`];
      },
    },
    // "Summons an elemental: 125/175/225 (+20% AP) magic damage, Brittle. Recast (after 1.25 s):
    // Ornn headbutts it back, dealing the same damage again, Brittle, and stunning for 1 s."
    R: {
      slot: 'R',
      name: 'Call of the Forge God',
      icon: kitIcon('Ornn', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: 2 * rDamage(rank, ctx.sheet) }),
        aoe: true,
        hits: 2,
        cc: 2,
        immobilize: 1,
        dash: 1,
        lockout: () => R_CAST + R_DASH,
        // A combo's recast goes off once it unlocks (1.25 s after the cast), then dashes.
        comboPresses: () => [{ lockout: R_CAST }, { gap: R_RECAST_AFTER, lockout: R_DASH }],
      },
      cast(sim, rank) {
        sim.state(rState).castAt = sim.t;
        sim.schedule(R_HIT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Call of the Forge God', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          applyBrittle(sim);
          sim.applyCC('slow', 2);
        });
      },
      recast: {
        window: R_WINDOW,
        // Pressed early, Ornn waits until the recast unlocks (1.25 s after the first cast).
        lockout: (_rank, _sheet, sim) =>
          (sim ? Math.max(0, sim.state(rState).castAt + R_RECAST_AFTER - sim.t) : 0) + R_DASH,
        cast(sim, rank) {
          const wait = Math.max(0, sim.state(rState).castAt + R_RECAST_AFTER - sim.t);
          sim.schedule(wait, () => sim.dash());
          sim.schedule(wait + R_RECAST_HIT, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'R', 'R · Call of the Forge God (recast)', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
            ornnCC(sim, 'stun', R_STUN); // consumes the first pass's Brittle...
            applyBrittle(sim); // ...and reapplies it
          });
        },
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))} per pass (two passes with the recast), Brittle each pass`];
      },
    },
  },
};
