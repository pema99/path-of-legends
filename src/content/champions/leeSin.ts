/**
 * Lee Sin — values from CommunityDragon game data (reference/kits/LeeSin.json, patch 16.24),
 * mechanics from the League Wiki (Template:Data_Lee_Sin/*).
 */
import { champions } from '../../data';
import { statAtLevel } from '../../engine/stats';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type TargetProfile } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:LeeSin';

// Flurry
const FLURRY = 'leesin.flurry';
const FLURRY_AS = 40; // PassiveAS
const FLURRY_ATTACKS = 2;
const FLURRY_DURATION = 3;

const RECAST_WINDOW = 3; // ReactivateTime / W1ReactivateTime

// Sonic Wave / Resonating Strike
const Q_BASE = [60, 90, 120, 150, 180]; // Q1BaseDamage = Q2BaseDamage
const Q_CD = [10, 9, 8, 7, 6]; // starts on the first cast
const Q_CAST = 0.25;

// Safeguard / Iron Will
const W_SHIELD = [60, 105, 150, 195, 240];
// Data Dragon and the wiki: 8 (V26.21: 7 → 8). CDragon's LeeSinWOne spell still says 7.
const W_CD = 8;

// Tempest / Cripple
const E_BASE = [35, 60, 85, 110, 135];
const E_CD = 8;
const E_CAST = 0.25;
const E2_DELAY = 0.1; // Cripple can be cast 0.1 s after Tempest hits

// Dragon's Rage
const R_BASE = [150, 350, 550];
const R_CD = [110, 85, 60];
const R_CAST = 0.25;
const R_COLLISION_PCT = [0.12, 0.15, 0.18]; // PercentHPCarryThrough, of the kicked target's bonus health

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + 0.9 * bonus(sheet, 'ad');
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + 0.9 * sheet.total.ad;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + 2 * bonus(sheet, 'ad');

/** The enemy's bonus health: max health minus its base health at its level. */
export function targetBonusHealth(p: TargetProfile) {
  const c = champions[p.champion];
  return c ? Math.max(0, p.maxHealth - statAtLevel(c.stats.hp, p.level)) : 0;
}

interface Recast {
  until: number;
  done: boolean;
  fire(): void;
}

/** Flurry charges left, and recasts waiting for their moment (first in, first out). */
const st = simState(() => ({ flurry: 0, pending: [] as Recast[] }));

function grantFlurry(sim: SimApi) {
  sim.setBuff(FLURRY, [{ stat: 'attackSpeed', op: 'add', value: FLURRY_AS, kind: 'buff', source: 'Flurry' }], FLURRY_DURATION);
  sim.state(st).flurry = FLURRY_ATTACKS;
}

/** Cast the oldest recast still in its window. */
function fireNextRecast(sim: SimApi) {
  const s = sim.state(st);
  while (s.pending.length) {
    const r = s.pending.shift()!;
    if (r.done || r.until < sim.t - 1e-9) continue;
    r.done = true;
    r.fire();
    return;
  }
}

/**
 * Make a recast (Q2, W2, E2) available from `delay` s from now for the rest of its window.
 * "Immediate": cast at once. "Weave": cast after Flurry's two attacks are used, or when the
 * window is about to close.
 * ENGINE-GAP: recasts are not actions of their own (the action list has one entry per slot),
 * so they fire automatically and don't trigger other effects' onCast hooks (Spellblade...).
 */
function offerRecast(sim: SimApi, delay: number, window: number, fire: () => void) {
  sim.schedule(delay, () => {
    const r: Recast = { until: sim.t + window, done: false, fire };
    if (sim.opt<string>(ID, 'recasts') === 'immediate') {
      r.done = true;
      fire();
      return;
    }
    sim.state(st).pending.push(r);
    sim.schedule(window, () => {
      if (r.done) return;
      r.done = true;
      fire();
    });
  });
}

const effect: Effect = {
  id: ID,
  name: 'Lee Sin',
  kind: 'kit',
  options: [
    {
      id: 'recasts',
      label: 'Recast timing (Q2, W2, E2)',
      type: 'select',
      default: 'weave',
      choices: [
        { value: 'weave', label: 'After two Flurry attacks' },
        { value: 'immediate', label: 'Right away' },
      ],
      affects: ['damage'],
      help: 'Each Q, W and E action casts both parts. Weave: the recast comes after the two Flurry-empowered attacks (or as its 3 s window ends), as Lee players weave autos.',
    },
    {
      id: 'wShield',
      label: 'Safeguard shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
    {
      id: 'rCollision',
      label: 'Dragon’s Rage: another enemy is kicked into the target',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'The target takes collision damage: + 12–18% of the kicked enemy’s bonus health (taken as the target’s own).',
    },
  ],
  notes: [
    'Q2, W2 and E2 are cast automatically within their 3 s window (see Recast timing).',
    'Resonating Strike’s dash and Sonic Wave’s travel time are instant.',
  ],
  hooks: {
    onCast(sim) {
      grantFlurry(sim);
    },
    onAttack(sim) {
      const s = sim.state(st);
      if (s.flurry <= 0) return;
      if (!sim.hasBuff(FLURRY)) {
        s.flurry = 0;
        return;
      }
      if (--s.flurry > 0) return;
      sim.clearBuff(FLURRY);
      if (s.pending.length) sim.schedule(0, () => fireNextRecast(sim));
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('wShield') || rank <= 0) return undefined;
    const shield = rankValue(W_SHIELD, rank) + 0.8 * ctx.sheet.total.ap;
    return { shield, describe: () => [`Safeguard shield: ${fmt(shield)}`] };
  },
};

export const leeSin: ChampionKit = {
  key: 'LeeSin',
  effect,
  passive: {
    name: 'Flurry',
    icon: kitIcon('LeeSin', 'P'),
    describe() {
      return [`After each ability (and recast), the next 2 attacks within 3 s gain ${FLURRY_AS}% bonus attack speed.`];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['Q', 'AA', 'AA', 'E', 'AA', 'AA', 'R', 'W', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    /**
     * Sonic Wave: 60–180 (+90% bonus AD) physical damage to the first enemy hit, marking it
     * for 3 s. Resonating Strike: dash to the marked enemy, 60–180 (+90% bonus AD) physical
     * damage, +1% per 1% of its missing health (up to double). Cooldown starts on Sonic Wave.
     */
    Q: {
      slot: 'Q',
      name: 'Sonic Wave / Resonating Strike',
      icon: kitIcon('LeeSin', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Sonic Wave', 'physical', qDamage(rank, sim.sheet)));
          offerRecast(sim, 0, RECAST_WINDOW, () => {
            if (!sim.target.targetable) return;
            sim.dash();
            const missing = Math.min(1, Math.max(0, 1 - sim.target.hp / sim.target.maxHp));
            sim.deal(hit(ID, 'Q', 'Q · Resonating Strike', 'physical', qDamage(rank, sim.sheet) * (1 + missing)));
            grantFlurry(sim);
          });
        });
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet);
        return [
          `Sonic Wave: ${fmt(d)} physical`,
          `Resonating Strike: ${fmt(d)}–${fmt(2 * d)} physical (by target missing health)`,
        ];
      },
    },
    /**
     * Safeguard: shield Lee Sin for 60–240 (+80% AP) for 2 s (self-cast: no dash). Iron Will
     * (recast within 3 s): omnivamp for 4 s. Only the shield (eHP) and Flurry matter here.
     */
    W: {
      slot: 'W',
      name: 'Safeguard / Iron Will',
      icon: kitIcon('LeeSin', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => 0,
      cast(sim) {
        offerRecast(sim, 0, RECAST_WINDOW, () => grantFlurry(sim));
      },
      describe(rank, sheet) {
        return [`Shield: ${fmt(rankValue(W_SHIELD, rank) + 0.8 * sheet.total.ap)} for 2 s`];
      },
    },
    /**
     * Tempest: 35–135 (+90% AD) magic damage to nearby enemies after a 0.25 s cast. Cripple
     * (recast within 3 s, 0.1 s after the hit): decaying 35–75% slow for 4 s.
     */
    E: {
      slot: 'E',
      name: 'Tempest / Cripple',
      icon: kitIcon('LeeSin', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      cast(sim, rank) {
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Tempest', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          offerRecast(sim, E2_DELAY, RECAST_WINDOW, () => {
            sim.applyCC('slow', 4);
            grantFlurry(sim);
          });
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}`];
      },
    },
    /**
     * Dragon's Rage: after a 0.25 s cast, kick the target for 150/350/550 (+200% bonus AD)
     * physical damage, airborne 1 s. Enemies it collides with take the same damage + 12/15/18%
     * of the kicked target's bonus health.
     */
    R: {
      slot: 'R',
      name: 'Dragon’s Rage',
      icon: kitIcon('LeeSin', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          const collision = sim.opt<boolean>(ID, 'rCollision');
          const extra = collision ? rankValue(R_COLLISION_PCT, rank) * targetBonusHealth(sim.target.profile) : 0;
          sim.deal(hit(ID, 'R', collision ? 'R · Dragon’s Rage (collision)' : 'R · Dragon’s Rage', 'physical', rDamage(rank, sim.sheet) + extra));
          sim.applyCC('knockup', 1);
        });
      },
      describe(rank, sheet, target) {
        const pct = rankValue(R_COLLISION_PCT, rank);
        const bonusHp = targetBonusHealth(target);
        return [
          `Physical damage: ${fmt(rDamage(rank, sheet))}`,
          `Collision: +${fmt(pct * 100)}% kicked enemy's bonus health (${fmt(pct * bonusHp)} for this target)`,
        ];
      },
    },
  },
};
