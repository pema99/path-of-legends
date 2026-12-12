/**
 * Ziggs — values from CommunityDragon ziggs.bin.json (reference/kits/Ziggs.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Ziggs/*).
 */
import { simState, type ChampionKit, type Effect, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Ziggs';

const P_CD = 12; // static, starts on attack
const P_AP = 0.5;
const Q_BASE = [80, 130, 180, 230, 280];
const Q_AP = [0.6, 0.65, 0.7, 0.75, 0.8];
const Q_CD = [6, 5.5, 5, 4.5, 4];
const Q_DELAY = 0.75; // 0.25 s cast + flight to the first bounce (1700 speed)
const W_BASE = [70, 115, 160, 205, 250];
const W_AP = 0.5;
const W_CD = [20, 18, 16, 14, 12];
const W_DELAY = 0.75; // 0.25 s cast + flight (1750 speed), detonated on landing
const E_BASE = [30, 70, 110, 150, 190];
const E_AP = [0.25, 0.3, 0.35, 0.4, 0.45];
const E_CD = 16;
const E_SUBSEQUENT = 0.4;
const E_FIRST = 0.75; // 0.25 s cast + mines spreading and arming (0.5 s)
const E_SPACING = 0.25;
const R_BASE = [300, 500, 700];
const R_AP = 1;
const R_OUTER = 0.65;
const R_CD = [120, 95, 70];
const R_CAST = 0.375;
const R_LAND = 1.617; // from the start of the cast, within ~2700 units
const CAST = 0.25;

/** Short Fuse: 20 at level 1, +4 per level to 6, +8 per level to 12, +12 per level to 18. */
export function shortFuseBase(level: number) {
  const l = Math.min(18, Math.max(1, level));
  return 16 + 4 * Math.min(l, 6) + 8 * Math.max(0, Math.min(l, 12) - 6) + 12 * Math.max(0, l - 12);
}
const shortFuse = (s: StatSheet) => shortFuseBase(s.level) + P_AP * s.total.ap;
/** Seconds cut from Short Fuse's cooldown per ability cast: 4 / 5 / 6 at levels 1 / 7 / 13. */
const fuseCdr = (level: number) => (level >= 13 ? 6 : level >= 7 ? 5 : 4);

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + rankValue(Q_AP, rank) * s.total.ap;
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + W_AP * s.total.ap;
const eMine = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + rankValue(E_AP, rank) * s.total.ap;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_AP * s.total.ap;

const fuse = simState(() => ({ readyAt: 0 }));

const minesOf = (ctx: AnalyticContext) => Math.max(1, Math.round(ctx.opt<number>('eMines')));
/** Short Fuse: an attack every 12 s, each cast taking 4–6 s off. Followed along a combo. */
function fuses(ctx: AnalyticContext, w: AnalyticWindow) {
  const cut = fuseCdr(ctx.level);
  if (!w.presses) {
    const c = w.casts / Math.max(1e-9, w.duration);
    return Math.min(w.autos, w.duration / (P_CD / (1 + cut * c)));
  }
  let ready = 0;
  let n = 0;
  for (const p of w.presses)
    if (p.a === 'AA') {
      if (p.t >= ready) {
        n++;
        ready = p.t + P_CD;
      }
    } else if (ready > p.t) ready = Math.max(p.t, ready - cut);
  return n;
}

const effect: Effect = {
  id: ID,
  name: 'Ziggs',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'P · Short Fuse', magic: fuses(ctx, w) * shortFuse(ctx.sheet), onHit: true }],
  },
  options: [
    {
      id: 'eMines',
      label: 'Hexplosive Minefield: mines that hit the target',
      type: 'number',
      default: 2,
      min: 1,
      max: 11,
      step: 1,
      affects: ['damage'],
      help: 'The first mine deals full damage, each later one 40%.',
    },
    {
      id: 'rEpicenter',
      label: 'Mega Inferno Bomb hits with its epicenter',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Outside the 250-radius epicenter it deals 65% damage.',
    },
  ],
  notes: ['Satchel Charge is detonated as soon as it lands.', 'Mega Inferno Bomb is thrown within 2700 units (lands 1.6 s after the cast starts).'],
  hooks: {
    onCast(sim) {
      const s = sim.state(fuse);
      if (s.readyAt > sim.t) s.readyAt = Math.max(sim.t, s.readyAt - fuseCdr(sim.level));
    },
    onAttack(sim, h) {
      const s = sim.state(fuse);
      if (!h.basic || sim.t < s.readyAt) return;
      s.readyAt = sim.t + P_CD;
      h.addOnHit(hit(ID, 'P', 'P · Short Fuse', 'magic', shortFuse(sim.sheet), ['onHit']));
    },
  },
};

export const ziggs: ChampionKit = {
  key: 'Ziggs',
  effect,
  passive: {
    name: 'Short Fuse',
    icon: kitIcon('Ziggs', 'P'),
    describe(sheet) {
      return [
        `Every ${P_CD} s, next attack: +${fmt(shortFuse(sheet))} magic damage`,
        `Cooldown reduced by ${fuseCdr(sheet.level)} s whenever Ziggs casts an ability`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'Q', 'AA', 'W', 'R', 'Q', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // Bouncing Bomb: "throws a bouncing bomb that explodes for 80–280 (+60–80% AP) magic damage."
    Q: {
      slot: 'Q',
      name: 'Bouncing Bomb',
      icon: kitIcon('Ziggs', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(Q_DELAY, () => {
          if (sim.target.targetable) sim.deal(hit(ID, 'Q', 'Q · Bouncing Bomb', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // Satchel Charge: "the charge explodes (recast or after 4 s) for 70–250 (+50% AP) magic damage,
    // knocking enemies back over 0.5 s."
    W: {
      slot: 'W',
      name: 'Satchel Charge',
      icon: kitIcon('Ziggs', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => CAST,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(W_DELAY, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Satchel Charge', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('knockup', 0.5);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}, knockback`];
      },
    },
    // Hexplosive Minefield: "11 mines, each dealing 30–190 (+25–45% AP) magic damage and slowing;
    // an enemy takes 40% damage from subsequent mines."
    E: {
      slot: 'E',
      name: 'Hexplosive Minefield',
      icon: kitIcon('Ziggs', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: eMine(rank, ctx.sheet) * (1 + E_SUBSEQUENT * (minesOf(ctx) - 1)) }),
        aoe: true,
        hits: (_rank, ctx) => minesOf(ctx),
        cc: 1,
      },
      cast(sim, rank) {
        const mines = Math.max(1, Math.round(sim.opt<number>(ID, 'eMines')));
        for (let i = 0; i < mines; i++)
          sim.schedule(E_FIRST + i * E_SPACING, () => {
            if (!sim.target.targetable) return;
            const raw = eMine(rank, sim.sheet) * (i === 0 ? 1 : E_SUBSEQUENT);
            sim.deal(hit(ID, 'E', 'E · Hexplosive Minefield', 'magic', raw, ['ability', 'aoe']));
            sim.applyCC('slow', 1.5);
          });
      },
      describe(rank, sheet) {
        const m = eMine(rank, sheet);
        return [`Magic damage: ${fmt(m)} first mine, ${fmt(m * E_SUBSEQUENT)} each further mine`];
      },
    },
    // Mega Inferno Bomb: "deals 300/500/700 (+100% AP) magic damage at the epicenter, 65% outside it."
    R: {
      slot: 'R',
      name: 'Mega Inferno Bomb',
      icon: kitIcon('Ziggs', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) * (ctx.opt<boolean>('rEpicenter') ? 1 : R_OUTER) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(R_LAND, () => {
          if (!sim.target.targetable) return;
          const mult = sim.opt<boolean>(ID, 'rEpicenter') ? 1 : R_OUTER;
          sim.deal(hit(ID, 'R', 'R · Mega Inferno Bomb', 'magic', rDamage(rank, sim.sheet) * mult, ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))} epicenter, ${fmt(rDamage(rank, sheet) * R_OUTER)} outside`];
      },
    },
  },
};
