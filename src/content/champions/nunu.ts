/**
 * Nunu & Willump — numbers from CommunityDragon game data (reference/kits/Nunu.json, 16.24),
 * mechanics from the League Wiki.
 */
import { bonus, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon, shield } from './shared';

const ID = 'kit:Nunu';

const P_AS = 20;
const P_DURATION = 4;
const P_BUFF = 'nunu.freljord';

const Q_BASE = [60, 100, 140, 180, 220];
const Q_BHP = 0.05;
const Q_AP = 0.65;
const Q_CD = [13, 12, 11, 10, 9];
const Q_CAST = 0.3;

const W_MIN = [36, 45, 54, 63, 72]; // wiki: 20% of the maximum (36–72 + 30% AP)
const W_MAX = [180, 225, 270, 315, 360];
const W_MIN_AP = 0.3;
const W_MAX_AP = 1.5;
const W_RAMP_START = 1; // damage grows linearly after 1 s of rolling...
const W_RAMP_END = 5; // ...up to the maximum at 5 s (MaxDamageTime)
const W_CD = 14;

const E_BALL = [15, 22.5, 30, 37.5, 45];
const E_BALL_AP = 0.12;
const E_ROOT_DMG = [20, 30, 40, 50, 60];
const E_ROOT_AP = 0.8;
const E_CD = [14, 13, 12, 11, 10];
const E_DURATION = 3;
const E_VOLLEYS = 3;
const E_PER_VOLLEY = 3;
const E_VOLLEY_GAP = 1;
const E_BALL_GAP = 0.4 / 3; // 3 snowballs over 0.4 s

const R_BASE = [750, 1100, 1450];
const R_AP = 3;
const R_CD = [110, 100, 90];
const R_CHANNEL = 3;
const R_SHIELD = [65, 75, 85];
const R_SHIELD_BHP = [0.3, 0.4, 0.5];
const R_SHIELD_AP = 1.5;

const qDamage = (rank: number, sheet: StatSheet) =>
  rankValue(Q_BASE, rank) + Q_BHP * bonus(sheet, 'health') + Q_AP * sheet.total.ap;

/** Snowball damage after rolling `seconds`: 20% of the maximum, growing linearly from 1 s to 5 s. */
export const snowballDamage = (rank: number, sheet: StatSheet, seconds: number) => {
  const f = Math.min(1, Math.max(0, (seconds - W_RAMP_START) / (W_RAMP_END - W_RAMP_START)));
  const min = rankValue(W_MIN, rank) + W_MIN_AP * sheet.total.ap;
  const max = rankValue(W_MAX, rank) + W_MAX_AP * sheet.total.ap;
  return min + (max - min) * f;
};

const eBall = (rank: number, sheet: StatSheet) => rankValue(E_BALL, rank) + E_BALL_AP * sheet.total.ap;
const eRoot = (rank: number, sheet: StatSheet) => rankValue(E_ROOT_DMG, rank) + E_ROOT_AP * sheet.total.ap;

/** Absolute Zero: up to 750–1450 (+300% AP), 0–100% of it based on channel time (wiki: 1% per 0.03 s). */
export const absoluteZeroDamage = (rank: number, sheet: StatSheet, seconds: number) =>
  (rankValue(R_BASE, rank) + R_AP * sheet.total.ap) * Math.min(1, Math.max(0, seconds / R_CHANNEL));

const rShield = (rank: number, sheet: StatSheet) =>
  rankValue(R_SHIELD, rank) + rankValue(R_SHIELD_BHP, rank) * bonus(sheet, 'health') + R_SHIELD_AP * sheet.total.ap;

const rollTime = (sim: SimApi) => Math.min(10, Math.max(0.5, sim.opt<number>(ID, 'wRoll')));
const channelTime = (sim: SimApi) => Math.min(R_CHANNEL, Math.max(0.5, sim.opt<number>(ID, 'rChannel')));

const rollOf = (ctx: AnalyticContext) => Math.min(10, Math.max(0.5, ctx.opt<number>('wRoll')));
const channelOf = (ctx: AnalyticContext) => Math.min(R_CHANNEL, Math.max(0.5, ctx.opt<number>('rChannel')));
const eHitsOf = (ctx: AnalyticContext) => Math.min(E_VOLLEYS * E_PER_VOLLEY, Math.max(1, Math.round(ctx.opt<number>('eHits'))));

const effect: Effect = {
  id: ID,
  name: 'Nunu & Willump',
  kind: 'kit',
  analytic: {
    // Call of the Freljord: attack speed while damaging the target (after the first hit in a combo).
    stats: (_ctx, w) => {
      const up = w.fresh ? (w.casts + w.autos > 0 ? 0.9 : 0) : 1;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: P_AS * up, kind: 'buff', source: 'Call of the Freljord' }] : [];
    },
  },
  options: [
    {
      id: 'wRoll',
      label: 'Snowball roll time (s)',
      type: 'number',
      default: 3,
      min: 0.5,
      max: 10,
      step: 0.5,
      affects: ['damage'],
      help: 'Damage grows from 20% to 100% between 1 s and 5 s of rolling.',
    },
    {
      id: 'eHits',
      label: 'Snowball Barrage snowballs that hit (of 9)',
      type: 'number',
      default: 6,
      min: 1,
      max: 9,
      step: 1,
      affects: ['damage'],
    },
    {
      id: 'rChannel',
      label: 'Absolute Zero channel time (s)',
      type: 'number',
      default: 3,
      min: 0.5,
      max: 3,
      step: 0.5,
      affects: ['damage'],
      help: 'Full damage after the full 3 s channel, proportionally less if released early.',
    },
    {
      id: 'rShield',
      label: 'Absolute Zero shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Snowball Barrage fires all three volleys automatically (at 0, 1 and 2 s).',
    'Call of the Freljord is triggered by any damage to the target (4 s, refreshed).',
  ],
  hooks: {
    onDamage(sim) {
      sim.setBuff(P_BUFF, [{ stat: 'attackSpeed', op: 'add', value: P_AS, kind: 'buff', source: 'Call of the Freljord' }], P_DURATION);
    },
  },
  defense(ctx) {
    const rank = ctx.rank('R');
    if (!ctx.opt<boolean>('rShield') || rank <= 0) return undefined;
    const shield = rShield(rank, ctx.sheet);
    return { shield, describe: () => [`Absolute Zero shield: ${fmt(shield)}`] };
  },
};

export const nunu: ChampionKit = {
  key: 'Nunu',
  effect,
  passive: {
    name: 'Call of the Freljord',
    icon: kitIcon('Nunu', 'P'),
    describe() {
      return ['Damaging an enemy champion grants 20% attack speed for 4 s (also to a nearby ally).'];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['W', 'E', 'AA', 'Q', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Willump bites an enemy champion for 60–220 (+65% AP) (+5% bonus health) magic damage."
    // Cast time 0.3 s.
    Q: {
      slot: 'Q',
      name: 'Consume',
      icon: kitIcon('Nunu', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }),
        restore: (rank, ctx) => {
          const low = ctx.setting<number>('selfHealthPct') < 50 ? 1.5 : 1;
          return [{ type: 'heal', amount: low * 0.6 * ([65, 95, 125, 155, 185][rank - 1] + 0.1 * bonus(ctx.sheet, 'health') + 0.9 * ctx.sheet.total.ap) }];
        },
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Consume', 'magic', qDamage(rank, sim.sheet)));
          // 60% against champions; +50% below half health.
          const low = sim.setting<number>('selfHealthPct') < 50 ? 1.5 : 1;
          heal(sim, 'Nunu', 'Q', 'Q · Consume', low * 0.6 * ([65, 95, 125, 155, 185][rank - 1] + 0.1 * bonus(sim.sheet, 'health') + 0.9 * sim.sheet.total.ap));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // "Willump rolls a snowball for up to 10 s; it deals 36–72 (+30% AP) up to 180–360 (+150% AP)
    // magic damage based on roll time and knocks up (0.5–0.75 s) then stuns (0–0.75 s)."
    // Willump can't attack or cast while rolling; the cooldown starts after the throw.
    W: {
      slot: 'W',
      name: 'Biggest Snowball Ever!',
      icon: kitIcon('Nunu', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: (_rank, _sheet, sim) => (sim ? rollTime(sim) : 3),
      analytic: {
        damage: (rank, ctx) => ({ magic: snowballDamage(rank, ctx.sheet, rollOf(ctx)) }),
        aoe: true,
        cc: 2,
        immobilize: 2,
        lockout: (_rank, ctx) => rollOf(ctx),
        cycleExtra: (_rank, ctx) => rollOf(ctx),
      },
      cast(sim, rank) {
        const t = rollTime(sim);
        sim.setCooldownRemaining('W', sim.cooldownRemaining('W') + t); // post-effect cooldown
        sim.schedule(t, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Biggest Snowball Ever!', 'magic', snowballDamage(rank, sim.sheet, t), ['ability', 'aoe']));
          const f = Math.min(1, Math.max(0, (t - W_RAMP_START) / (W_RAMP_END - W_RAMP_START)));
          sim.applyCC('knockup', 0.5 + 0.25 * f);
          if (f > 0) sim.applyCC('stun', 0.75 * f);
        });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(snowballDamage(rank, sheet, 0))} (no charge) to ${fmt(snowballDamage(rank, sheet, W_RAMP_END))} (5 s roll)`,
        ];
      },
    },
    // "Three volleys of 3 snowballs over 3 s, each 15–45 (+12% AP) magic damage. After 3 s, enemies
    // hit take 20–60 (+80% AP) magic damage and are rooted for 0.5–1.5 s." Post-effect cooldown.
    E: {
      slot: 'E',
      name: 'Snowball Barrage',
      icon: kitIcon('Nunu', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'E · Snowball Barrage', magic: eHitsOf(ctx) * eBall(rank, ctx.sheet), aoe: true },
          { source: 'E · Snowball Barrage (root)', magic: eRoot(rank, ctx.sheet), aoe: true },
        ],
        hits: (_rank, ctx) => eHitsOf(ctx) + 1,
        cc: 1,
        immobilize: 1,
        cycleExtra: () => E_DURATION,
      },
      cast(sim, rank) {
        sim.setCooldownRemaining('E', sim.cooldownRemaining('E') + E_DURATION);
        const hits = Math.min(E_VOLLEYS * E_PER_VOLLEY, Math.max(1, Math.round(sim.opt<number>(ID, 'eHits'))));
        for (let i = 0; i < hits; i++) {
          const volley = Math.floor(i / E_PER_VOLLEY);
          const ball = i % E_PER_VOLLEY;
          sim.schedule(volley * E_VOLLEY_GAP + (ball + 1) * E_BALL_GAP, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'E', 'E · Snowball Barrage', 'magic', eBall(rank, sim.sheet), ['ability', 'aoe']));
          });
        }
        sim.schedule(E_DURATION, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Snowball Barrage (root)', 'magic', eRoot(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('root', byLevel(0.5, 1.5, sim.level));
        });
      },
      describe(rank, sheet) {
        return [
          `Per snowball: ${fmt(eBall(rank, sheet))} magic (9 max = ${fmt(9 * eBall(rank, sheet))})`,
          `Root after 3 s: ${fmt(eRoot(rank, sheet))} magic`,
        ];
      },
    },
    // "Channels a blizzard for up to 3 s, gaining a 65–85 (+30–50% bonus health) (+150% AP) shield,
    // then deals up to 750/1100/1450 (+300% AP) magic damage, based on channel time." Game data's
    // MinDamage (50%) is a tooltip value; the wiki says damage scales from 0% with channel time.
    R: {
      slot: 'R',
      name: 'Absolute Zero',
      icon: kitIcon('Nunu', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: (_rank, _sheet, sim) => (sim ? channelTime(sim) : R_CHANNEL),
      analytic: {
        damage: (rank, ctx) => ({ magic: absoluteZeroDamage(rank, ctx.sheet, channelOf(ctx)) }),
        aoe: true,
        cc: 1,
        lockout: (_rank, ctx) => channelOf(ctx),
        cycleExtra: (_rank, ctx) => channelOf(ctx),
        restore: (rank, ctx) => [{ type: 'shield', amount: rShield(rank, ctx.sheet), inEhp: ctx.opt<boolean>('rShield') }],
      },
      cast(sim, rank) {
        shield(sim, 'Nunu', 'R', 'R · Absolute Zero', rShield(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'rShield') });
        const t = channelTime(sim);
        sim.setCooldownRemaining('R', sim.cooldownRemaining('R') + t); // post-effect cooldown
        sim.schedule(t, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Absolute Zero', 'magic', absoluteZeroDamage(rank, sim.sheet, t), ['ability', 'aoe']));
        });
        sim.applyCC('slow', t);
      },
      describe(rank, sheet) {
        return [
          `Magic damage (full channel): ${fmt(absoluteZeroDamage(rank, sheet, R_CHANNEL))}`,
          `Shield: ${fmt(rShield(rank, sheet))}`,
        ];
      },
    },
  },
};
