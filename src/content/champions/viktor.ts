/**
 * Viktor — numbers from CommunityDragon game data (reference/kits/Viktor.json, 16.24), mechanics
 * from the League Wiki (V26.22).
 */
import { critFactor, unfollowed } from '../../engine/analytic';
import { attacksPerSecond, simState, type ChampionKit, type Effect, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Viktor';

// Siphon Power
const Q_MISSILE = [60, 75, 90, 105, 120];
const Q_ATTACK = [20, 45, 70, 95, 120];
const Q_CD = [9, 8, 7, 6, 5];
const Q_CAST = 0.25;
const Q_TRAVEL = 0.25; // ~500 units at 2000 units/s
const Q_AUG_SHIELD = 1.6;

// Gravity Field (game data: a stack every 0.5 s, 6 stacks stun for 1.5 s)
const W_CD = [17, 16, 15, 14, 13];
const W_CAST = 0.25;
const W_STUN_AFTER = 2.5; // 6th stack: 5 × 0.5 s after the first
const W_STUN = 1.5;

// Hextech Ray
const E_LASER = [70, 110, 150, 190, 230];
const E_AFTERSHOCK = [20, 50, 80, 110, 140];
const E_CD = [12, 11, 10, 9, 8];
const E_TRAVEL = 0.3; // beam at 1050 units/s
const E_DELAY = 1;

// Arcane Storm
const R_INITIAL = [100, 175, 250];
const R_TICK = [65, 105, 145];
const R_CD = [120, 100, 80];
const R_CAST = 0.25;
const R_MAX_TICKS = 6; // MaxTicks, one per second after the initial burst

const qMissile = (rank: number, s: StatSheet) => rankValue(Q_MISSILE, rank) + 0.4 * s.total.ap;
/** Discharge's bonus on the empowered attack (the attack itself deals 100% AD, as magic damage). */
const qAttackBonus = (rank: number, s: StatSheet) => rankValue(Q_ATTACK, rank) + 0.5 * s.total.ap;
export const qShield = (s: StatSheet, augmented: boolean) => (byLevel(30, 130, s.level) + 0.2 * s.total.ap) * (augmented ? Q_AUG_SHIELD : 1);
const eLaser = (rank: number, s: StatSheet) => rankValue(E_LASER, rank) + 0.5 * s.total.ap;
const eAftershock = (rank: number, s: StatSheet) => rankValue(E_AFTERSHOCK, rank) + 0.8 * s.total.ap;
const rInitial = (rank: number, s: StatSheet) => rankValue(R_INITIAL, rank) + 0.6 * s.total.ap;
const rTick = (rank: number, s: StatSheet) => rankValue(R_TICK, rank) + 0.35 * s.total.ap;

/** Discharge waiting for the next attack (identified by its cast time). */
const qState = simState(() => ({ pending: false, castAt: -1 }));

const rTicksOf = (ctx: AnalyticContext) => Math.max(0, Math.min(R_MAX_TICKS, Math.round(ctx.opt<number>('rTicks'))));
/** Discharges replacing an attack (magic damage, no crit). */
const discharges = (w: AnalyticWindow) => (w.castsBySlot.Q ?? 0) * (1 - unfollowed(w, 'Q'));

const effect: Effect = {
  id: ID,
  name: 'Viktor',
  kind: 'kit',
  analytic: {
    // Discharge turns the attack into magic damage.
    autoAttack: (ctx, w) => {
      const f = w.autos > 0 ? Math.min(1, discharges(w) / w.autos) : 0;
      return { physical: (1 - f) * ctx.sheet.total.ad * critFactor(ctx.sheet), magic: f * ctx.sheet.total.ad };
    },
  },
  options: [
    {
      id: 'augE',
      label: 'Hextech Ray augmented (Aftershock)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Augments come from Hex Fragments (100 each); E is the usual first augment.',
    },
    {
      id: 'augQ',
      label: 'Siphon Power augmented (+60% shield)',
      type: 'boolean',
      default: false,
      affects: ['ehp'],
    },
    {
      id: 'qShield',
      label: 'Siphon Power shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
    {
      id: 'rTicks',
      label: 'Arcane Storm bolts that hit the target (after the initial burst)',
      type: 'number',
      default: R_MAX_TICKS,
      min: 0,
      max: R_MAX_TICKS,
      step: 1,
      affects: ['damage'],
      help: 'The storm follows the champion it first hit for 6.5 s, striking every second.',
    },
  ],
  notes: ['If no attack follows Siphon Power, its Discharge bonus is still counted (as if the attack landed).'],
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(qState);
      if (!s.pending || !h.basic) return;
      s.pending = false;
      // Discharge converts the attack to magic damage; it can't crit (wiki, listed as a bug).
      h.basic.type = 'magic';
      h.basic.canCrit = false;
      h.basic.flat += qAttackBonus(sim.rank('Q'), sim.sheet);
      h.basic.source = 'Q · Discharge';
    },
  },
  defense(ctx) {
    const rank = ctx.rank('Q');
    if (!ctx.opt<boolean>('qShield') || rank <= 0) return undefined;
    const shield = qShield(ctx.sheet, ctx.opt<boolean>('augQ'));
    return { shield, describe: () => [`Siphon Power: ${fmt(shield)} shield`] };
  },
};

export const viktor: ChampionKit = {
  key: 'Viktor',
  effect,
  passive: {
    name: 'Glorious Evolution',
    icon: kitIcon('Viktor', 'P'),
    describe() {
      return ['Every 100 Hex Fragments (20 per champion takedown) augments an ability: see the kit options.'];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['W', 'E', 'Q', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'AA'],
  abilities: {
    // "Deals 60–120 (+40% AP) magic damage and shields Viktor for 30–130 (+20% AP). His next
    // attack deals 20–120 (+100% AD) (+50% AP) magic damage." Augment: shield +60%.
    Q: {
      slot: 'Q',
      name: 'Siphon Power',
      icon: kitIcon('Viktor', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'Q · Siphon Power', magic: qMissile(rank, ctx.sheet) },
          { source: 'Q · Discharge', magic: qAttackBonus(rank, ctx.sheet), basic: true },
        ],
        restore: (_rank, ctx) => [{ type: 'shield', amount: qShield(ctx.sheet, ctx.opt<boolean>('augQ')), inEhp: ctx.opt<boolean>('qShield') }],
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Siphon Power', 'magic', qMissile(rank, sim.sheet)));
          shield(sim, 'Viktor', 'Q', 'Q · Siphon Power', qShield(sim.sheet, sim.opt<boolean>(ID, 'augQ')), { inEhp: sim.opt<boolean>(ID, 'qShield') });
          const s = sim.state(qState);
          const castAt = sim.t;
          s.pending = true;
          s.castAt = castAt;
          sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
            if (!s.pending || s.castAt !== castAt) return;
            s.pending = false;
            if (sim.target.targetable) sim.deal(hit(ID, 'Q', 'Q · Discharge', 'magic', qAttackBonus(rank, sim.sheet), ['basic']));
          });
        });
      },
      describe(rank, sheet) {
        return [
          `Missile: ${fmt(qMissile(rank, sheet))} magic; next attack +${fmt(qAttackBonus(rank, sheet))} (all magic)`,
          `Shield: ${fmt(qShield(sheet, false))} (${fmt(qShield(sheet, true))} augmented)`,
        ];
      },
    },
    // "A field slows enemies inside; after enough time in it they are stunned for 1.5 s."
    W: {
      slot: 'W',
      name: 'Gravity Field',
      icon: kitIcon('Viktor', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: () => ({}), hits: 0, cc: 2, immobilize: 1 },
      cast(sim) {
        sim.schedule(W_CAST, () => sim.applyCC('slow', 1));
        sim.schedule(W_CAST + W_STUN_AFTER, () => {
          if (sim.target.targetable) sim.applyCC('stun', W_STUN);
        });
      },
      describe() {
        return [`Slows, then stuns for ${W_STUN} s after ${W_STUN_AFTER} s in the field (no damage)`];
      },
    },
    // "Fires a beam dealing 70–230 (+50% AP) magic damage. Augment: the path explodes 1 s later
    // for 20–140 (+80% AP) magic damage."
    E: {
      slot: 'E',
      name: 'Hextech Ray',
      icon: kitIcon('Viktor', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'E · Hextech Ray', magic: eLaser(rank, ctx.sheet), aoe: true },
          { source: 'E · Aftershock', magic: ctx.opt<boolean>('augE') ? eAftershock(rank, ctx.sheet) : 0, aoe: true },
        ],
        hits: (_rank, ctx) => (ctx.opt<boolean>('augE') ? 2 : 1),
      },
      cast(sim, rank) {
        sim.schedule(E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Hextech Ray', 'magic', eLaser(rank, sim.sheet), ['ability', 'aoe']));
        });
        if (sim.opt<boolean>(ID, 'augE'))
          sim.schedule(E_TRAVEL + E_DELAY, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'E', 'E · Aftershock', 'magic', eAftershock(rank, sim.sheet), ['ability', 'aoe']));
          });
      },
      describe(rank, sheet) {
        return [`Beam: ${fmt(eLaser(rank, sheet))} magic; Aftershock (augmented): ${fmt(eAftershock(rank, sheet))} magic`];
      },
    },
    // "Initial burst 100–250 (+60% AP) magic damage, then the storm strikes every second for
    // 65–145 (+35% AP) magic damage over 6.5 s."
    R: {
      slot: 'R',
      name: 'Arcane Storm',
      icon: kitIcon('Viktor', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'R · Arcane Storm', magic: rInitial(rank, ctx.sheet), aoe: true },
          { source: 'R · Arcane Storm (bolts)', magic: rTicksOf(ctx) * rTick(rank, ctx.sheet), aoe: true },
        ],
        hits: (_rank, ctx) => 1 + rTicksOf(ctx),
      },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Arcane Storm', 'magic', rInitial(rank, sim.sheet), ['ability', 'aoe']));
        });
        const ticks = Math.max(0, Math.min(R_MAX_TICKS, Math.round(sim.opt<number>(ID, 'rTicks'))));
        for (let i = 1; i <= ticks; i++)
          sim.schedule(R_CAST + i, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'R', 'R · Arcane Storm (bolts)', 'magic', rTick(rank, sim.sheet), ['ability', 'aoe', 'dot']));
          });
      },
      describe(rank, sheet) {
        return [
          `Initial: ${fmt(rInitial(rank, sheet))} magic; then up to ${R_MAX_TICKS} × ${fmt(rTick(rank, sheet))} magic`,
          `Total: ${fmt(rInitial(rank, sheet) + R_MAX_TICKS * rTick(rank, sheet))}`,
        ];
      },
    },
  },
};
