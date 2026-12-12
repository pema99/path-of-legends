/**
 * Galio — numbers from CommunityDragon game data (reference/kits/Galio.json, 16.24),
 * mechanics from the League Wiki.
 */
import { critFactor, procs } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Galio';

// Colossal Smash
const P_CD = 5; // static
const P_REFUND = 3; // per ability cast that hits a champion

const Q_BASE = [70, 105, 140, 175, 210];
const Q_AP = 0.7;
const Q_CD = [11, 10, 9, 8, 7];
const Q_CAST = 0.25;
const Q_TRAVEL = 0.45; // windblasts arc ~600 units at 1400 speed
const Q_TICK_PCT = 0.02; // + 1% per 100 AP, of max health, every 0.5 s for 2 s
const Q_TICKS = 4;

const W_SHIELD = [0.08, 0.11, 0.14, 0.17, 0.2]; // magic shield, % max health
// Magic; physical is half (game data PhysicalDRPercent 0.5). The wiki lists physical AP scaling
// as 1.5% per 100 AP rather than half of 4%; game data is used.
const W_DR = [0.25, 0.3, 0.35, 0.4, 0.45];
const W_MIN = [20, 30, 40, 50, 60]; // + 30% AP; up to 3× after 1.25 s of charging
const W_CD = [18, 17, 16, 15, 14];
const W_FULL_CHARGE = 1.25;
const W_RELEASE_LOCK = 0.4;

const E_BASE = [100, 135, 170, 205, 240];
const E_CD = [11, 10, 9, 8, 7];
const E_CAST = 0.4;
const E_DASH = 0.25; // ~550 units at 2300 speed

const R_BASE = [150, 250, 350];
const R_CD = [180, 160, 140];
const R_CHANNEL = 2.75;

/** Colossal Smash: 15–115 (by level) + 100% AD + 40% AP + 60% bonus MR, magic, replacing the attack's damage. */
export const smashDamage = (sheet: StatSheet) =>
  byLevel(15, 115, sheet.level) + sheet.total.ad + 0.4 * sheet.total.ap + 0.6 * bonus(sheet, 'mr');

const qBlast = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
const qTickPct = (sheet: StatSheet) => Q_TICK_PCT + 0.01 * (sheet.total.ap / 100);
const wMin = (rank: number, sheet: StatSheet) => rankValue(W_MIN, rank) + 0.3 * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + 0.7 * sheet.total.ap + bonus(sheet, 'mr');

/** Magic damage reduction while channeling Shield of Durand (game data: physical is half). */
export function durandReduction(rank: number, sheet: StatSheet) {
  return rankValue(W_DR, rank) + 0.0004 * sheet.total.ap + 0.0008 * bonus(sheet, 'mr') + 0.0001 * bonus(sheet, 'health');
}

const smashState = simState(() => ({ readyAt: 0 }));

/** An ability hit a champion: Colossal Smash's cooldown is 3 s shorter (once per cast). */
function smashRefund(sim: SimApi) {
  const s = sim.state(smashState);
  s.readyAt = Math.max(sim.t, s.readyAt - P_REFUND);
}

/** Colossal Smash: every 5 s, 3 s sooner per ability hit (about half of it used: it can't go below ready). */
const smashes = (w: AnalyticWindow) => {
  const rate = w.casts / Math.max(1e-9, w.duration);
  return procs(w.autos, w, P_CD / (1 + 0.5 * P_REFUND * rate));
};
const wCharge = (ctx: AnalyticContext) => Math.min(W_FULL_CHARGE, Math.max(0, Number(ctx.opt<string>('wCharge'))));
const wShieldOf = (ctx: AnalyticContext) => rankValue(W_SHIELD, Math.max(1, ctx.rank('W'))) * ctx.sheet.total.health;

const effect: Effect = {
  id: ID,
  name: 'Galio',
  kind: 'kit',
  analytic: {
    // Smash attacks replace an attack's damage with magic damage.
    autoAttack: (ctx, w) => {
      const n = w.autos > 0 ? smashes(w) / w.autos : 0;
      return { physical: (1 - n) * ctx.sheet.total.ad * critFactor(ctx.sheet), magic: n * smashDamage(ctx.sheet) };
    },
    restore: (ctx, w) => (ctx.rank('W') > 0 && w.fresh ? [{ type: 'shield', source: 'W · Shield of Durand (passive)', amount: wShieldOf(ctx), inEhp: ctx.opt<boolean>('wShield') }] : []),
  },
  options: [
    {
      id: 'tornadoTicks',
      label: 'Winds of War tornado ticks on the target (of 4)',
      type: 'number',
      default: 2,
      min: 0,
      max: Q_TICKS,
      step: 1,
      affects: ['damage'],
      help: 'The tornado lasts 2 s and hits every 0.5 s for 2% (+1% per 100 AP) max health; targets often walk out.',
    },
    {
      id: 'wCharge',
      label: 'Shield of Durand charge time',
      type: 'select',
      default: '1.25',
      choices: [
        { value: '0', label: 'Instant release (min damage, 0.5 s taunt)' },
        { value: '0.6', label: 'Half charge (0.6 s)' },
        { value: '1.25', label: 'Full charge (1.25 s: 3× damage, 1.5 s taunt)' },
      ],
      affects: ['damage'],
    },
    {
      id: 'wShield',
      label: 'Shield of Durand passive magic shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
    {
      id: 'wReduction',
      label: 'Shield of Durand channel damage reduction in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: 'While channeling and 2 s after: magic damage reduced by the full amount, physical by half.',
    },
  ],
  notes: [
    'Colossal Smash can’t crit here and its 40% attack speed bonus is ignored.',
    'Shield of Durand is one press: charge for the chosen time, then release.',
  ],
  hooks: {
    init(sim) {
      const rank = sim.rank('W');
      if (rank > 0) shield(sim, 'Galio', 'W', 'W · Shield of Durand (passive)', rankValue(W_SHIELD, rank) * sim.sheet.total.health, { inEhp: sim.opt<boolean>(ID, 'wShield') });
    },
    onAttack(sim, h) {
      const s = sim.state(smashState);
      if (!h.basic || sim.t + 1e-9 < s.readyAt) return;
      s.readyAt = sim.t + P_CD;
      // The empowered attack deals magic damage in an area instead of its physical damage.
      h.basic.type = 'magic';
      h.basic.multiplier = 0;
      h.basic.canCrit = false;
      h.basic.flat = smashDamage(sim.sheet);
      h.basic.source = 'P · Colossal Smash';
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (rank <= 0) return undefined;
    const shield = ctx.opt<boolean>('wShield') ? rankValue(W_SHIELD, rank) * ctx.sheet.total.health : 0;
    const dr = ctx.opt<boolean>('wReduction') ? durandReduction(rank, ctx.sheet) : 0;
    if (!shield && !dr) return undefined;
    return {
      magicShield: shield,
      reduction: dr ? { magic: dr, physical: dr / 2 } : undefined,
      describe: () => [
        ...(shield ? [`Shield of Durand: ${fmt(shield)} magic shield`] : []),
        ...(dr ? [`Channel: ${fmt(dr * 100, 1)}% magic / ${fmt(dr * 50, 1)}% physical damage reduction`] : []),
      ],
    };
  },
};

export const galio: ChampionKit = {
  key: 'Galio',
  effect,
  passive: {
    name: 'Colossal Smash',
    icon: kitIcon('Galio', 'P'),
    describe(sheet) {
      return [
        `Every 5 s, the next attack deals ${fmt(smashDamage(sheet))} magic damage in an area`,
        'Ability hits on champions reduce the cooldown by 3 s.',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // Fly in, punch, windblast, smash, taunt.
  defaultCombo: ['R', 'E', 'Q', 'AA', 'W', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Two windblasts deal 70–210 (+70% AP) magic damage and converge into a tornado that deals
    // 2% (+1% per 100 AP) of the target's max health every 0.5 s for 2 s."
    Q: {
      slot: 'Q',
      name: 'Winds of War',
      icon: kitIcon('Galio', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'Q · Winds of War', magic: qBlast(rank, ctx.sheet) },
          { source: 'Q · Tornado', magic: Math.min(Q_TICKS, Math.max(0, Math.round(ctx.opt<number>('tornadoTicks')))) * qTickPct(ctx.sheet) * ctx.target.maxHealth },
        ],
        aoe: true,
        hits: 1 + Q_TICKS,
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Winds of War', 'magic', qBlast(rank, sim.sheet), ['ability', 'aoe']));
          smashRefund(sim);
          const ticks = Math.min(Q_TICKS, Math.max(0, Math.round(sim.opt<number>(ID, 'tornadoTicks'))));
          for (let i = 1; i <= ticks; i++)
            sim.schedule(0.5 * i, () => {
              if (!sim.target.targetable) return;
              const raw = qTickPct(sim.sheet) * sim.target.maxHp;
              sim.deal(hit(ID, 'Q', 'Q · Tornado', 'magic', raw, ['ability', 'aoe', 'dot']));
            });
        });
      },
      describe(rank, sheet, target) {
        const pct = qTickPct(sheet);
        return [
          `Windblast: ${fmt(qBlast(rank, sheet))} magic`,
          `Tornado: ${fmt(pct * 100, 2)}% max health per tick (${fmt(pct * target.maxHealth)}), 4 ticks`,
        ];
      },
    },
    // "Passive: magic shield of 8–20% max health. Channel up to 2 s, reducing magic damage taken by
    // 25–45% (+4% per 100 AP, +8% per 100 bonus MR, +1% per 100 bonus health), physical by half;
    // release: 20–60 (+30% AP) magic damage, up to 3× after 1.25 s, and a 0.5–1.5 s taunt."
    W: {
      slot: 'W',
      name: 'Shield of Durand',
      icon: kitIcon('Galio', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: (_rank, _sheet, sim) => (sim ? Number(sim.opt<string>(ID, 'wCharge')) : W_FULL_CHARGE) + W_RELEASE_LOCK,
      analytic: {
        damage: (rank, ctx) => ({ magic: wMin(rank, ctx.sheet) * (1 + (2 * wCharge(ctx)) / W_FULL_CHARGE) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
        lockout: (_rank, ctx) => wCharge(ctx) + W_RELEASE_LOCK,
      },
      cast(sim, rank) {
        const charge = Math.min(W_FULL_CHARGE, Math.max(0, Number(sim.opt<string>(ID, 'wCharge'))));
        const f = charge / W_FULL_CHARGE;
        sim.schedule(charge, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Shield of Durand', 'magic', wMin(rank, sim.sheet) * (1 + 2 * f), ['ability', 'aoe']));
          smashRefund(sim);
          sim.applyCC('taunt', 0.5 + f);
        });
      },
      describe(rank, sheet) {
        const d = wMin(rank, sheet);
        return [
          `Magic shield: ${fmt(rankValue(W_SHIELD, rank) * sheet.total.health)}`,
          `Damage reduction: ${fmt(durandReduction(rank, sheet) * 100, 1)}% magic, half vs physical`,
          `Release: ${fmt(d)}–${fmt(3 * d)} magic by charge time`,
        ];
      },
    },
    // "Galio steps back (0.4 s) and dashes, dealing 100–240 (+100% AP) magic damage and knocking up
    // the first champion hit for 0.75 s."
    E: {
      slot: 'E',
      name: 'Justice Punch',
      icon: kitIcon('Galio', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST + E_DASH,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), cc: 1, immobilize: 1, dash: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => sim.dash());
        sim.schedule(E_CAST + E_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Justice Punch', 'magic', eDamage(rank, sim.sheet)));
          smashRefund(sim);
          sim.applyCC('knockup', 0.75);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}`];
      },
    },
    // "After a 2.75 s channel, Galio lands, dealing 150/250/350 (+70% AP) (+100% bonus MR) magic
    // damage and knocking enemies back."
    R: {
      slot: 'R',
      name: 'Hero’s Entrance',
      icon: kitIcon('Galio', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CHANNEL,
      analytic: {
        damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
        dash: 1,
        restore: (_rank, ctx) =>
          ctx.rank('W') > 0
            ? [
                { type: 'shield', source: "R · Hero's Entrance", amount: wShieldOf(ctx), inEhp: ctx.opt<boolean>('wShield') },
                { type: 'shield', source: "R · Hero's Entrance", amount: wShieldOf(ctx), ally: true },
              ]
            : [],
      },
      cast(sim, rank) {
        const wRank = sim.rank('W');
        if (wRank > 0) {
          const s = rankValue(W_SHIELD, wRank) * sim.sheet.total.health;
          shield(sim, 'Galio', 'R', "R · Hero's Entrance", s, { inEhp: sim.opt<boolean>(ID, 'wShield') });
          shield(sim, 'Galio', 'R', "R · Hero's Entrance", s, { ally: true });
        }
        sim.schedule(R_CHANNEL, () => {
          sim.dash();
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Hero’s Entrance', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          smashRefund(sim);
          sim.applyCC('knockup', 0.75);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage on landing: ${fmt(rDamage(rank, sheet))}`];
      },
    },
  },
};
