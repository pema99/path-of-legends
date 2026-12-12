/**
 * Lee Sin — values from CommunityDragon game data (reference/kits/LeeSin.json, patch 16.24),
 * mechanics from the League Wiki (Template:Data_Lee_Sin/*).
 */
import { hitShare } from '../../engine/analytic';
import { champions } from '../../data';
import { statAtLevel } from '../../engine/stats';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type TargetProfile, type AnalyticContext, type Modifier } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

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

/** Flurry charges left; whether Sonic Wave / Tempest hit (their recasts need it). */
const st = simState(() => ({ flurry: 0, qHit: false, eHit: false }));

function grantFlurry(sim: SimApi) {
  sim.setBuff(FLURRY, [{ stat: 'attackSpeed', op: 'add', value: FLURRY_AS, kind: 'buff', source: 'Flurry' }], FLURRY_DURATION);
  sim.state(st).flurry = FLURRY_ATTACKS;
}

const missingOf = (ctx: AnalyticContext) => Math.min(1, Math.max(0, 1 - ctx.targetHp));

const effect: Effect = {
  id: ID,
  name: 'Lee Sin',
  kind: 'kit',
  analytic: {
    // Flurry: after each cast, the next 2 attacks have +40% attack speed.
    stats: (_ctx, w) => {
      const share = w.autos > 0 ? Math.min(1, (FLURRY_ATTACKS * w.casts) / w.autos) : 0;
      const mods: Modifier[] = share > 0 ? [{ stat: 'attackSpeed', op: 'add', value: FLURRY_AS * share, kind: 'buff', source: 'Flurry' }] : [];
      // Iron Will (Safeguard's recast): omnivamp for 4 s.
      const wr = _ctx.rank('W');
      // In a combo, from each recast (the second press of a use) on.
      const recasts = w.castTimes?.W?.filter((_, i) => i % 2 === 1);
      const up = wr > 0 ? hitShare(w, recasts, 4, w.castsBySlot.W ?? 0) : 0;
      if (up > 0) mods.push({ stat: 'omnivamp', op: 'add', value: up * [10, 14, 18, 22, 26][wr - 1], kind: 'buff', source: 'Iron Will' });
      return mods;
    },
  },
  options: [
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
    'Recasts (Q2, W2, E2) are a second press of the same key within 3 s.',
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
      if (--s.flurry === 0) sim.clearBuff(FLURRY);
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
  // Recasts woven between autos, as Lee players do: each cast grants Flurry.
  defaultCombo: ['Q', 'AA', 'Q', 'AA', 'E', 'AA', 'E', 'AA', 'R', 'W', 'AA', 'W', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    /**
     * Sonic Wave: 60–180 (+90% bonus AD) physical damage to the first enemy hit, marking it
     * for 3 s. Resonating Strike (recast): dash to the marked enemy, 60–180 (+90% bonus AD)
     * physical damage, +1% per 1% of its missing health (up to double). Cooldown starts on
     * Sonic Wave.
     */
    Q: {
      slot: 'Q',
      name: 'Sonic Wave / Resonating Strike',
      icon: kitIcon('LeeSin', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'Q · Sonic Wave', physical: qDamage(rank, ctx.sheet) },
          { source: 'Q · Resonating Strike', physical: qDamage(rank, ctx.sheet) * (1 + missingOf(ctx)) },
        ],
        hits: 2,
        dash: 1,
      },
      cast(sim, rank) {
        sim.state(st).qHit = false;
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Sonic Wave', 'physical', qDamage(rank, sim.sheet)));
          sim.state(st).qHit = true;
        });
      },
      recast: {
        window: Q_CAST + RECAST_WINDOW, // the mark lasts 3 s from the hit
        canRecast: (sim) => sim.state(st).qHit,
        cast(sim, rank) {
          sim.state(st).qHit = false;
          sim.dash();
          const missing = Math.min(1, Math.max(0, 1 - sim.target.hp / sim.target.maxHp));
          sim.deal(hit(ID, 'Q', 'Q · Resonating Strike', 'physical', qDamage(rank, sim.sheet) * (1 + missing)));
        },
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet);
        return [
          `Sonic Wave: ${fmt(d)} physical`,
          `Resonating Strike (recast): ${fmt(d)}–${fmt(2 * d)} physical (by target missing health)`,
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
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [{ type: 'shield', amount: rankValue(W_SHIELD, rank) + 0.8 * ctx.sheet.total.ap, inEhp: ctx.opt<boolean>('wShield') }],
      },
      cast(sim, rank) {
        shield(sim, 'LeeSin', 'W', 'W · Safeguard', rankValue(W_SHIELD, rank) + 0.8 * sim.sheet.total.ap, { inEhp: sim.opt<boolean>(ID, 'wShield') });
      },
      recast: {
        window: RECAST_WINDOW,
        cast(sim, rank) {
          const v = [10, 14, 18, 22, 26][rank - 1];
          // Life steal and spell vamp together: omnivamp on every Lee Sin hit.
          sim.setBuff('leeSin.ironWill', [{ stat: 'omnivamp', op: 'add', value: v, kind: 'buff', source: 'Iron Will' }], 4);
        },
      },
      describe(rank, sheet) {
        return [`Shield: ${fmt(rankValue(W_SHIELD, rank) + 0.8 * sheet.total.ap)} for 2 s`];
      },
    },
    /**
     * Tempest: 35–135 (+90% AD) magic damage to nearby enemies after a 0.25 s cast. Cripple
     * (recast within 3 s of the hit): decaying 35–75% slow for 4 s. Its 0.1 s delay after
     * the hit is ignored.
     */
    E: {
      slot: 'E',
      name: 'Tempest / Cripple',
      icon: kitIcon('LeeSin', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.state(st).eHit = false;
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Tempest', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.state(st).eHit = true;
        });
      },
      recast: {
        window: E_CAST + RECAST_WINDOW,
        canRecast: (sim) => sim.state(st).eHit,
        cast(sim) {
          sim.state(st).eHit = false;
          sim.applyCC('slow', 4);
        },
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
      analytic: {
        damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet) + (ctx.opt<boolean>('rCollision') ? rankValue(R_COLLISION_PCT, rank) * targetBonusHealth(ctx.target) : 0) }),
        cc: 1,
        immobilize: 1,
      },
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
