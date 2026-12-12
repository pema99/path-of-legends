/**
 * Pantheon — numbers from CommunityDragon game data (reference/kits/Pantheon.json, 16.24),
 * mechanics from the League Wiki.
 */
import { critFactor } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Pantheon';
const P_MAX = 5;

const Q_BASE = [70, 100, 130, 160, 190];
const Q_EXEC = [85, 130, 175, 220, 265]; // HoldExecuteDamage: added below 20% health
const Q_BAD = 1.15;
const Q_HOLD_AP = 0.5;
const Q_EXEC_THRESHOLD = 0.2;
const Q_CD = [11, 10.25, 9.5, 8.75, 8];
const Q_TAP_REFUND = 0.6;
const Q_CAST = 0.2;
const Q_HOLD = 0.35; // minimum hold before the throw

const W_PCT = [0.06, 0.065, 0.07, 0.075, 0.08];
const W_PCT_BONUS_HP = 0.00004;
const W_PCT_AP = 0.00015;
const W_CD = [13, 12, 11, 10, 9];
const W_LEAP = 0.25; // targeted leap, no cast time (estimate of the dash time)
const W_STRIKES = 3;

const E_STRIKES = 6; // 4 per second for 1.5 s, (AD × 0.167) each: 100% AD in total
const E_CHANNEL = 1.5;
const E_SLAM_CAST = 0.25;
const E_SLAM = [55, 105, 155, 205, 255];
const E_SLAM_BAD = 1.5;
const E_CD = [22, 21, 20, 19, 18];
const E_RESISTS_BHP = 0.025;

const R_BASE = [300, 500, 700];
const R_ARPEN = [0.1, 0.2, 0.3];
const R_CD = [180, 165, 150];
const R_CHANNEL1 = 2;
const R_SPEAR = R_CHANNEL1 + 0.8;
const R_CRASH = R_CHANNEL1 + 1.35;
const R_TOTAL = R_CHANNEL1 + 2.25;

const qTap = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_BAD * bonus(s, 'ad');
/** Below 20% health: + 85–265 (+115% bonus AD) (game data; the wiki also adds +50% AP on the throw). */
const qExec = (rank: number, s: StatSheet) => rankValue(Q_EXEC, rank) + Q_BAD * bonus(s, 'ad');
/** Mortal Will: + 20–240 by level (+115% bonus AD) (game data; the wiki's curve reaches 265.88). */
const qEmpowered = (s: StatSheet) => byLevel(20, 240, s.level) + Q_BAD * bonus(s, 'ad');

export const wPct = (rank: number, s: StatSheet) => rankValue(W_PCT, rank) + W_PCT_BONUS_HP * bonus(s, 'health') + W_PCT_AP * s.total.ap;
/** Empowered Shield Vault: 3 strikes of 40–55% AD by level. */
export const wStrikeRatio = (level: number) => byLevel(0.4, 0.55, level);

const eSlam = (rank: number, s: StatSheet) => rankValue(E_SLAM, rank) + E_SLAM_BAD * bonus(s, 'ad');
const eResists = (s: StatSheet) => byLevel(5, 30, s.level) + E_RESISTS_BHP * bonus(s, 'health');

const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + s.total.ap;
/** The spear thrown during the descent: 40 + 30 per Comet Spear rank (+115% bonus AD) (+50% AP). */
const rSpear = (qRank: number, s: StatSheet) => 40 + 30 * qRank + Q_BAD * bonus(s, 'ad') + 0.5 * s.total.ap;

/** Mortal Will stacks; `consumed` marks the cast that spent them (it grants no stack). */
const pState = simState((sim) => ({ stacks: sim.opt<boolean>(ID, 'startStacked') ? P_MAX : 0, consumed: false }));
/** Empowered Shield Vault attack waiting for the next basic attack. */
const wState = simState(() => ({ pending: false, id: 0 }));

/** Spend Mortal Will if full: the basic ability being cast is empowered. */
function empower(sim: SimApi) {
  const st = sim.state(pState);
  if (st.stacks < P_MAX) return false;
  st.stacks = 0;
  st.consumed = true;
  return true;
}

const wStrike = (sim: SimApi) =>
  hit(ID, 'W', 'W · Shield Vault (empowered)', 'physical', wStrikeRatio(sim.level) * sim.sheet.total.ad * sim.critMultiplier(), ['basic']);

const qHold = (ctx: AnalyticContext) => ctx.opt<string>('qMode') === 'hold';
/** Mortal Will: every 5 stacks (attacks and casts) empower the next Q, W or E, shared by their cast rates. */
const empowered = (w: AnalyticWindow, slot: 'Q' | 'W') => {
  const q = w.castsBySlot.Q ?? 0;
  const ww = w.castsBySlot.W ?? 0;
  const e = w.castsBySlot.E ?? 0;
  if (!(q + ww + e > 0)) return 0;
  const n = w.fresh ? 1 : (w.autos + w.casts) / (P_MAX + 1);
  const mine = slot === 'Q' ? q : ww;
  return Math.min(mine, (n * mine) / (q + ww + e)) / Math.max(1e-9, mine);
};

const effect: Effect = {
  id: ID,
  name: 'Pantheon',
  kind: 'kit',
  analytic: {},
  options: [
    {
      id: 'startStacked',
      label: 'Mortal Will fully stacked at fight start',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Full stacks on spawn, after recalling and after Grand Starfall.',
    },
    {
      id: 'qMode',
      label: 'Comet Spear cast',
      type: 'select',
      default: 'tap',
      choices: [
        { value: 'tap', label: 'Thrust (tap, refunds 60% cooldown)' },
        { value: 'hold', label: 'Throw (hold, +50% AP)' },
      ],
      affects: ['damage'],
    },
    {
      id: 'rCenter',
      label: 'Grand Starfall lands on the target (full damage)',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'Off: the target is at the edge of the impact and takes 50%.',
    },
    {
      id: 'eResists',
      label: 'Empowered Aegis Assault resists in eHP',
      type: 'boolean',
      default: false,
      affects: ['ehp'],
      help: 'Mortal Will on E grants 5–30 (+2.5% bonus health) armor and MR for 4 s.',
    },
  ],
  notes: [
    'If no basic attack follows an empowered Shield Vault, its three strikes are still counted.',
    'Aegis Assault always channels its full 1.5 s before the slam.',
  ],
  modifiers(ctx) {
    const rank = ctx.rank('R');
    if (rank <= 0) return [];
    const pen = rankValue(R_ARPEN, rank) * 100;
    // Percentage penetration stacks multiplicatively (see Terminus in items/marksman.ts).
    return [
      {
        stat: 'armorPenPct',
        op: 'add',
        stage: 3,
        kind: 'kit',
        source: 'Grand Starfall',
        value: pen,
      },
    ];
  },
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return; // the empowered W's extra strikes and on-hit abilities aren't new attacks
      const p = sim.state(pState);
      p.stacks = Math.min(P_MAX, p.stacks + 1);
      const w = sim.state(wState);
      if (!w.pending || !h.basic) return;
      w.pending = false;
      // The attack strikes 3 times (one crit roll for all), each applying on-hit effects.
      h.basic.multiplier = wStrikeRatio(sim.level);
      h.basic.source = 'W · Shield Vault (empowered)';
      for (let i = 1; i < W_STRIKES; i++) sim.schedule(0.1 * i, () => sim.strike(wStrike(sim)));
    },
    onCast(sim) {
      const p = sim.state(pState);
      if (p.consumed) p.consumed = false;
      else p.stacks = Math.min(P_MAX, p.stacks + 1);
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('eResists') || ctx.rank('E') <= 0) return undefined;
    const r = eResists(ctx.sheet);
    return { armor: r, mr: r, describe: () => [`Empowered Aegis Assault: +${fmt(r)} armor and MR`] };
  },
};

export const pantheon: ChampionKit = {
  key: 'Pantheon',
  effect,
  passive: {
    name: 'Mortal Will',
    icon: kitIcon('Pantheon', 'P'),
    describe() {
      return ['Each basic attack and ability cast grants a stack; at 5, the next basic ability is empowered.'];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['R', 'W', 'AA', 'Q', 'AA', 'E', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'E', 'AA'],
  abilities: {
    // "Tap: thrust for 70–190 (+115% bonus AD) physical, refunding 60% of the cooldown. Hold: hurl
    // for 70–190 (+115% bonus AD) (+50% AP). Below 20% health: 155–455 (+230% bonus AD).
    // Mortal Will: + 20–240 (+115% bonus AD)."
    Q: {
      slot: 'Q',
      name: 'Comet Spear',
      icon: kitIcon('Pantheon', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: (_rank, _sheet, sim) => (sim && sim.opt<string>(ID, 'qMode') === 'hold' ? Q_HOLD + Q_CAST : Q_CAST),
      analytic: {
        damage: (rank, ctx, w) => {
          const s = ctx.sheet;
          const raw = qTap(rank, s) + (qHold(ctx) ? Q_HOLD_AP * s.total.ap : 0) + ctx.targetBelow(Q_EXEC_THRESHOLD) * qExec(rank, s);
          return { physical: raw + empowered(w, 'Q') * qEmpowered(s) };
        },
        lockout: (_rank, ctx) => (qHold(ctx) ? Q_HOLD + Q_CAST : Q_CAST),
        // A tap refunds 60% of the cooldown.
        period: (_rank, ctx, cd) => (qHold(ctx) ? cd : cd * (1 - Q_TAP_REFUND)),
      },
      cast(sim, rank) {
        const hold = sim.opt<string>(ID, 'qMode') === 'hold';
        const empowered = empower(sim);
        if (!hold) sim.refundCooldown('Q', Q_TAP_REFUND);
        sim.schedule(hold ? Q_HOLD + Q_CAST : Q_CAST, () => {
          if (!sim.target.targetable) return;
          const s = sim.sheet;
          let raw = qTap(rank, s) + (hold ? Q_HOLD_AP * s.total.ap : 0);
          if (sim.target.hp < Q_EXEC_THRESHOLD * sim.target.maxHp) raw += qExec(rank, s);
          if (empowered) raw += qEmpowered(s);
          sim.deal(hit(ID, 'Q', 'Q · Comet Spear', 'physical', raw));
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(qTap(rank, sheet))} (+50% AP thrown); ${fmt(qTap(rank, sheet) + qExec(rank, sheet))} below 20% health`,
          `Mortal Will: +${fmt(qEmpowered(sheet))}`,
        ];
      },
    },
    // "Leaps to the target: 6–8% max health (+1.5% per 100 AP) (+0.4% per 100 bonus health) physical
    // damage, stuns 1 s. Mortal Will: the next attack within 4 s strikes 3 times for 40–55% AD each."
    W: {
      slot: 'W',
      name: 'Shield Vault',
      icon: kitIcon('Pantheon', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_LEAP,
      analytic: {
        // Empowered, the next attack strikes three times.
        damage: (rank, ctx, w) => [
          { source: 'W · Shield Vault', physical: wPct(rank, ctx.sheet) * ctx.target.maxHealth },
          { source: 'W · Shield Vault (empowered)', physical: empowered(w, 'W') * (W_STRIKES * wStrikeRatio(ctx.level) - 1) * ctx.sheet.total.ad * critFactor(ctx.sheet), basic: true },
        ],
        attacks: 0,
        cc: 1,
        immobilize: 1,
        dash: 1,
      },
      cast(sim, rank) {
        const empowered = empower(sim);
        sim.dash();
        sim.schedule(W_LEAP, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Shield Vault', 'physical', wPct(rank, sim.sheet) * sim.target.maxHp));
          sim.applyCC('stun', 1);
          if (!empowered) return;
          const w = sim.state(wState);
          w.pending = true;
          const id = ++w.id;
          sim.resetAttack();
          // Not consumed by an attack within one attack period (combo without AA, analytical mode):
          // count the three strikes anyway.
          sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
            if (!w.pending || w.id !== id) return;
            w.pending = false;
            for (let i = 0; i < W_STRIKES; i++) sim.strike(wStrike(sim));
          });
        });
      },
      describe(rank, sheet, target) {
        const pct = wPct(rank, sheet);
        return [
          `Physical damage: ${fmt(pct * 100, 1)}% max health (${fmt(pct * target.maxHealth)})`,
          `Mortal Will: next attack strikes 3 × ${fmt(wStrikeRatio(sheet.level) * 100)}% AD (${fmt(3 * wStrikeRatio(sheet.level) * sheet.total.ad)})`,
        ];
      },
    },
    // "Channels for 1.5 s, striking every 0.125 s for 100% AD total; then slams for 55–255
    // (+150% bonus AD) physical. Mortal Will: 5–30 (+2.5% bonus health) armor and MR for 4 s."
    E: {
      slot: 'E',
      name: 'Aegis Assault',
      icon: kitIcon('Pantheon', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CHANNEL + E_SLAM_CAST,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'E · Aegis Assault (strikes)', physical: ctx.sheet.total.ad, aoe: true },
          { source: 'E · Aegis Assault (slam)', physical: eSlam(rank, ctx.sheet), aoe: true },
        ],
        hits: E_STRIKES + 1,
      },
      cast(sim, rank) {
        empower(sim);
        for (let i = 1; i <= E_STRIKES; i++)
          sim.schedule((i * E_CHANNEL) / E_STRIKES, () => {
            if (!sim.target.targetable) return;
            // Persistent area damage (wiki): ticks of one cast, not separate casts.
            sim.deal(hit(ID, 'E', 'E · Aegis Assault (strikes)', 'physical', sim.sheet.total.ad / E_STRIKES, ['ability', 'aoe', 'dot']));
          });
        sim.schedule(E_CHANNEL + E_SLAM_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Aegis Assault (slam)', 'physical', eSlam(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Strikes: ${fmt(sheet.total.ad)} physical over 1.5 s; slam ${fmt(eSlam(rank, sheet))} physical`];
      },
    },
    // "Passive: 10/20/30% armor penetration. Active: channels 2 s, leaps; the spear deals 40–190
    // (+115% bonus AD) (+50% AP) physical, then the crash deals 300/500/700 (+100% AP) magic
    // damage (50% at the edge). Full Mortal Will on landing."
    R: {
      slot: 'R',
      name: 'Grand Starfall',
      icon: kitIcon('Pantheon', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_TOTAL,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'R · Grand Starfall (spear)', physical: rSpear(ctx.rank('Q'), ctx.sheet) },
          { source: 'R · Grand Starfall', magic: (ctx.opt<boolean>('rCenter') ? 1 : 0.5) * rDamage(rank, ctx.sheet), aoe: true },
        ],
        hits: 2,
        cc: 1,
        dash: 1,
      },
      cast(sim, rank) {
        sim.schedule(R_SPEAR, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Grand Starfall (spear)', 'physical', rSpear(sim.rank('Q'), sim.sheet)));
          sim.applyCC('slow', 2);
        });
        sim.schedule(R_CRASH, () => {
          sim.dash();
          if (!sim.target.targetable) return;
          const mult = sim.opt<boolean>(ID, 'rCenter') ? 1 : 0.5;
          sim.deal(hit(ID, 'R', 'R · Grand Starfall', 'magic', mult * rDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
        sim.schedule(R_TOTAL, () => {
          sim.state(pState).stacks = P_MAX;
        });
      },
      describe(rank, sheet) {
        return [
          `Armor penetration: ${fmt(rankValue(R_ARPEN, rank) * 100)}%`,
          `Impact: ${fmt(rDamage(rank, sheet))} magic (${fmt(rDamage(rank, sheet) / 2)} at the edge)`,
        ];
      },
    },
  },
};
