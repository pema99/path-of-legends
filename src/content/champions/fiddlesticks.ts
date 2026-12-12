/**
 * Fiddlesticks — numbers from CommunityDragon game data (reference/kits/Fiddlesticks.json, 16.24),
 * mechanics from the League Wiki.
 */
import { simState, type ChampionKit, type DamageInstance, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Fiddlesticks';

const Q_PCT = [0.04, 0.045, 0.05, 0.055, 0.06]; // of current health
const Q_PCT_AP = 0.0003; // +3% per 100 AP
const Q_MIN = [40, 60, 80, 100, 120];
const Q_FEAR = [1.2, 1.4, 1.6, 1.8, 2];
const Q_CD = [15, 14.5, 14, 13.5, 13];
const Q_CAST = 0.35; // wiki (game data gives no cast time for the spell itself)
const FEAR_DEBUFF = 'fiddlesticks.feared';

const W_DPS = [60, 90, 120, 150, 180];
const W_DPS_AP = 0.45;
const W_MISSING = [0.12, 0.145, 0.17, 0.195, 0.22];
const W_CD = [10, 9.5, 9, 8.5, 8];
const W_CAST = 0.25;
const W_TICK = 0.25;
const W_TICKS = 8; // 2 s drain
const W_REFUND = 0.6; // of the remaining cooldown when the channel completes

const E_BASE = [70, 105, 140, 175, 210];
const E_AP = 0.5;
const E_CD = [10, 9, 8, 7, 6];
const E_CAST = 0.4;

const R_DPS = [150, 250, 350];
const R_AP = 0.5;
const R_CD = [140, 110, 80];
const R_CHANNEL = 1.5;
const R_TICK = 0.25;
const R_DURATION = 5;

/** Terrify: % current health, at least the minimum; both doubled on a recently feared target. */
const qPct = (rank: number, s: StatSheet) => rankValue(Q_PCT, rank) + Q_PCT_AP * s.total.ap;
export const qDamage = (rank: number, s: StatSheet, currentHp: number, doubled: boolean) =>
  (doubled ? 2 : 1) * Math.max(rankValue(Q_MIN, rank), qPct(rank, s) * currentHp);
const wTick = (rank: number, s: StatSheet) => (rankValue(W_DPS, rank) + W_DPS_AP * s.total.ap) * W_TICK;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_AP * s.total.ap;
const rTick = (rank: number, s: StatSheet) => (rankValue(R_DPS, rank) + R_AP * s.total.ap) * R_TICK;

/** Dread: unseen at the start of the fight, the next damaging ability fears. */
const st = simState((sim) => ({ dread: sim.opt<boolean>(ID, 'unseen') }));

function fear(sim: SimApi, duration: number) {
  sim.target.setDebuff(FEAR_DEBUFF, duration);
  sim.applyCC('fear', duration);
}

/** A Fiddlesticks ability damaging the target: the first one consumes Dread and fears. */
function abilityHit(sim: SimApi, inst: DamageInstance) {
  const final = sim.deal(inst);
  if (inst.source === 'W · Bountiful Harvest')
    heal(sim, 'Fiddlesticks', 'W', 'W · Bountiful Harvest', [0.25, 0.325, 0.4, 0.475, 0.55][sim.rank('W') - 1] * final);
  const s = sim.state(st);
  const qRank = sim.rank('Q');
  if (s.dread && qRank > 0) {
    s.dread = false;
    fear(sim, rankValue(Q_FEAR, qRank));
  }
}

const rTicksOf = (ctx: AnalyticContext) => Math.round(Math.max(0, Math.min(R_DURATION, ctx.opt<number>('rSeconds'))) / R_TICK);
/** A combo opening unseen fears with its first hit, so a Terrify after it lands on a feared target. */
const qDoubled = (ctx: AnalyticContext, w: AnalyticWindow) => {
  if (!w.fresh || !ctx.opt<boolean>('unseen') || !w.castTimes?.Q?.length) return 0;
  const q = w.castTimes.Q[0];
  return (['W', 'E', 'R'] as const).some((k) => (w.castTimes?.[k] ?? []).some((t) => t < q)) ? 1 : 0;
};
const wMissing = (rank: number, ctx: AnalyticContext) => rankValue(W_MISSING, rank) * Math.max(0, 1 - ctx.targetHpEnd) * ctx.target.maxHealth;

const effect: Effect = {
  id: ID,
  name: 'Fiddlesticks',
  kind: 'kit',
  analytic: {},
  options: [
    {
      id: 'unseen',
      label: 'Fight starts unseen (first damaging ability fears)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Terrify passive: from fog or effigy, the next damaging ability fears, so Terrify right after deals double damage.',
    },
    {
      id: 'rSeconds',
      label: 'Seconds the target stays in Crowstorm',
      type: 'number',
      default: 3,
      min: 0,
      max: R_DURATION,
      step: 0.25,
      affects: ['damage'],
      help: 'Crows circle for 5 s; targets usually walk out sooner.',
    },
  ],
  notes: [
    'Terrify deals double damage only while the target is still feared ("recently feared" in game).',
    'Bountiful Harvest always completes its 2 s drain; attacks are blocked during it, abilities are not.',
  ],
};

export const fiddlesticks: ChampionKit = {
  key: 'Fiddlesticks',
  effect,
  passive: {
    name: 'A Harmless Scarecrow',
    icon: kitIcon('Fiddlesticks', 'P'),
    describe() {
      return ['Fiddlesticks can disguise himself as a Scarecrow Effigy (no combat effect).'];
    },
  },
  defaultMaxOrder: ['W', 'E', 'Q'],
  defaultCombo: ['R', 'Q', 'E', 'W'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "A crow deals 4–6% (+3% per 100 AP) of the target's current health as magic damage (minimum
    // 40–120) and fears for 1.2–2 s. Against a recently feared target, damage and minimum are doubled.
    // Passive: while unseen, the next damaging ability also fears."
    Q: {
      slot: 'Q',
      name: 'Terrify',
      icon: kitIcon('Fiddlesticks', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx, w) => ({ magic: qDamage(rank, ctx.sheet, ctx.targetHp * ctx.target.maxHealth, false) * (1 + qDoubled(ctx, w)) }),
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          const doubled = sim.target.hasDebuff(FEAR_DEBUFF);
          const raw = qDamage(rank, sim.sheet, sim.target.hp, doubled);
          sim.deal(hit(ID, 'Q', doubled ? 'Q · Terrify (feared)' : 'Q · Terrify', 'magic', raw));
          sim.state(st).dread = false;
          fear(sim, rankValue(Q_FEAR, rank));
        });
      },
      describe(rank, sheet) {
        const pct = qPct(rank, sheet) * 100;
        return [
          `Magic damage: ${fmt(pct, 2)}% current health (min ${fmt(rankValue(Q_MIN, rank))}); fear ${fmt(rankValue(Q_FEAR, rank), 1)} s`,
          `On a feared target: ${fmt(2 * pct, 2)}% current health (min ${fmt(2 * rankValue(Q_MIN, rank))})`,
        ];
      },
    },
    // "Fiddlesticks drains nearby enemies for 2 s, dealing 60–180 (+45% AP) magic damage per second
    // every 0.25 s. The last tick also deals 12–22% of missing health. Completing the channel refunds
    // 60% of the cooldown."
    W: {
      slot: 'W',
      name: 'Bountiful Harvest',
      icon: kitIcon('Fiddlesticks', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: W_TICKS * wTick(rank, ctx.sheet) + wMissing(rank, ctx) }),
        hits: W_TICKS,
        aoe: true,
        lockout: () => W_CAST + W_TICKS * W_TICK,
        // Completing the drain refunds 60% of the remaining cooldown.
        period: (_rank, _ctx, cd) => W_CAST + W_TICKS * W_TICK + (1 - W_REFUND) * Math.max(0, cd - W_CAST - W_TICKS * W_TICK),
        restore: (rank, ctx) => [
          { type: 'heal', amount: [0.25, 0.325, 0.4, 0.475, 0.55][rank - 1] * (W_TICKS * wTick(rank, ctx.sheet) + wMissing(rank, ctx)) * ctx.mult('magic') },
        ],
      },
      cast(sim, rank) {
        sim.blockAttacks(W_CAST + W_TICKS * W_TICK);
        for (let i = 1; i <= W_TICKS; i++)
          sim.schedule(W_CAST + i * W_TICK, () => {
            if (!sim.target.targetable) return;
            let raw = wTick(rank, sim.sheet);
            if (i === W_TICKS) raw += rankValue(W_MISSING, rank) * Math.max(0, sim.target.maxHp - sim.target.hp);
            abilityHit(sim, hit(ID, 'W', 'W · Bountiful Harvest', 'magic', raw, ['ability', 'dot', 'aoe']));
            if (i === W_TICKS) sim.setCooldownRemaining('W', sim.cooldownRemaining('W') * (1 - W_REFUND));
          });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(W_TICKS * wTick(rank, sheet))} over 2 s + ${fmt(rankValue(W_MISSING, rank) * 100, 1)}% missing health on the last tick`,
        ];
      },
    },
    // "Fiddlesticks reaps an area, dealing 70–210 (+50% AP) magic damage and slowing; enemies in the
    // center are also silenced."
    E: {
      slot: 'E',
      name: 'Reap',
      icon: kitIcon('Fiddlesticks', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          abilityHit(sim, hit(ID, 'E', 'E · Reap', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 1.25);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}`];
      },
    },
    // "After channeling 1.5 s, Fiddlesticks blinks to the target location; crows deal 150/250/350
    // (+50% AP) magic damage per second every 0.25 s for 5 s (750/1250/1750 (+250% AP) total)."
    R: {
      slot: 'R',
      name: 'Crowstorm',
      icon: kitIcon('Fiddlesticks', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CHANNEL,
      analytic: {
        damage: (rank, ctx) => ({ magic: rTicksOf(ctx) * rTick(rank, ctx.sheet) }),
        hits: (_rank, ctx) => rTicksOf(ctx),
        aoe: true,
        dash: 1,
      },
      cast(sim, rank) {
        sim.schedule(R_CHANNEL, () => sim.dash());
        const seconds = Math.max(0, Math.min(R_DURATION, sim.opt<number>(ID, 'rSeconds')));
        const ticks = Math.round(seconds / R_TICK);
        for (let i = 1; i <= ticks; i++)
          sim.schedule(R_CHANNEL + i * R_TICK, () => {
            if (!sim.target.targetable) return;
            abilityHit(sim, hit(ID, 'R', 'R · Crowstorm', 'magic', rTick(rank, sim.sheet), ['ability', 'dot', 'aoe']));
          });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rTick(rank, sheet) * 4)} per second (${fmt(rTick(rank, sheet) * 20)} over 5 s)`];
      },
    },
  },
};
