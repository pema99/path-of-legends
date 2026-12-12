/**
 * Urgot — numbers from CommunityDragon game data (reference/kits/Urgot.json, 16.24),
 * mechanics from the League Wiki.
 */
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Urgot';

// Passive: per-level breakpoints (game data levelBreakpoints).
const LEGS = 6;

const Q_BASE = [25, 70, 115, 160, 205];
const Q_AD = 0.7;
const Q_CD = [10, 9.5, 9, 8.5, 8];
const Q_CAST = 0.25;
const Q_HIT = 0.65; // cast + 0.1 s launch delay + flight + 0.3 s fuse

const W_BASE = 12;
const W_AD = [0.2, 0.235, 0.27, 0.305, 0.34];
const W_CD = [12, 9, 6, 3, 0];
const W_DURATION = 4;
const W_RATE = 3; // shots per second
const W_ON_HIT = 0.5;

const E_BASE = [90, 120, 150, 180, 210];
const E_CD = [16, 15.5, 15, 14.5, 14];
const E_SHIELD = [55, 75, 95, 115, 135];
const E_SHIELD_BONUS_AD = 1.35;
const E_SHIELD_BONUS_HP = 0.135;
const E_CAST = 0.45;
const E_DASH = 0.2;

const R_BASE = [100, 225, 350];
const R_BONUS_AD = 0.5;
const R_CD = [100, 85, 70];
const R_CAST = 0.5;
const R_THRESHOLD = 0.25;
const R_WINDOW = 4;
const R_CHANNEL = 1.5;

/** Per-leg cooldown: 30 / 20 (6) / 10 (9) / 5 (11) / 2.5 (13). Not reduced by haste. */
export const legCooldown = (level: number) => (level >= 13 ? 2.5 : level >= 11 ? 5 : level >= 9 ? 10 : level >= 6 ? 20 : 30);
/** AD ratio: 40%, +12% at 6, 9, 11, 13 and 15 (up to 100%). */
export const legAdRatio = (level: number) => 0.4 + 0.12 * [6, 9, 11, 13, 15].filter((l) => level >= l).length;
/** Max health ratio: 2%, +1% at 6, 9, 11 and 13 (up to 6%). */
export const legHpRatio = (level: number) => 0.02 + 0.01 * [6, 9, 11, 13].filter((l) => level >= l).length;

export const legDamage = (sheet: StatSheet, maxHp: number) => legAdRatio(sheet.level) * sheet.total.ad + legHpRatio(sheet.level) * maxHp;

export const boltDamage = (rank: number, sheet: StatSheet) => W_BASE + rankValue(W_AD, rank) * sheet.total.ad;
const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AD * sheet.total.ad;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + bonus(sheet, 'ad');
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_BONUS_AD * bonus(sheet, 'ad');
const eShield = (rank: number, sheet: StatSheet) =>
  rankValue(E_SHIELD, rank) + E_SHIELD_BONUS_AD * bonus(sheet, 'ad') + E_SHIELD_BONUS_HP * bonus(sheet, 'health');

/** When each shotgun leg is loaded again. */
const legState = simState(() => ({ readyAt: new Array<number>(LEGS).fill(-Infinity) }));

/** An attack or Purge shot fires the first loaded leg among those that can face the target. */
function fireLeg(sim: SimApi) {
  const legs = Math.min(LEGS, Math.max(1, Math.round(sim.opt<number>(ID, 'legs'))));
  const st = sim.state(legState);
  for (let i = 0; i < legs; i++) {
    if (st.readyAt[i] > sim.t + 1e-9) continue;
    st.readyAt[i] = sim.t + legCooldown(sim.level);
    // After the hit that triggered it.
    sim.schedule(0, () => {
      if (!sim.target.targetable) return;
      sim.deal(hit(ID, 'P', 'Passive · Echoing Flames', 'physical', legDamage(sim.sheet, sim.target.maxHp), ['ability', 'aoe']));
    });
    return;
  }
}

const legsOf = (ctx: AnalyticContext) => Math.min(LEGS, Math.max(1, Math.round(ctx.opt<number>('legs'))));
const shotsOf = (rank: number) => (rank >= 5 ? W_DURATION * W_RATE : W_DURATION * W_RATE + 1);
/** Echoing Flames: each attack (Purge shots too) fires a ready leg. Followed along a combo. */
function legFires(ctx: AnalyticContext, w: AnalyticWindow) {
  const cd = legCooldown(ctx.level);
  const n = legsOf(ctx);
  const shots = shotsOf(Math.max(1, ctx.rank('W')));
  if (!w.castTimes) return Math.min(w.autos + shots * (w.castsBySlot.W ?? 0), (n * w.duration) / cd);
  const ts = [...(w.autoTimes ?? [])];
  for (const t of w.castTimes.W ?? []) for (let i = 0; i < shots; i++) ts.push(t + i / W_RATE);
  ts.sort((a, b) => a - b);
  const ready = new Array<number>(n).fill(-Infinity);
  let fires = 0;
  for (const t of ts) {
    const i = ready.findIndex((r) => r <= t + 1e-9);
    if (i < 0) continue;
    ready[i] = t + cd;
    fires++;
  }
  return fires;
}

const effect: Effect = {
  id: ID,
  name: 'Urgot',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · Echoing Flames', physical: legFires(ctx, w) * legDamage(ctx.sheet, ctx.target.maxHealth), aoe: true }],
  },
  options: [
    {
      id: 'legs',
      label: 'Shotgun legs that can face the target',
      type: 'number',
      default: 2,
      min: 1,
      max: 6,
      step: 1,
      affects: ['damage'],
      help: 'A leg fires when an attack lands in its arc, then reloads on its own cooldown. Strafing around the target brings more legs to bear.',
    },
    {
      id: 'eShield',
      label: 'Disdain (E) shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Purge keeps firing while Urgot casts (in game, Q, E and R pause it briefly).',
    'Rank 5 Purge (a toggle) is modelled as back-to-back 4 s activations.',
  ],
  hooks: {
    onAttack(sim) {
      fireLeg(sim);
    },
  },
  defense(ctx) {
    const rank = ctx.rank('E');
    if (rank <= 0 || !ctx.opt<boolean>('eShield')) return undefined;
    const shield = eShield(rank, ctx.sheet);
    return { shield, describe: () => [`Disdain shield: ${fmt(shield)}`] };
  },
};

export const urgot: ChampionKit = {
  key: 'Urgot',
  effect,
  passive: {
    name: 'Echoing Flames',
    icon: kitIcon('Urgot', 'P'),
    describe(sheet, level) {
      return [
        `Leg blast: ${fmt(legAdRatio(level) * 100)}% AD (${fmt(legAdRatio(level) * sheet.total.ad)}) + ${fmt(legHpRatio(level) * 100)}% target max health physical`,
        `Each of 6 legs reloads in ${fmt(legCooldown(level), 1)} s; attacks and Purge shots fire them`,
      ];
    },
  },
  defaultMaxOrder: ['W', 'Q', 'E'],
  // Purge fires for 4 s and Urgot can't attack meanwhile: the AA waits for it to end.
  defaultCombo: ['E', 'W', 'Q', 'AA', 'R', 'R'],
  defaultPriority: ['R', 'W', 'E', 'Q', 'AA'],
  abilities: {
    // "Fires an explosive charge that detonates after 0.3 s, dealing 25–205 (+70% AD) physical
    // damage and slowing by 45–65% for 1.25 s." Cast time 0.25 s.
    Q: {
      slot: 'Q',
      name: 'Corrosive Charge',
      icon: kitIcon('Urgot', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.schedule(Q_HIT, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Corrosive Charge', 'physical', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 1.25);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // "For 4 s Urgot fires at the nearest enemy at a fixed 3 attacks per second, each shot dealing
    // 12 (+20–34% AD) physical damage. Shots can't crit and apply on-hit effects at 50%. Rank 5:
    // lasts indefinitely (toggle)." Cooldown 12/9/6/3/0 s, starting after the effect ends.
    // Urgot can't basic attack while Purge is active; shots trigger Echoing Flames.
    W: {
      slot: 'W',
      name: 'Purge',
      icon: kitIcon('Urgot', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      // No lockout in the simulation (abilities can be cast during Purge; attacks are blocked).
      // Without `sim` (analytical DPS bookkeeping) it reports the firing time, so the autos
      // Purge replaces aren't counted on top of its shots.
      // ENGINE-GAP: analytical DPS only subtracts autos lost to lockout, not to blockAttacks.
      lockout: (_rank, _sheet, sim) => (sim ? 0 : W_DURATION),
      analytic: {
        // Shots for 4 s, with on-hit effects at 50%; no attacks meanwhile.
        damage: (rank, ctx) => ({ physical: shotsOf(rank) * boltDamage(rank, ctx.sheet) }),
        hits: 0,
        attacks: (rank) => shotsOf(rank),
        onHitScale: W_ON_HIT,
        attackSpacing: 1 / W_RATE,
        // Attacks wait, casting doesn't.
        lockout: () => 0,
        blocksAttacks: () => W_DURATION,
        cycleExtra: () => W_DURATION,
      },
      cast(sim, rank) {
        // Post-effect cooldown.
        sim.setCooldownRemaining('W', sim.cooldownRemaining('W') + W_DURATION);
        sim.blockAttacks(W_DURATION);
        // 13 shots over 4 s (wiki); the rank 5 toggle repeats 4 s windows, 12 shots each, so
        // back-to-back activations keep the 3 per second rate.
        const shots = rank >= 5 ? W_DURATION * W_RATE : W_DURATION * W_RATE + 1;
        for (let i = 0; i < shots; i++)
          sim.schedule(i / W_RATE, () => {
            if (!sim.target.targetable) return;
            sim.strike(hit(ID, 'W', 'W · Purge', 'physical', boltDamage(rank, sim.sheet), ['basic']), { onHitScale: W_ON_HIT }); // applies on-hit and on-attack effects (wiki)
          });
      },
      describe(rank, sheet) {
        const shots = rank >= 5 ? W_DURATION * W_RATE : W_DURATION * W_RATE + 1;
        return [
          `Per shot: ${fmt(boltDamage(rank, sheet))} physical, 3 per second, on-hit at 50%`,
          rank >= 5 ? 'Toggle: fires continuously' : `${shots} shots over 4 s: ${fmt(shots * boltDamage(rank, sheet))}`,
        ];
      },
    },
    // "Urgot charges, gaining a 55–135 (+135% bonus AD)(+13.5% bonus health) shield for 4 s. The
    // first champion hit takes 90–210 (+100% bonus AD) physical damage and is stunned for 1.5 s."
    // Cast time 0.45 s.
    E: {
      slot: 'E',
      name: 'Disdain',
      icon: kitIcon('Urgot', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST + E_DASH,
      analytic: {
        damage: (rank, ctx) => ({ physical: eDamage(rank, ctx.sheet) }),
        cc: 1,
        immobilize: 1,
        dash: 1,
        restore: (rank, ctx) => [{ type: 'shield', amount: eShield(rank, ctx.sheet), inEhp: ctx.opt<boolean>('eShield') }],
      },
      cast(sim, rank) {
        shield(sim, 'Urgot', 'E', 'E · Disdain', eShield(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'eShield') });
        sim.schedule(E_CAST, () => sim.dash());
        sim.schedule(E_CAST + E_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Disdain', 'physical', eDamage(rank, sim.sheet)));
          sim.applyCC('stun', 1.5);
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDamage(rank, sheet))}; shield ${fmt(eShield(rank, sheet))} for 4 s`];
      },
    },
    // "The chem-drill deals 100/225/350 (+50% bonus AD) physical damage. Below 25% max health the
    // target can be executed: recast within 4 s to suppress them for 1.5 s, then execute them."
    // Cast time 0.5 s.
    R: {
      slot: 'R',
      name: 'Fear Beyond Death',
      icon: kitIcon('Urgot', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        // A use: the drill, then the execute when the target is below 25% (at the recast, in a combo).
        damage: (rank, ctx, w) => {
          const rs = w.castTimes?.R;
          let execute = 0;
          if (rs && rs.length >= 2) {
            const hp = ctx.targetHpAt(rs[1]);
            execute = hp > 0 && hp <= R_THRESHOLD ? ctx.targetHpAt(rs[1] + R_CHANNEL) * ctx.target.maxHealth : 0;
          } else if (!rs) execute = (ctx.targetBelow(R_THRESHOLD) * R_THRESHOLD * ctx.target.maxHealth) / 2;
          return [
            { source: 'R · Fear Beyond Death', physical: rDamage(rank, ctx.sheet) },
            { source: 'R · Execute', true: execute },
          ];
        },
        cc: 2,
        immobilize: 1,
      },
      cast(sim, rank) {
        // The drill's flight is folded into the cast time (it lands as the cast ends).
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Fear Beyond Death', 'physical', rDamage(rank, sim.sheet)));
          sim.applyCC('slow', R_WINDOW);
        });
      },
      recast: {
        window: R_WINDOW,
        canRecast: (sim) => sim.target.hp > 0 && sim.target.hp <= R_THRESHOLD * sim.target.maxHp,
        lockout: () => R_CHANNEL,
        cast(sim) {
          // Also checked here: analytical mode presses the recast without cast conditions.
          if (!(sim.target.hp > 0 && sim.target.hp <= R_THRESHOLD * sim.target.maxHp)) return;
          sim.applyCC('suppress', R_CHANNEL);
          sim.target.untargetableUntil = sim.t + R_CHANNEL;
          sim.schedule(R_CHANNEL, () => {
            const hp = sim.target.hp;
            if (hp > 0) sim.deal(hit(ID, 'R', 'R · Execute', 'true', hp));
          });
        },
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(rDamage(rank, sheet))}`, 'Recast below 25% max health: execute after 1.5 s'];
      },
    },
  },
};
