/**
 * Jarvan IV — numbers from CommunityDragon game data (reference/kits/JarvanIV.json, 16.24),
 * mechanics from the League Wiki.
 */
import { attackProcs, uptime } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:JarvanIV';

// Martial Cadence
const P_PCT = 0.08; // TooltipCurrentHealthDamage
const P_MIN = 20; // MinimumCadenceDamage (the 400 cap is for non-champions only)
const P_DEBUFF = 'jarvan.cadence'; // per-target cooldown

// Dragon Strike
const Q_BASE = [90, 130, 170, 210, 250];
const Q_BONUS_AD = 1.45;
const Q_CD = [10, 9, 8, 7, 6];
const Q_CAST = 0.4;
const Q_SHRED = [0.1, 0.14, 0.18, 0.22, 0.26];
const Q_SHRED_DURATION = 3;
const Q_SHRED_DEBUFF = 'jarvan.qShred';
const EQ_KNOCKUP = 0.75;

// Golden Aegis
const W_SHIELD = [60, 80, 100, 120, 140];
const W_BONUS_AD = 0.7;
const W_HP_PER_CHAMP = 0.013;

// Demacian Standard
const E_AS = [20, 22.5, 25, 27.5, 30]; // passive, and the same again from the flag aura
const E_BASE = [80, 120, 160, 200, 240];
const E_AP = 0.8;
const E_CD = [12, 11.5, 11, 10.5, 10];
const E_TRAVEL = 0.4; // flag missile at 1450 units/s over a typical ~600 units
const E_FLAG = 8;

// Cataclysm
const R_BASE = [200, 325, 450];
const R_BONUS_AD = 1.8;
const R_CD = [120, 105, 90];
const R_LEAP = 0.35;
const R_ARENA = 3.5; // the arena lasts 3.5 s; the cooldown starts when it ends

/** Martial Cadence per-target cooldown: 6/5/4/3 s at levels 1/6/11/16. */
export const cadenceCooldown = (level: number) => (level >= 16 ? 3 : level >= 11 ? 4 : level >= 6 ? 5 : 6);

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_BONUS_AD * bonus(sheet, 'ad');
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_BONUS_AD * bonus(sheet, 'ad');
const wShield = (rank: number, sheet: StatSheet, champs: number) =>
  rankValue(W_SHIELD, rank) + W_BONUS_AD * bonus(sheet, 'ad') + W_HP_PER_CHAMP * champs * sheet.total.health;

/** The Demacian Standard currently planted (Dragon Strike pulls Jarvan to it). */
const flagState = simState(() => ({ until: -1 }));

const flagUp = (ctx: AnalyticContext, w: AnalyticWindow) => (ctx.rank('E') > 0 ? uptime(w.castsBySlot.E ?? 0, w, E_TRAVEL + E_FLAG) : 0);

const effect: Effect = {
  id: ID,
  name: 'Jarvan IV',
  kind: 'kit',
  analytic: {
    // Martial Cadence: once per target every 6–3 s.
    damage: (ctx, w) => [
      { source: 'Passive · Martial Cadence', physical: attackProcs(w, cadenceCooldown(ctx.level)) * Math.max(P_MIN, P_PCT * ctx.targetHp * ctx.target.maxHealth), onHit: true },
    ],
    shred: (ctx, type, w) =>
      type === 'physical' && ctx.rank('Q') > 0 ? { pct: rankValue(Q_SHRED, ctx.rank('Q')) * uptime(w.castsBySlot.Q ?? 0, w, Q_SHRED_DURATION) } : undefined,
    stats: (ctx, w) => {
      const up = ctx.opt<boolean>('flagAura') ? flagUp(ctx, w) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: rankValue(E_AS, ctx.rank('E')) * up, kind: 'buff', source: 'Demacian Standard aura' }] : [];
    },
  },
  options: [
    {
      id: 'flagAura',
      label: 'Fights next to his Demacian Standard (aura attack speed)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'The flag doubles the passive attack speed for its 8 s while Jarvan is near it (after E-Q he is).',
    },
    {
      id: 'wChamps',
      label: 'Enemy champions hit by Golden Aegis (shield in eHP)',
      type: 'number',
      default: 1,
      min: 0,
      max: 5,
      step: 1,
      affects: ['ehp'],
      help: 'Each adds 1.3% of max health to the shield.',
    },
    {
      id: 'wShield',
      label: 'Golden Aegis shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Dragon Strike always reaches the flag while one is planted (E-Q knock-up).',
    'Demacian Standard lands 0.4 s after the cast (its travel time over a typical distance).',
  ],
  modifiers(ctx) {
    const r = ctx.rank('E');
    if (r <= 0) return [];
    return [{ stat: 'attackSpeed', op: 'add', value: rankValue(E_AS, r), kind: 'kit', source: 'Demacian Standard' }];
  },
  hooks: {
    onAttack(sim, h) {
      // Only basic attacks; damage from the target's current health before the attack lands.
      if (!h.basic || sim.target.hasDebuff(P_DEBUFF)) return;
      h.addOnHit(hit(ID, 'P', 'Passive · Martial Cadence', 'physical', Math.max(P_MIN, P_PCT * sim.target.hp), ['onHit']));
      sim.target.setDebuff(P_DEBUFF, cadenceCooldown(sim.level));
    },
    resistReduction(sim, type) {
      if (type === 'physical' && sim.target.hasDebuff(Q_SHRED_DEBUFF)) return { pct: rankValue(Q_SHRED, sim.rank('Q')) };
      return undefined;
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('wShield') || rank <= 0) return undefined;
    const shield = wShield(rank, ctx.sheet, Math.max(0, ctx.opt<number>('wChamps')));
    return { shield, describe: () => [`Golden Aegis shield: ${fmt(shield)}`] };
  },
};

export const jarvanIV: ChampionKit = {
  key: 'JarvanIV',
  effect,
  passive: {
    name: 'Martial Cadence',
    icon: kitIcon('JarvanIV', 'P'),
    describe(_sheet, level) {
      return [
        `First attack on a target: +8% of its current health physical (min 20); ${cadenceCooldown(level)} s per target`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'Q', 'AA', 'R', 'AA', 'AA'],
  // E before Q so that Dragon Strike pulls to the flag in the rotation.
  defaultPriority: ['R', 'E', 'Q', 'AA', 'W'],
  abilities: {
    // "Jarvan extends his lance, dealing 90–250 (+145% bonus AD) physical damage and reducing
    // the armor of enemies hit by 10–26% for 3 s (after the damage). If the lance reaches
    // Demacian Standard, Jarvan is pulled to it, knocking up enemies in his path for 0.75 s."
    Q: {
      slot: 'Q',
      name: 'Dragon Strike',
      icon: kitIcon('JarvanIV', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1, dash: 1 },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Dragon Strike', 'physical', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.target.setDebuff(Q_SHRED_DEBUFF, Q_SHRED_DURATION);
          if (sim.state(flagState).until >= sim.t) {
            sim.dash();
            sim.applyCC('knockup', EQ_KNOCKUP);
          }
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(qDamage(rank, sheet))}; −${fmt(rankValue(Q_SHRED, rank) * 100)}% armor for 3 s`,
          'With a flag planted: pulls Jarvan to it, 0.75 s knock-up',
        ];
      },
    },
    // "Shield of 60–140 (+70% bonus AD) (+1.3% max health per enemy champion hit) for 4 s;
    // slows nearby enemies." Only the shield (eHP) matters.
    W: {
      slot: 'W',
      name: 'Golden Aegis',
      icon: kitIcon('JarvanIV', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => 9,
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [{ type: 'shield', amount: wShield(rank, ctx.sheet, 1), inEhp: ctx.opt<boolean>('wShield') }],
      },
      cast(sim, rank) {
        shield(sim, 'JarvanIV', 'W', 'W · Golden Aegis', wShield(rank, sim.sheet, 1), { inEhp: sim.opt<boolean>(ID, 'wShield') });
      },
      describe(rank, sheet) {
        return [`Shield: ${fmt(wShield(rank, sheet, 1))} with one enemy champion hit`];
      },
    },
    // "Passive: 20–30% bonus attack speed. Active: throws the flag, dealing 80–240 (+80% AP)
    // magic damage on impact; the flag lasts 8 s and grants nearby allies 20–30% attack speed."
    E: {
      slot: 'E',
      name: 'Demacian Standard',
      icon: kitIcon('JarvanIV', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.state(flagState).until = sim.t + E_TRAVEL + E_FLAG;
        sim.schedule(E_TRAVEL, () => {
          if (sim.opt<boolean>(ID, 'flagAura'))
            sim.setBuff(
              'jarvan.flagAura',
              [{ stat: 'attackSpeed', op: 'add', value: rankValue(E_AS, rank), kind: 'buff', source: 'Demacian Standard aura' }],
              E_FLAG,
            );
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Demacian Standard', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [
          `Passive: +${fmt(rankValue(E_AS, rank), 1)}% attack speed (doubled near the flag)`,
          `Magic damage: ${fmt(eDamage(rank, sheet))}`,
        ];
      },
    },
    // "Jarvan leaps to an enemy champion over 0.35 s, dealing 200/325/450 (+180% bonus AD)
    // physical damage to nearby enemies and creating an arena of terrain for 3.5 s."
    R: {
      slot: 'R',
      name: 'Cataclysm',
      icon: kitIcon('JarvanIV', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_LEAP,
      analytic: { damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet) }), aoe: true, dash: 1, cycleExtra: () => R_LEAP + R_ARENA },
      cast(sim, rank) {
        sim.dash();
        sim.setCooldownRemaining('R', sim.cooldownRemaining('R') + R_LEAP + R_ARENA); // post-effect
        sim.schedule(R_LEAP, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Cataclysm', 'physical', rDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(rDamage(rank, sheet))}`];
      },
    },
  },
};
