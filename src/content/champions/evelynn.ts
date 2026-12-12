/**
 * Evelynn — numbers from CommunityDragon game data (reference/kits/Evelynn.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { simState, type ChampionKit, type DamageInstance, type Effect, type SimApi, type StatSheet, type AnalyticContext } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Evelynn';

const Q_SPIKE = [25, 30, 35, 40, 45]; // HateSpikeBaseDamage: the dart and each spike (wiki agrees)
const Q_SPIKE_AP = 0.25;
const Q_MARK = [15, 25, 35, 45, 55]; // BonusDamageBase
const Q_MARK_AP = 0.25;
const Q_MARKS = 3;
const Q_MARK_DURATION = 4;
const Q_CD = 4;
const Q_CAST = 0.25; // game data (wiki: 0.3)
const Q_SPIKES = 3;
const Q_SPIKE_GAP = 0.5; // barrage cooldown

const W_CD = [15, 14, 13, 12, 11];
const W_CAST = 0.15; // game data (wiki: 0.25)
const W_DURATION = 5;
const W_EMPOWER_AFTER = 2.5;
const W_CHARM = [1.25, 1.5, 1.75, 2, 2.25];
const W_SHRED = [0.35, 0.375, 0.4, 0.425, 0.45];
const W_SHRED_DURATION = 4;
const W_SLOW = 0.75;
const SHRED_DEBUFF = 'evelynn.allureShred';

const E_BASE = [60, 90, 120, 150, 180];
const E_EMP = [80, 120, 160, 200, 240];
const E_CD = 8;
const E_CAST = 0.25;

const R_BASE = [125, 250, 375];
const R_AP = 0.75;
const R_CD = [120, 100, 80];
const R_CAST = 0.35;
const R_BLINK = 0.5; // blinks back 0.5 s after the cast
const R_EXECUTE = 0.3;
const R_EXECUTE_MULT = 2.4;

const spike = (rank: number, sheet: StatSheet) => rankValue(Q_SPIKE, rank) + Q_SPIKE_AP * sheet.total.ap;
const markBonus = (rank: number, sheet: StatSheet) => rankValue(Q_MARK, rank) + Q_MARK_AP * sheet.total.ap;
/** Whiplash % max health: 3% (+1.5% per 100 AP), empowered 4% (+2.5% per 100 AP). */
const ePct = (sheet: StatSheet, empowered: boolean) =>
  empowered ? 0.04 + 0.00025 * sheet.total.ap : 0.03 + 0.00015 * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet, maxHp: number, empowered: boolean) =>
  rankValue(empowered ? E_EMP : E_BASE, rank) + ePct(sheet, empowered) * maxHp;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AP * sheet.total.ap;

const hasteFactor = (sim: SimApi) => 100 / (100 + sim.sheet.total.abilityHaste + sim.sheet.total.basicAbilityHaste);

const st = simState((sim) => ({
  /** Hate Spike recasts used since the last dart. */
  spikes: 0,
  /** Hate Spike marks left on the target and their expiry. */
  marks: 0,
  markUntil: -1,
  /** Allure curse on the target. */
  allureAt: -1,
  allureUntil: -1,
  /** The next Whiplash is empowered (cast from Demon Shade). */
  eEmpowered: sim.opt<boolean>(ID, 'demonShade'),
}));

/** The next attack or ability hit consumes Allure: charm and magic resist shred when empowered. */
function consumeAllure(sim: SimApi) {
  const s = sim.state(st);
  if (s.allureUntil < sim.t) return;
  s.allureUntil = -1;
  const rank = sim.rank('W');
  if (sim.opt<boolean>(ID, 'allureEmpowered') || sim.t - s.allureAt >= W_EMPOWER_AFTER - 1e-9) {
    sim.target.setDebuff(SHRED_DEBUFF, W_SHRED_DURATION);
    sim.applyCC('charm', rankValue(W_CHARM, rank));
  } else sim.applyCC('slow', W_SLOW);
}

/** Bonus damage from a Hate Spike mark, if one is left (consumed). */
function consumeMark(sim: SimApi): DamageInstance | undefined {
  const s = sim.state(st);
  if (s.marks <= 0 || s.markUntil < sim.t) return undefined;
  s.marks--;
  return hit(ID, 'Q', 'Q · Hate Spike mark', 'magic', markBonus(sim.rank('Q'), sim.sheet));
}

/** An Evelynn ability hitting the target: Allure is consumed first (the shred applies to it), the mark after. */
function abilityHit(sim: SimApi, inst: DamageInstance) {
  consumeAllure(sim);
  sim.deal(inst);
  const m = consumeMark(sim);
  if (m) sim.deal(m);
}

const spikesOf = (ctx: AnalyticContext) => Math.max(0, Math.min(Q_SPIKES, Math.round(ctx.opt<number>('spikes'))));

const effect: Effect = {
  id: ID,
  name: 'Evelynn',
  kind: 'kit',
  analytic: {
    // Allure, empowered: magic resistance shred for 4 s.
    shred: (ctx, type, w) =>
      type === 'magic' && ctx.rank('W') > 0 ? { pct: rankValue(W_SHRED, ctx.rank('W')) * uptime(w.castsBySlot.W ?? 0, w, W_SHRED_DURATION) } : undefined,
  },
  options: [
    {
      id: 'allureEmpowered',
      label: 'Allure consumed after 2.5 s (charm and magic resist shred)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Off: only empowered if the combo actually waits 2.5 s between Allure and the next hit.',
    },
    {
      id: 'demonShade',
      label: 'Fight starts from Demon Shade (first Whiplash empowered)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'spikes',
      label: 'Hate Spike spikes that hit (of 3)',
      type: 'number',
      default: Q_SPIKES,
      min: 0,
      max: Q_SPIKES,
      step: 1,
      affects: ['damage'],
    },
  ],
  notes: [
    'Hate Spike: each recast fires one spike (up to 3, each its own ability cast), 0.5 s apart (hasted), until Q is off cooldown.',
    'Demon Shade does not return mid-fight: only the first Whiplash is empowered.',
  ],
  hooks: {
    onAttack(sim, h) {
      consumeAllure(sim);
      const m = consumeMark(sim);
      if (m) h.addOnHit(m);
    },
    resistReduction(sim, type) {
      if (type === 'magic' && sim.target.hasDebuff(SHRED_DEBUFF)) return { pct: rankValue(W_SHRED, sim.rank('W')) };
      return undefined;
    },
  },
};

export const evelynn: ChampionKit = {
  key: 'Evelynn',
  effect,
  passive: {
    name: 'Demon Shade',
    icon: kitIcon('Evelynn', 'P'),
    describe(sheet, level) {
      return [
        'Out of combat: Demon Shade (camouflage from level 6); entering it empowers Whiplash.',
        `Below ${fmt(250 + 20 * (Math.min(level, 18) - 1) + 2.5 * sheet.total.ap)} health, heals ${fmt(byLevel(15, 150, level))} per second.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['W', 'E', 'Q', 'Q', 'Q', 'Q', 'AA', 'AA', 'R'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Evelynn strikes out with her Lasher, dealing 25–45 (+25% AP) magic damage to the first unit
    // hit and marking it: her next 3 attacks or abilities against it deal 15–55 (+25% AP) bonus
    // magic damage. She can recast Hate Spike up to 3 times, firing spikes that deal 25–45 (+25% AP)
    // magic damage." Cooldown 4 s; the recasts must be used before it ends.
    Q: {
      slot: 'Q',
      name: 'Hate Spike',
      icon: kitIcon('Evelynn', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: {
        // The dart and its spikes (each recast), then 3 marks spent by the next hits.
        damage: (rank, ctx) => [
          { source: 'Q · Hate Spike', magic: (1 + spikesOf(ctx)) * spike(rank, ctx.sheet) },
          { source: 'Q · Hate Spike mark', magic: Q_MARKS * markBonus(rank, ctx.sheet) },
        ],
        hits: (_rank, ctx) => 1 + spikesOf(ctx),
        presses: 1 + Q_SPIKES,
        lockout: (_rank, ctx) => Q_CAST * (1 + spikesOf(ctx)),
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          consumeAllure(sim);
          sim.deal(hit(ID, 'Q', 'Q · Hate Spike', 'magic', spike(rank, sim.sheet)));
          const s = sim.state(st);
          s.spikes = 0;
          s.marks = Q_MARKS;
          s.markUntil = sim.t + Q_MARK_DURATION;
        });
      },
      // "Hate Spike may be recast up to 3 times at no cost until the ability comes off cooldown";
      // each recast is its own ability cast, 0.5 s apart (barrage cooldown, affected by haste).
      recast: {
        window: (sim) => sim.cooldownRemaining('Q'),
        count: Q_SPIKES,
        gap: (sim) => Q_SPIKE_GAP * hasteFactor(sim),
        cast(sim, rank) {
          const s = sim.state(st);
          const hits = Math.max(0, Math.min(Q_SPIKES, Math.round(sim.opt<number>(ID, 'spikes'))));
          if (++s.spikes > hits || !sim.target.targetable) return; // this spike misses
          abilityHit(sim, hit(ID, 'Q', 'Q · Hate Spike', 'magic', spike(rank, sim.sheet)));
        },
      },
      describe(rank, sheet) {
        return [
          `Dart and each of 3 spikes: ${fmt(spike(rank, sheet))} magic`,
          `Mark: next 3 attacks or abilities deal +${fmt(markBonus(rank, sheet))} magic`,
        ];
      },
    },
    // "Evelynn curses her target for 5 s. Her next attack or ability hit consumes it, slowing. If
    // the curse lasted 2.5 s, the target is charmed for 1.25–2.25 s and loses 35–45% magic resist
    // for 4 s (applies to the triggering hit)."
    W: {
      slot: 'W',
      name: 'Allure',
      icon: kitIcon('Evelynn', 'W'),
      maxRank: 5,
      targetsEnemy: false, // deals no damage itself; the shred applies to the hit that consumes it
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: () => ({}), hits: 0, cc: 1, immobilize: 1 },
      cast(sim) {
        sim.schedule(W_CAST, () => {
          if (!sim.target.targetable) return;
          const s = sim.state(st);
          s.allureAt = sim.t;
          s.allureUntil = sim.t + W_DURATION;
        });
      },
      describe(rank) {
        return [
          `Empowered (after 2.5 s): charm ${fmt(rankValue(W_CHARM, rank), 2)} s, −${fmt(rankValue(W_SHRED, rank) * 100, 1)}% magic resist for 4 s`,
        ];
      },
    },
    // "Evelynn whips her target, dealing 60–180 (+3% (+1.5% per 100 AP) of the target's max health)
    // magic damage and applying on-hit effects. Entering Demon Shade resets the cooldown and
    // empowers it: she dashes to the target for 80–240 (+4% (+2.5% per 100 AP) max health)."
    E: {
      slot: 'E',
      name: 'Whiplash',
      icon: kitIcon('Evelynn', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      analytic: {
        // Only the first Whiplash of a fight can be empowered (Demon Shade).
        damage: (rank, ctx, w) => {
          const empowered = ctx.opt<boolean>('demonShade') && w.fresh ? 1 / Math.max(1, w.castsBySlot.E ?? 1) : 0;
          return {
            magic: empowered * eDamage(rank, ctx.sheet, ctx.target.maxHealth, true) + (1 - empowered) * eDamage(rank, ctx.sheet, ctx.target.maxHealth, false),
          };
        },
        attacks: 1,
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const empowered = s.eEmpowered;
        s.eEmpowered = false;
        sim.schedule(E_CAST, () => {
          if (empowered) sim.dash();
          if (!sim.target.targetable) return;
          const raw = eDamage(rank, sim.sheet, sim.target.maxHp, empowered);
          // strike runs the on-hits, which also consume Allure and a Hate Spike mark.
          sim.strike(hit(ID, 'E', empowered ? 'E · Whiplash (empowered)' : 'E · Whiplash', 'magic', raw), { isAttack: false });
        });
      },
      describe(rank, sheet, target) {
        return [
          `Magic damage: ${fmt(eDamage(rank, sheet, target.maxHealth, false))} (${fmt(rankValue(E_BASE, rank))} + ${fmt(ePct(sheet, false) * 100, 2)}% max health), applies on-hit`,
          `Empowered: ${fmt(eDamage(rank, sheet, target.maxHealth, true))} (${fmt(rankValue(E_EMP, rank))} + ${fmt(ePct(sheet, true) * 100, 2)}% max health)`,
        ];
      },
    },
    // "Evelynn becomes untargetable and deals 125/250/375 (+75% AP) magic damage in a cone, then
    // blinks back 700 units. Enemies below 30% health take 240% damage."
    R: {
      slot: 'R',
      name: 'Last Caress',
      icon: kitIcon('Evelynn', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST + R_BLINK,
      analytic: {
        damage: (rank, ctx, w) => {
          const t = w.castTimes?.R;
          const below = t?.length ? (ctx.targetHpAt(t[0] + R_CAST) < R_EXECUTE ? 1 : 0) : ctx.targetBelow(R_EXECUTE);
          return { magic: rDamage(rank, ctx.sheet) * (1 + (R_EXECUTE_MULT - 1) * below) };
        },
        aoe: true,
        dash: 1,
      },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          const execute = sim.target.hp < R_EXECUTE * sim.target.maxHp;
          abilityHit(
            sim,
            hit(ID, 'R', 'R · Last Caress', 'magic', rDamage(rank, sim.sheet) * (execute ? R_EXECUTE_MULT : 1), ['ability', 'aoe']),
          );
        });
        sim.schedule(R_CAST + R_BLINK, () => sim.dash());
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(rDamage(rank, sheet))}; ${fmt(rDamage(rank, sheet) * R_EXECUTE_MULT)} below 30% health`,
        ];
      },
    },
  },
};
