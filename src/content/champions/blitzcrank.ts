/**
 * Blitzcrank — numbers from CommunityDragon game data (reference/kits/Blitzcrank.json, 16.24),
 * mechanics from the League Wiki.
 */
import { critFactor, uptime } from '../../engine/analytic';
import { attacksPerSecond, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Blitzcrank';

const P_SHIELD = 0.35; // of max mana

const Q_BASE = [110, 160, 210, 260, 310];
const Q_CD = [20, 19, 18, 17, 16];
const Q_STUN = 0.65;
const Q_TRAVEL = 0.5; // ~900 units at 1800 speed
const Q_AFTER = 0.25; // can't move or attack for 0.25 s after the hand hits

const W_AS = [30, 40, 50, 60, 70];
const W_DURATION = 5;
const W_CD = 15;

const E_CD = [7, 6.5, 6, 5.5, 5];
const E_WINDOW = 5;
const E_AP = 0.25;
const E_KNOCKUP = 1;

const R_PASSIVE = [50, 100, 150];
const R_PASSIVE_AP = [0.3, 0.4, 0.5];
const R_PASSIVE_MANA = 0.02;
const R_ZAP_INTERVAL = 1;
const R_ACTIVE = [275, 400, 525];
const R_CD = [60, 40, 20];
const R_SILENCE = 0.5;
const CAST = 0.25;

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 1.2 * s.total.ap;
/** Power Fist bonus damage: +100% AD (+25% AP); game data TotalDamage = 2 × AD + 0.25 × AP with the attack. */
const eBonus = (s: StatSheet) => s.total.ad + E_AP * s.total.ap;
export const rZap = (rank: number, s: StatSheet) => rankValue(R_PASSIVE, rank) + rankValue(R_PASSIVE_AP, rank) * s.total.ap + R_PASSIVE_MANA * s.total.mana;
const rActive = (rank: number, s: StatSheet) => rankValue(R_ACTIVE, rank) + s.total.ap;

const fist = simState(() => ({ pending: false, castAt: -1 }));
/** Static Field stacks waiting to strike (one per second). */
const zaps = simState(() => ({ stacks: 0, ticking: false }));

function zapTick(sim: SimApi) {
  const z = sim.state(zaps);
  if (z.stacks <= 0) {
    z.ticking = false;
    return;
  }
  z.stacks--;
  if (sim.target.targetable) sim.deal(hit(ID, 'R', 'R · Static Field (passive)', 'magic', rZap(sim.rank('R'), sim.sheet)));
  if (z.stacks > 0) sim.schedule(R_ZAP_INTERVAL, () => zapTick(sim));
  else z.ticking = false;
}

function knockUp(sim: SimApi) {
  sim.applyCC('knockup', E_KNOCKUP);
}

/** Static Field's passive charges attacks only while the ultimate is off cooldown: never in a rotation casting it. */
const zapShare = (w: AnalyticWindow) => (!w.used.has('R') ? 1 : w.fresh ? 0.5 : 0);
const overdrive = (ctx: AnalyticContext, w: AnalyticWindow) => uptime(w.castsBySlot.W ?? 0, w, W_DURATION) * rankValue(W_AS, ctx.rank('W'));

const effect: Effect = {
  id: ID,
  name: 'Blitzcrank',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const rank = ctx.rank('R');
      return rank > 0 ? [{ source: 'R · Static Field (passive)', magic: w.autos * zapShare(w) * rZap(rank, ctx.sheet) }] : {};
    },
    stats: (ctx, w) => {
      const as = overdrive(ctx, w);
      return as > 0 ? [{ stat: 'attackSpeed', op: 'add', value: as, kind: 'buff', source: 'Overdrive' }] : [];
    },
  },
  options: [
    {
      id: 'manaBarrier',
      label: 'Mana Barrier shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: 'Shield of 35% max mana when dropping below 30% health (90 s cooldown).',
    },
  ],
  notes: ['Rocket Grab is assumed to hit about 900 units away (0.5 s flight).'],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      const f = sim.state(fist);
      if (f.pending) {
        f.pending = false;
        sim.restartCooldown('E'); // cooldown starts after the empowered attack (wiki: post-effect)
        // Bonus damage is affected by crit modifiers (wiki): it rides on the attack multiplier.
        h.basic.multiplier += 1;
        h.basic.flat += E_AP * sim.sheet.total.ap;
        h.basic.source = 'E · Power Fist';
        h.basic.spell = true; // also spell damage: triggers spell effects (wiki)
        knockUp(sim);
      }
      // Static Field passive: only while R is learned and off cooldown.
      const rank = sim.rank('R');
      if (rank > 0 && sim.cooldownRemaining('R') <= 0) {
        const z = sim.state(zaps);
        z.stacks++;
        if (!z.ticking) {
          z.ticking = true;
          sim.schedule(R_ZAP_INTERVAL, () => zapTick(sim));
        }
      }
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('manaBarrier')) return undefined;
    const shield = P_SHIELD * ctx.sheet.total.mana;
    return { shield, describe: () => [`Mana Barrier: ${fmt(shield)} shield (35% max mana)`] };
  },
};

export const blitzcrank: ChampionKit = {
  key: 'Blitzcrank',
  effect,
  passive: {
    name: 'Mana Barrier',
    icon: kitIcon('Blitzcrank', 'P'),
    describe(sheet) {
      return [`Below 30% health: shield of ${fmt(P_SHIELD * sheet.total.mana)} (35% max mana) for 10 s; 90 s cooldown`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['Q', 'E', 'AA', 'W', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Fires a hand that grabs the first enemy hit, dealing 110–310 (+120% AP) magic damage,
    // stunning it for 0.65 s and pulling it to Blitzcrank. Can't move or attack while the hand
    // is out and for 0.25 s after it hits."
    Q: {
      slot: 'Q',
      name: 'Rocket Grab',
      icon: kitIcon('Blitzcrank', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => CAST + Q_TRAVEL + Q_AFTER,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Rocket Grab', 'magic', qDamage(rank, sim.sheet)));
          sim.applyCC('stun', Q_STUN);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}; 0.65 s stun and pull`];
      },
    },
    // "Gains 60–80% decaying move speed and 30–70% bonus attack speed for 5 s."
    W: {
      slot: 'W',
      name: 'Overdrive',
      icon: kitIcon('Blitzcrank', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim, rank) {
        sim.setBuff(
          'blitz.overdrive',
          [{ stat: 'attackSpeed', op: 'add', value: rankValue(W_AS, rank), kind: 'buff', source: 'Overdrive' }],
          W_DURATION,
        );
      },
      describe(rank) {
        return [`+${fmt(rankValue(W_AS, rank))}% bonus attack speed for 5 s`];
      },
    },
    // "The next basic attack within 5 s deals 100% AD (+25% AP) bonus physical damage and knocks
    // the target up for 1 s. Resets the basic attack timer."
    E: {
      slot: 'E',
      name: 'Power Fist',
      icon: kitIcon('Blitzcrank', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        // The empowered attack's extra: another AD (critting) and 25% AP; its cooldown starts after it.
        damage: (_rank, ctx) => ({ physical: ctx.sheet.total.ad * critFactor(ctx.sheet) + E_AP * ctx.sheet.total.ap }),
        resets: 1,
        cc: 1,
        immobilize: 1,
        cycleExtra: (_rank, ctx) => 0.25 / attacksPerSecond(ctx.sheet),
      },
      cast(sim) {
        const f = sim.state(fist);
        const castAt = sim.t;
        f.pending = true;
        f.castAt = castAt;
        sim.resetAttack();
        // No attack within one attack period (combo without AA, analytical mode): count the
        // bonus damage anyway.
        sim.schedule(Math.min(E_WINDOW, 1 / attacksPerSecond(sim.sheet)), () => {
          if (!f.pending || f.castAt !== castAt) return;
          f.pending = false;
          sim.restartCooldown('E'); // cooldown starts after the empowered attack (wiki: post-effect)
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Power Fist', 'physical', sim.sheet.total.ad * sim.critMultiplier() + E_AP * sim.sheet.total.ap, ['basic', 'ability']));
          knockUp(sim);
        });
      },
      describe(_rank, sheet) {
        return [`Next attack: +${fmt(eBonus(sheet))} physical (100% AD + 25% AP), knocks up for 1 s, resets the attack timer`];
      },
    },
    // "Passive: while off cooldown, basic attacks add a stack; one stack is consumed every 1 s for
    // 50/100/150 (+30/40/50% AP) (+2% max mana) magic damage. Active: 275/400/525 (+100% AP)
    // magic damage, removes shields, silences for 0.5 s."
    R: {
      slot: 'R',
      name: 'Static Field',
      icon: kitIcon('Blitzcrank', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rActive(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.schedule(CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Static Field', 'magic', rActive(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('silence', R_SILENCE);
        });
      },
      describe(rank, sheet) {
        return [
          `Passive: ${fmt(rZap(rank, sheet))} magic damage per attack, one strike per second (while off cooldown)`,
          `Active: ${fmt(rActive(rank, sheet))} magic damage, 0.5 s silence`,
        ];
      },
    },
  },
};
