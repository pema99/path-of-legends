/**
 * Taric — numbers from CommunityDragon game data (reference/kits/Taric.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon, shield } from './shared';

const ID = 'kit:Taric';

const BRAVADO_BUFF = 'taric.bravado';
const BRAVADO_ATTACKS = 2;
const BRAVADO_DURATION = 5;
// "Each empowered attack grants 100% total attack speed": modelled as +100% bonus attack speed
// (doubles Taric's attack rate when he has little bonus attack speed, the usual case).
const BRAVADO_AS = 100;
const BRAVADO_ARMOR = 0.15;

const Q_CD = 3;
const Q_CAST = 0.25;
const Q_RECHARGE = 15;

const W_ARMOR = [0.06, 0.07, 0.08, 0.09, 0.1];
const W_SHIELD = [0.07, 0.08, 0.09, 0.1, 0.11];
const W_CD = 15;
const W_CAST = 0.25;

const E_BASE = [90, 130, 170, 210, 250];
const E_CD = [16, 15, 14, 13, 12];
const E_DELAY = 1;
const E_STUN = 1.5;

const R_CD = [180, 150, 120];
const R_CAST = 0.25;

/** Bravado bonus magic damage per empowered attack: 25–93 (game data, by level) + 15% bonus armor. */
export const bravadoDamage = (sheet: StatSheet) => byLevel(25, 93, sheet.level) + BRAVADO_ARMOR * bonus(sheet, 'armor');
/** Bravado cooldown reduction per empowered attack: 1 + haste / (100 + haste) seconds (game data). */
export const bravadoCdr = (sheet: StatSheet) => 1 + sheet.total.abilityHaste / (100 + sheet.total.abilityHaste);
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + 0.5 * sheet.total.ap + 0.5 * bonus(sheet, 'armor');

/** Empowered attacks left and when they expire; Starlight's Touch charges. */
const st = simState((sim) => ({ left: 0, until: -1, charges: Math.max(1, sim.rank('Q')) }));

function empower(sim: SimApi) {
  const s = sim.state(st);
  s.left = s.until >= sim.t && s.left > 0 ? Math.min(BRAVADO_ATTACKS, s.left + 1) : BRAVADO_ATTACKS;
  s.until = sim.t + BRAVADO_DURATION;
  sim.setBuff(BRAVADO_BUFF, [{ stat: 'attackSpeed', op: 'add', value: BRAVADO_AS, kind: 'buff', source: 'Bravado' }], BRAVADO_DURATION);
}

/**
 * Bravado: each cast empowers the next two attacks (5 s). Along a combo: the empowered attacks,
 * and Starlight's Touch charges spent per cast (one per empowered attack, up to its rank).
 */
function bravado(ctx: AnalyticContext, w: AnalyticWindow) {
  const maxCharges = Math.max(1, ctx.rank('Q'));
  if (!w.presses) {
    const emp = Math.min(w.autos, BRAVADO_ATTACKS * w.casts);
    const q = w.castsBySlot.Q ?? 0;
    return { emp, charges: q > 0 ? Math.min(maxCharges, (emp + w.duration / Q_RECHARGE) / q) : 0 };
  }
  let left = 0;
  let until = -1;
  let charges = maxCharges;
  let emp = 0;
  let spent = 0;
  let qs = 0;
  for (const p of w.presses) {
    if (p.a === 'AA') {
      if (left > 0 && p.t <= until) {
        emp++;
        left--;
        until = p.t + BRAVADO_DURATION;
        charges = Math.min(maxCharges, charges + 1);
      }
      continue;
    }
    if (p.a === 'Q') {
      spent += charges;
      charges = 0;
      qs++;
    }
    left = until >= p.t && left > 0 ? Math.min(BRAVADO_ATTACKS, left + 1) : BRAVADO_ATTACKS;
    until = p.t + BRAVADO_DURATION;
  }
  return { emp, charges: qs ? spent / qs : 0 };
}
/** Basic ability casts per second at their cooldowns (before Bravado's reduction). */
const baseCasts = (ctx: AnalyticContext) => {
  const haste = 100 / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);
  const e = ctx.rank('E') > 0 ? 1 / (rankValue(E_CD, ctx.rank('E')) * haste) : 0;
  const w = ctx.rank('W') > 0 ? 1 / (W_CD * haste) : 0;
  const q = ctx.rank('Q') > 0 ? 1 / (Q_CD * haste) : 0;
  return e + w + q;
};

const effect: Effect = {
  id: ID,
  name: 'Taric',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · Bravado', magic: bravado(ctx, w).emp * bravadoDamage(ctx.sheet), onHit: true }],
    stats: (ctx, w) => {
      // Recast before its two attacks are spent, it stays up.
      const lasts = Math.min(BRAVADO_DURATION, BRAVADO_ATTACKS / attacksPerSecond(ctx.sheet));
      const up = w.fresh ? uptime(w.casts, w, lasts) : Math.min(1, (w.casts * lasts) / Math.max(1e-9, w.duration));
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * BRAVADO_AS, kind: 'buff', source: 'Bravado' }] : [];
    },
    // Each empowered attack takes time off basic cooldowns: two per cast, as many as the attacks allow.
    cooldownRate: (ctx, slot) => {
      if (slot === 'R') return 1;
      const cdr = bravadoCdr(ctx.sheet);
      const c = baseCasts(ctx);
      const aps = attacksPerSecond(ctx.sheet);
      const r = 2 * cdr * c < 0.9 ? 1 / (1 - 2 * cdr * c) : 10;
      return Math.min(r, 1 + cdr * aps);
    },
  },
  options: [
    {
      id: 'bastionShield',
      label: 'Bastion (W) shield on Taric in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: 'Casting Bastion shields Taric for 7–11% of his max health for 2.5 s.',
    },
  ],
  notes: ["Bravado's attack speed is +100% bonus attack speed (in game: 100% of Taric's total)."],
  modifiers(ctx) {
    const rank = ctx.rank('W');
    if (rank <= 0) return [];
    // Bastion passive: bonus armor equal to 6–10% of Taric's armor.
    return [{ stat: 'armor', op: 'mul', value: 1 + rankValue(W_ARMOR, rank), kind: 'kit', source: 'Bastion' }];
  },
  hooks: {
    onCast(sim) {
      empower(sim);
    },
    onAttack(sim, h) {
      const s = sim.state(st);
      if (!h.basic || s.left <= 0 || s.until < sim.t) return;
      h.addOnHit(hit(ID, 'P', 'Passive · Bravado', 'magic', bravadoDamage(sim.sheet), ['onHit']));
      const cdr = bravadoCdr(sim.sheet);
      for (const slot of ['Q', 'W', 'E'] as const) sim.setCooldownRemaining(slot, Math.max(0, sim.cooldownRemaining(slot) - cdr));
      s.charges = Math.min(Math.max(1, sim.rank('Q')), s.charges + 1);
      s.left--;
      if (s.left > 0) {
        // The first empowered attack refreshes the duration.
        s.until = sim.t + BRAVADO_DURATION;
        sim.setBuff(BRAVADO_BUFF, [{ stat: 'attackSpeed', op: 'add', value: BRAVADO_AS, kind: 'buff', source: 'Bravado' }], BRAVADO_DURATION);
      } else sim.clearBuff(BRAVADO_BUFF);
    },
    periodic: {
      interval: Q_RECHARGE,
      fn(sim) {
        const s = sim.state(st);
        s.charges = Math.min(Math.max(1, sim.rank('Q')), s.charges + 1);
      },
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (rank <= 0 || !ctx.opt<boolean>('bastionShield')) return undefined;
    const shield = rankValue(W_SHIELD, rank) * ctx.sheet.total.health;
    return { shield, describe: () => [`Bastion: ${fmt(shield)} shield`] };
  },
};

export const taric: ChampionKit = {
  key: 'Taric',
  effect,
  passive: {
    name: 'Bravado',
    icon: kitIcon('Taric', 'P'),
    describe(sheet) {
      return [
        `After a spell, the next 2 attacks within 5 s gain attack speed and deal +${fmt(bravadoDamage(sheet))} magic`,
        `Each reduces basic ability cooldowns by ${fmt(bravadoCdr(sheet), 2)} s`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['E', 'AA', 'AA', 'W', 'AA', 'AA', 'Q', 'AA', 'AA'],
  defaultPriority: ['E', 'W', 'Q', 'AA'],
  abilities: {
    // "Heals nearby allies for 25 (+15% AP) (+1% max health) per charge. 1–5 charges; one every
    // 15 s, and each Bravado attack grants one." No damage; casting it triggers Bravado.
    Q: {
      slot: 'Q',
      name: "Starlight's Touch",
      icon: kitIcon('Taric', 'Q'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (_rank, ctx, w) => {
          const amount = bravado(ctx, w).charges * (25 + 0.15 * ctx.sheet.total.ap + 0.01 * ctx.sheet.total.health);
          return [
            { type: 'heal', amount },
            { type: 'heal', amount, ally: true },
          ];
        },
      },
      canCast: (sim) => sim.state(st).charges > 0,
      cast(sim) {
        const s = sim.state(st);
        const amount = s.charges * (25 + 0.15 * sim.sheet.total.ap + 0.01 * sim.sheet.total.health);
        s.charges = 0;
        heal(sim, 'Taric', 'Q', "Q · Starlight's Touch", amount);
        heal(sim, 'Taric', 'Q', "Q · Starlight's Touch", amount, { ally: true });
      },
      describe(rank, sheet) {
        return [`Heals Taric and an ally ${fmt(25 + 0.15 * sheet.total.ap + 0.01 * sheet.total.health)} per charge; up to ${rank} charges. Triggers Bravado.`];
      },
    },
    // "Passive: bonus armor equal to 6–10% of Taric's armor. Active: shields Taric and the bound
    // ally for 7–11% of their max health for 2.5 s." Casting it triggers Bravado.
    W: {
      slot: 'W',
      name: 'Bastion',
      icon: kitIcon('Taric', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => W_CAST,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [
          { type: 'shield', amount: rankValue(W_SHIELD, rank) * ctx.sheet.total.health, inEhp: ctx.opt<boolean>('bastionShield') },
          { type: 'shield', amount: rankValue(W_SHIELD, rank) * ctx.sheet.total.health, ally: true },
        ],
      },
      cast(sim, rank) {
        const amount = rankValue(W_SHIELD, rank) * sim.sheet.total.health;
        shield(sim, 'Taric', 'W', 'W · Bastion', amount, { inEhp: sim.opt<boolean>(ID, 'bastionShield') });
        shield(sim, 'Taric', 'W', 'W · Bastion', amount, { ally: true });
      },
      describe(rank, sheet) {
        return [
          `Passive: +${fmt(rankValue(W_ARMOR, rank) * 100)}% armor; shield ${fmt(rankValue(W_SHIELD, rank) * sheet.total.health)}. Triggers Bravado.`,
        ];
      },
    },
    // "After 1 s, a beam deals 90–250 (+50% AP) (+50% bonus armor) magic damage and stuns for 1.5 s."
    // Taric can move and attack during the windup.
    E: {
      slot: 'E',
      name: 'Dazzle',
      icon: kitIcon('Taric', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(E_DELAY, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Dazzle', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('stun', E_STUN);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))} after 1 s; stuns for 1.5 s`];
      },
    },
    // "After 2.5 s, Taric and nearby allies become invulnerable for 2.5 s." Triggers Bravado.
    R: {
      slot: 'R',
      name: 'Cosmic Radiance',
      icon: kitIcon('Taric', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: () => ({}), hits: 0 },
      cast() {},
      describe() {
        return ['Invulnerability for 2.5 s after a 2.5 s delay (not part of eHP). Triggers Bravado.'];
      },
    },
  },
};
