/**
 * Sylas — numbers from CommunityDragon game data (reference/kits/Sylas.json, patch 16.24),
 * mechanics from the League Wiki (Template:Data_Sylas/*).
 */
import { critFactor, uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, totalCritDamage, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Sylas';

// Petricite Burst
const P_MAX = 3; // PassiveCharges
const P_DURATION = 4; // PassiveDuration
const P_AS = 125; // PassiveAttackSpeed 1.25 → % bonus attack speed
const P_AD = 1.3;
const P_AP = 0.3;
const P_BUFF = 'sylas.unshackled';

// Chain Lash
const Q_CHAIN = [40, 60, 80, 100, 120];
const Q_EXPLOSION = [60, 115, 170, 225, 280];
const Q_CD = [10, 9, 8, 7, 6];
const Q_CAST = 0.4;
const Q_DELAY = 0.6; // DetonationDelay

// Kingslayer
const W_BASE = [75, 110, 145, 180, 215];
const W_CD = [12, 10.5, 9, 7.5, 6];
const W_TIME = 0.25; // 0.15 s cast (game data) + the short dash to the target

// Abscond / Abduct
const E_BASE = [80, 130, 180, 230, 280]; // SylasE PullDamage (SylasE2's BaseDamage 50–170 is unused)
const E_CD = [13, 12, 11, 10, 9];
const E_WINDOW = 3.5;
const E1_DASH = 400 / 1450; // dash distance / speed
const E2_HIT = 0.4; // 0.25 s cast + chain travel to a nearby target
const E2_LOCKOUT = 0.55; // ... + the pull dash
const E_CC = 0.5;

// Hijack
const R_CD = [80, 55, 30];
const R_CAST = 0.25;
const R_HOLD = 90; // UltHoldDuration
const R_MIN_TARGET_CD = 40; // MinimumEnemyCooldown
// Generic stolen ultimate: a typical AP-scaling burst ultimate (Malphite, Amumu, Annie...).
const R_STOLEN_BASE = [200, 300, 400];
const R_STOLEN_AP = 0.8;

const qChain = (rank: number, sheet: StatSheet) => rankValue(Q_CHAIN, rank) + 0.4 * sheet.total.ap;
const qExplosion = (rank: number, sheet: StatSheet) => rankValue(Q_EXPLOSION, rank) + 0.8 * sheet.total.ap;
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + 0.6 * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + 0.8 * sheet.total.ap;
const stolenDamage = (rank: number, sheet: StatSheet) => rankValue(R_STOLEN_BASE, rank) + R_STOLEN_AP * sheet.total.ap;
const passiveDamage = (sheet: StatSheet) => P_AD * sheet.total.ad + P_AP * sheet.total.ap;

/** Hijack can't steal from the same champion again for 200% of its ultimate cooldown (min 40 s). */
const DEFAULT_ENEMY_ULT_CD = 100;
const onTargetCooldown = (enemyUltCd: number) => Math.max(R_MIN_TARGET_CD, 2 * enemyUltCd);
const rCooldown = (rank: number, sim?: SimApi) =>
  Math.max(rankValue(R_CD, rank), onTargetCooldown(sim ? sim.opt<number>(ID, 'enemyUltCd') : DEFAULT_ENEMY_ULT_CD));

/** Unshackled charges. */
const st = simState(() => ({ charges: 0, until: -1 }));

/**
 * Petricite Bursts: every cast (recasts too) gives a charge (up to 3, 4 s); attacks spend them.
 * Followed along a combo; in a rotation, up to the presses per second.
 */
function bursts(w: AnalyticWindow) {
  if (!w.presses) {
    const presses = (['Q', 'W', 'E', 'R'] as const).reduce((a, s) => a + (w.castsBySlot[s] ?? 0) * (s === 'E' || s === 'R' ? 2 : 1), 0);
    return Math.min(w.autos, presses);
  }
  let charges = 0;
  let until = -1;
  let n = 0;
  for (const p of w.presses) {
    if (p.a === 'AA') {
      if (charges > 0 && p.t <= until) {
        charges--;
        n++;
      }
    } else if (!String(p.a).startsWith('item')) {
      charges = p.t <= until ? Math.min(P_MAX, charges + 1) : 1;
      until = p.t + P_DURATION;
    }
  }
  return n;
}
const burstCrit = (ctx: AnalyticContext) => {
  const c = Math.min(1, ctx.sheet.total.critChance / 100);
  return 1 + c * (totalCritDamage(ctx.sheet) - 0.25 - 1);
};

const effect: Effect = {
  id: ID,
  name: 'Sylas',
  kind: 'kit',
  analytic: {
    // Bursts replace attacks: magic damage from AD and AP, crits for 25% less.
    autoAttack: (ctx, w) => {
      const f = w.autos > 0 ? Math.min(1, bursts(w) / w.autos) : 0;
      return { physical: (1 - f) * ctx.sheet.total.ad * critFactor(ctx.sheet), magic: f * passiveDamage(ctx.sheet) * burstCrit(ctx) };
    },
    // The attack speed lasts until the charges are spent.
    stats: (ctx, w) => {
      const up = uptime(bursts(w), w, Math.min(P_DURATION, 1 / attacksPerSecond(ctx.sheet)));
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * P_AS, kind: 'buff', source: 'Petricite Burst' }] : [];
    },
  },
  options: [
    {
      id: 'qExplosion',
      label: 'Chain Lash explosion hits',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'stolenUlt',
      label: 'Hijacked ultimate damage',
      type: 'select',
      default: 'none',
      choices: [
        { value: 'none', label: 'Not counted' },
        { value: 'burst', label: 'Generic burst ult: 200/300/400 (+80% AP) magic' },
      ],
      affects: ['damage'],
      help: 'Sylas casts the enemy’s ultimate; its damage depends on the enemy. The generic estimate is a typical AP-scaling ultimate.',
    },
    {
      id: 'enemyUltCd',
      label: 'Enemy ultimate cooldown (s)',
      type: 'number',
      default: DEFAULT_ENEMY_ULT_CD,
      min: 20,
      max: 200,
      step: 5,
      affects: ['damage'],
      help: 'Hijack can’t steal from the same champion again for twice its ultimate cooldown (at least 40 s).',
    },
  ],
  notes: [
    'Hijacked ultimate: a generic damage estimate (option), not the enemy’s actual ultimate.',
    'Abduct’s chain hits 0.15 s after its cast time (short range).',
  ],
  hooks: {
    onCast(sim) {
      // Every ability cast (including Abduct and both Hijack casts) grants a charge.
      const s = sim.state(st);
      s.charges = sim.t <= s.until ? Math.min(P_MAX, s.charges + 1) : 1;
      s.until = sim.t + P_DURATION;
      sim.setBuff(P_BUFF, [{ stat: 'attackSpeed', op: 'add', value: P_AS, kind: 'buff', source: 'Petricite Burst' }], P_DURATION);
    },
    onAttack(sim, h) {
      const s = sim.state(st);
      if (!h.basic || s.charges <= 0 || sim.t > s.until) return;
      // The empowered attack is converted: 130% AD (+30% AP) magic damage. It crits for only
      // 175% (+ bonus crit damage) instead of 200% (wiki: known bug), AP part included.
      const crit = sim.critMultiplier(totalCritDamage(sim.sheet) - 0.25);
      h.basic.canCrit = false;
      h.basic.multiplier = P_AD * crit;
      h.basic.flat += P_AP * sim.sheet.total.ap * crit;
      h.basic.type = 'magic';
      h.basic.source = 'P · Petricite Burst';
      if (--s.charges === 0) sim.clearBuff(P_BUFF);
    },
  },
};

export const sylas: ChampionKit = {
  key: 'Sylas',
  effect,
  passive: {
    name: 'Petricite Burst',
    icon: kitIcon('Sylas', 'P'),
    describe(sheet) {
      return [
        `Each ability cast stores a charge (max 3, 4 s) and grants ${P_AS}% bonus attack speed while charged.`,
        `Charged attack: ${fmt(passiveDamage(sheet))} magic damage (130% AD + 30% AP) instead of physical.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  // Steal first, then E–E engage, weaving charged attacks between abilities; cast the stolen ult.
  defaultCombo: ['R', 'E', 'E', 'AA', 'Q', 'AA', 'W', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    /**
     * Chain Lash: two chains deal 40–120 (+40% AP) magic damage and slow 15–35% for 1.5 s.
     * After 0.6 s the intersection explodes for 60–280 (+80% AP) magic damage.
     */
    Q: {
      slot: 'Q',
      name: 'Chain Lash',
      icon: kitIcon('Sylas', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'Q · Chain Lash', magic: qChain(rank, ctx.sheet), aoe: true },
          { source: 'Q · Chain Lash (explosion)', magic: ctx.opt<boolean>('qExplosion') ? qExplosion(rank, ctx.sheet) : 0, aoe: true },
        ],
        hits: 2,
        cc: 1,
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Chain Lash', 'magic', qChain(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 1.5);
        });
        if (sim.opt<boolean>(ID, 'qExplosion'))
          sim.schedule(Q_CAST + Q_DELAY, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'Q', 'Q · Chain Lash (explosion)', 'magic', qExplosion(rank, sim.sheet), ['ability', 'aoe']));
          });
      },
      describe(rank, sheet) {
        return [
          `Chains: ${fmt(qChain(rank, sheet))} magic; explosion after 0.6 s: ${fmt(qExplosion(rank, sheet))} magic`,
        ];
      },
    },
    /**
     * Kingslayer: Sylas dashes to the target enemy and deals 75–215 (+60% AP) magic damage,
     * healing himself against champions, more at low health.
     */
    W: {
      slot: 'W',
      name: 'Kingslayer',
      icon: kitIcon('Sylas', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_TIME,
      analytic: {
        damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }),
        dash: 1,
        restore: (rank, ctx) => {
          const amp = 1 + Math.min(1, (100 - ctx.setting<number>('selfHealthPct')) / 60);
          return [{ type: 'heal', amount: ([20, 40, 60, 80, 100][rank - 1] + 0.3 * ctx.sheet.total.ap + 0.05 * bonus(ctx.sheet, 'health')) * amp }];
        },
      },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(W_TIME, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Kingslayer', 'magic', wDamage(rank, sim.sheet)));
          const amp = 1 + Math.min(1, (100 - sim.setting<number>('selfHealthPct')) / 60);
          heal(sim, 'Sylas', 'W', 'W · Kingslayer', ([20, 40, 60, 80, 100][rank - 1] + 0.3 * sim.sheet.total.ap + 0.05 * bonus(sim.sheet, 'health')) * amp);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}`];
      },
    },
    /**
     * Abscond: Sylas dashes to a location. Abduct (recast within 3.5 s): chains deal 80–280
     * (+80% AP) magic damage to the first enemy hit and stun it for 0.5 s; Sylas then dashes
     * to it and knocks it up for 0.5 s. Cooldown starts on Abscond.
     */
    E: {
      slot: 'E',
      name: 'Abscond / Abduct',
      icon: kitIcon('Sylas', 'E'),
      maxRank: 5,
      // Abscond is a dash (no damage on its own); Abduct (the recast) deals the damage.
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E1_DASH,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), cc: 2, immobilize: 2, dash: 2 },
      cast(sim) {
        sim.dash();
      },
      recast: {
        window: E_WINDOW,
        lockout: () => E2_LOCKOUT,
        cast(sim, rank) {
          sim.schedule(E2_HIT, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'E', 'E · Abduct', 'magic', eDamage(rank, sim.sheet)));
            sim.applyCC('stun', E_CC);
          });
          sim.schedule(E2_LOCKOUT, () => {
            sim.dash();
            if (sim.target.targetable) sim.applyCC('knockup', E_CC);
          });
        },
      },
      describe(rank, sheet) {
        return [`Abduct (recast): ${fmt(eDamage(rank, sheet))} magic, stun then knock-up`];
      },
    },
    /**
     * Hijack: Sylas steals the target's ultimate and can hold it for 90 s, recasting Hijack to
     * cast it (scaling with Hijack's rank and Sylas's stats). Cooldown 80/55/30 s restarts on
     * the recast; the same champion can't be stolen from again for 200% of its ultimate
     * cooldown (at least 40 s), reduced by Sylas's haste.
     */
    R: {
      slot: 'R',
      name: 'Hijack',
      icon: kitIcon('Sylas', 'R'),
      maxRank: 3,
      // The stolen ultimate's damage is an option, off by default: the steal itself deals none.
      targetsEnemy: false,
      // Against one enemy the per-target cooldown is the binding one.
      cooldown: (rank, _sheet, sim) => rCooldown(rank, sim),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: ctx.opt<string>('stolenUlt') === 'burst' ? stolenDamage(rank, ctx.sheet) : 0 }),
        hits: (_rank, ctx) => (ctx.opt<string>('stolenUlt') === 'burst' ? 1 : 0),
        cooldown: (rank, ctx) => Math.max(rankValue(R_CD, rank), onTargetCooldown(ctx.opt<number>('enemyUltCd'))),
      },
      cast() {},
      recast: {
        window: R_HOLD,
        cooldownOnRecast: true,
        lockout: () => R_CAST,
        cast(sim, rank) {
          if (sim.opt<string>(ID, 'stolenUlt') !== 'burst') return;
          sim.schedule(R_CAST, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'R', 'R · Hijacked ultimate', 'magic', stolenDamage(rank, sim.sheet)));
          });
        },
      },
      describe(rank, sheet) {
        return [
          `Steal the enemy's ultimate; recast to use it (cooldown ${fmt(rankValue(R_CD, rank))} s, same enemy: ${fmt(onTargetCooldown(DEFAULT_ENEMY_ULT_CD))} s)`,
          `Generic stolen ult estimate: ${fmt(stolenDamage(rank, sheet))} magic`,
        ];
      },
    },
  },
};
