/**
 * Heimerdinger — numbers from CommunityDragon game data (reference/kits/Heimerdinger.json, 16.24),
 * turret attack speeds from CommunityDragon heimertyellow/heimertblue.bin, mechanics from the League Wiki.
 */
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Heimerdinger';

// H-28G Evolution Turret
const Q_ATTACK = [7, 11, 15, 19, 23];
const Q_BEAM = [40, 60, 80, 100, 120];
const Q_MAX_TURRETS = 3;
const Q_KIT_RECHARGE = 20;
// Turret attack speed: wiki 1.75 (effective; the CDragon heimertyellow.bin base attackSpeed 1.25 is before its attack-delay modifier).
const TURRET_AS = 1.75;
const CAST = 0.25;

// Hextech Micro-Rockets
const W_FIRST = [50, 75, 100, 125, 150];
const W_EXTRA = [10, 15, 20, 25, 30];
const W_CD = [11, 10, 9, 8, 7];
const W_ROCKETS = 5;
const W_BEAM_CHARGE = 0.2; // per rocket hitting a champion

// CH-2 Electron Storm Grenade
const E_BASE = [60, 100, 140, 180, 220];
const E_CD = 11;
const E_STUN = 1.5;

// UPGRADE!!!
const R_CD = [100, 85, 70];
const RQ_ATTACK = [80, 100, 120];
const RQ_BEAM = [100, 140, 180];
// Apex turret attack speed: wiki 1.05 (effective; CDragon heimertblue.bin base attackSpeed 1.25).
const RQ_AS = 1.05;
const RQ_DURATION = 8;
const RQ_BEAM_PER_SECOND = 0.125;
const RQ_BEAM_PER_ATTACK = 0.2;
const RW_FIRST = [135, 180, 225];
const RW_WAVE1 = [32, 45, 58]; // rockets 2–5
const RW_LATER = [16, 22.5, 29]; // rockets 6–20: half of RW_WAVE1, +6% AP (CDragon {f058914b})
const RW_WAVES = 4;
const RE_BASE = [100, 200, 300];

const turretAttack = (rank: number, s: StatSheet) => rankValue(Q_ATTACK, rank) + 0.35 * s.total.ap;
const turretBeam = (rank: number, s: StatSheet) => rankValue(Q_BEAM, rank) + 0.55 * s.total.ap;
const wFirst = (rank: number, s: StatSheet) => rankValue(W_FIRST, rank) + 0.55 * s.total.ap;
const wExtra = (rank: number, s: StatSheet) => rankValue(W_EXTRA, rank) + 0.12 * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + 0.6 * s.total.ap;
const apexAttack = (rank: number, s: StatSheet) => rankValue(RQ_ATTACK, rank) + 0.35 * s.total.ap;
const apexBeam = (rank: number, s: StatSheet) => rankValue(RQ_BEAM, rank) + 0.7 * s.total.ap;
const rwFirst = (rank: number, s: StatSheet) => rankValue(RW_FIRST, rank) + 0.45 * s.total.ap;
const rwWave1 = (rank: number, s: StatSheet) => rankValue(RW_WAVE1, rank) + 0.12 * s.total.ap;
const rwLater = (rank: number, s: StatSheet) => rankValue(RW_LATER, rank) + 0.06 * s.total.ap;
const reDamage = (rank: number, s: StatSheet) => rankValue(RE_BASE, rank) + 0.6 * s.total.ap;

/** Rocket Swarm damage to one champion with `n` of each wave's 5 rockets hitting. */
const rwTotal = (rank: number, s: StatSheet, n: number) =>
  n <= 0 ? 0 : rwFirst(rank, s) + (n - 1) * rwWave1(rank, s) + (RW_WAVES - 1) * n * rwLater(rank, s);

/** Beam charge (0–1) of each H-28G turret on the field. */
const st = simState((sim) => ({
  charges: Array.from({ length: sim.rank('Q') > 0 ? turretOption(sim) : 0 }, () => 0),
}));

const turretOption = (sim: SimApi) => Math.min(Q_MAX_TURRETS, Math.max(0, Math.round(sim.opt<number>(ID, 'turrets'))));
const rockets = (sim: SimApi) => Math.min(W_ROCKETS, Math.max(1, Math.round(sim.opt<number>(ID, 'wRockets'))));

/** A champion hit charges every turret's beam; full turrets fire it. */
function chargeBeams(sim: SimApi, amount: number) {
  const turrets = sim.state(st).charges;
  const rank = sim.rank('Q');
  for (let i = 0; i < turrets.length; i++) {
    turrets[i] = Math.min(1, turrets[i] + amount);
    if (turrets[i] < 1 - 1e-9) continue;
    turrets[i] = 0;
    if (sim.target.targetable) sim.deal(hit(ID, 'Q', 'Q · Turret beam', 'magic', turretBeam(rank, sim.sheet), ['ability', 'aoe']));
  }
}

function hitW(sim: SimApi, rank: number) {
  if (!sim.target.targetable) return;
  const n = rockets(sim);
  sim.deal(hit(ID, 'W', 'W · Micro-Rockets', 'magic', wFirst(rank, sim.sheet)));
  if (n > 1) sim.deal(hit(ID, 'W', 'W · Micro-Rockets (extra)', 'magic', (n - 1) * wExtra(rank, sim.sheet)));
  chargeBeams(sim, n * W_BEAM_CHARGE);
}

function hitE(sim: SimApi, raw: number, source: string, slot: string) {
  if (!sim.target.targetable) return;
  sim.deal(hit(ID, slot, source, 'magic', raw, ['ability', 'aoe']));
  sim.applyCC('stun', E_STUN);
  chargeBeams(sim, 1);
}

/** H-28Q Apex Turret: 8 s of attacks (1.05/s); its beam charges 12.5%/s + 20% per attack. */
function apexTurret(sim: SimApi, rank: number) {
  const until = sim.t + RQ_DURATION;
  const interval = 1 / RQ_AS;
  let charge = 0;
  const attack = () => {
    if (sim.t > until + 1e-9) return;
    if (sim.target.targetable) {
      sim.deal(hit(ID, 'R', 'R · Apex Turret', 'magic', apexAttack(rank, sim.sheet), ['ability', 'proc']));
      sim.applyCC('slow', 1);
      charge += RQ_BEAM_PER_ATTACK + RQ_BEAM_PER_SECOND * interval;
      if (charge >= 1) {
        charge = 0;
        sim.deal(hit(ID, 'R', 'R · Apex Beam', 'magic', apexBeam(rank, sim.sheet), ['ability', 'aoe']));
      }
    }
    sim.schedule(interval, attack, 'dot');
  };
  // Scheduled as 'dot' so the global "damage after the combo" setting covers the turret.
  sim.schedule(interval, attack, 'dot');
}

const turretsOf = (ctx: AnalyticContext) => (ctx.rank('Q') > 0 ? Math.min(Q_MAX_TURRETS, Math.max(0, Math.round(ctx.opt<number>('turrets')))) : 0);
const rocketsOf = (ctx: AnalyticContext) => Math.min(W_ROCKETS, Math.max(1, Math.round(ctx.opt<number>('wRockets'))));
const rSpell = (ctx: AnalyticContext) => ctx.opt<string>('rSpell');
/** Beam charge per turret: 20% per Micro-Rocket hit, a full charge per Electron Storm or upgraded W/E. */
const beamCharge = (ctx: AnalyticContext, w: AnalyticWindow) =>
  (w.castsBySlot.W ?? 0) * rocketsOf(ctx) * W_BEAM_CHARGE + (w.castsBySlot.E ?? 0) + (rSpell(ctx) !== 'Q' ? (w.castsBySlot.R ?? 0) : 0);
/** Apex Turret: 8 s at 1.05 attacks a second; a beam per full charge (20% per attack + 12.5% a second). */
const apexAttacks = Math.floor(RQ_DURATION * RQ_AS + 1e-9);
const apexBeams = Math.floor(apexAttacks * (RQ_BEAM_PER_ATTACK + RQ_BEAM_PER_SECOND / RQ_AS) + 1e-9);

const effect: Effect = {
  id: ID,
  name: 'Heimerdinger',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const n = turretsOf(ctx);
      if (!n) return {};
      const attacks = w.fresh ? Math.floor(w.duration * TURRET_AS) : w.duration * TURRET_AS;
      const beams = n * (w.fresh ? Math.floor(beamCharge(ctx, w) + 1e-9) : beamCharge(ctx, w));
      return [
        { source: 'Q · Turret attacks', magic: n * attacks * turretAttack(ctx.rank('Q'), ctx.sheet) },
        { source: 'Q · Turret beam', magic: beams * turretBeam(ctx.rank('Q'), ctx.sheet), aoe: true },
      ];
    },
  },
  options: [
    {
      id: 'turrets',
      label: 'H-28G turrets set up and attacking the target',
      type: 'number',
      default: 3,
      min: 0,
      max: Q_MAX_TURRETS,
      step: 1,
      affects: ['damage'],
      help: 'Turrets placed before the fight; they attack for its whole length. Q adds one (max 3).',
    },
    {
      id: 'wRockets',
      label: 'Micro-Rockets hitting the target (of 5)',
      type: 'number',
      default: 5,
      min: 1,
      max: W_ROCKETS,
      step: 1,
      affects: ['damage'],
      help: 'Each rocket on a champion also charges the turrets’ beams 20%. Upgraded: per wave.',
    },
    {
      id: 'rSpell',
      label: 'UPGRADE!!! empowers',
      type: 'select',
      default: 'W',
      choices: [
        { value: 'Q', label: 'Q: H-28Q Apex Turret' },
        { value: 'W', label: 'W: Hextech Rocket Swarm' },
        { value: 'E', label: 'E: CH-3X Lightning Grenade' },
      ],
      affects: ['damage'],
    },
  ],
  notes: [
    'Turret beams fire only from Micro-Rockets and Electron Storm hits (their slow passive charge is ignored).',
    'Casting UPGRADE!!! casts the chosen upgraded spell at once.',
  ],
  hooks: {
    // The H-28G turrets attack throughout the fight.
    periodic: {
      interval: 1 / TURRET_AS,
      fn(sim) {
        const rank = sim.rank('Q');
        if (rank <= 0 || !sim.target.targetable) return;
        const n = sim.state(st).charges.length;
        for (let i = 0; i < n; i++)
          sim.deal(hit(ID, 'Q', 'Q · Turret attacks', 'magic', turretAttack(rank, sim.sheet), ['ability', 'proc']));
      },
    },
  },
};

export const heimerdinger: ChampionKit = {
  key: 'Heimerdinger',
  effect,
  passive: {
    name: 'Hextech Affinity',
    icon: kitIcon('Heimerdinger', 'P'),
    describe() {
      return ['Move speed near allied towers and his turrets (not part of any metric).'];
    },
  },
  defaultMaxOrder: ['W', 'Q', 'E'],
  defaultCombo: ['E', 'R', 'AA', 'AA'],
  defaultPriority: ['R', 'E', 'W', 'Q', 'AA'],
  abilities: {
    // "Heimerdinger places a turret (up to 3; Turret Kits recharge every 20 s) that attacks for 7–23
    // (+35% AP) magic damage and fires a beam for 40–120 (+55% AP) magic damage when fully charged."
    Q: {
      slot: 'Q',
      name: 'H-28G Evolution Turret',
      icon: kitIcon('Heimerdinger', 'Q'),
      maxRank: 5,
      targetsEnemy: false,
      // ENGINE-GAP: no ammo system; the Turret Kit recharge stands in for the cooldown.
      cooldown: () => Q_KIT_RECHARGE,
      lockout: () => CAST,
      analytic: { damage: () => ({}), hits: 0, period: () => Infinity },
      canCast: (sim) => sim.state(st).charges.length < Q_MAX_TURRETS,
      cast(sim) {
        const turrets = sim.state(st).charges;
        if (turrets.length < Q_MAX_TURRETS) turrets.push(0);
      },
      describe(rank, sheet) {
        return [
          `Turret attacks: ${fmt(turretAttack(rank, sheet))} magic, ${TURRET_AS} per second`,
          `Beam: ${fmt(turretBeam(rank, sheet))} magic (charged by W and E hits)`,
        ];
      },
    },
    // "Fires 5 rockets: the first deals 50–150 (+55% AP), the rest 10–30 (+12% AP) each to the same
    // champion (90–270 (+103% AP) total). Each champion hit charges turret beams 20%."
    W: {
      slot: 'W',
      name: 'Hextech Micro-Rockets',
      icon: kitIcon('Heimerdinger', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: wFirst(rank, ctx.sheet) + (rocketsOf(ctx) - 1) * wExtra(rank, ctx.sheet) }),
        hits: (_rank, ctx) => rocketsOf(ctx),
      },
      cast(sim, rank) {
        sim.schedule(CAST, () => hitW(sim, rank));
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wFirst(rank, sheet))} + 4 × ${fmt(wExtra(rank, sheet))} = ${fmt(wFirst(rank, sheet) + 4 * wExtra(rank, sheet))}`];
      },
    },
    // "Lobs a grenade dealing 60–220 (+60% AP) magic damage, stunning for 1.5 s at the center.
    // A champion hit fully charges turret beams."
    E: {
      slot: 'E',
      name: 'CH-2 Electron Storm Grenade',
      icon: kitIcon('Heimerdinger', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(CAST, () => hitE(sim, eDamage(rank, sim.sheet), 'E · Electron Storm', 'E'));
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}, 1.5 s stun; fully charges turret beams`];
      },
    },
    // "The next spell is upgraded. Apex Turret: 8 s, attacks for 80–120 (+35% AP), beam 100–180
    // (+70% AP). Rocket Swarm: 4 waves of 5 rockets, 503–892 (+183% AP) to one champion. Lightning
    // Grenade: bounces 3 times for 100–300 (+60% AP), once per champion." The upgraded spell uses its
    // slot's cooldown; UPGRADE!!!'s cooldown starts on it.
    R: {
      slot: 'R',
      name: 'UPGRADE!!!',
      icon: kitIcon('Heimerdinger', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => CAST,
      analytic: {
        // The chosen upgraded spell.
        damage: (rank, ctx) => {
          const spell = rSpell(ctx);
          if (spell === 'Q')
            return [
              { source: 'R · Apex Turret', magic: apexAttacks * apexAttack(rank, ctx.sheet) },
              { source: 'R · Apex Beam', magic: apexBeams * apexBeam(rank, ctx.sheet), aoe: true },
            ];
          if (spell === 'E') return [{ source: 'R · Lightning Grenade', magic: reDamage(rank, ctx.sheet), aoe: true }];
          return [{ source: 'R · Rocket Swarm', magic: rwTotal(rank, ctx.sheet, rocketsOf(ctx)) }];
        },
        cc: 1,
      },
      canCast(sim) {
        const spell = sim.opt<string>(ID, 'rSpell');
        return spell === 'Q' || sim.cooldownRemaining(spell === 'E' ? 'E' : 'W') <= 0;
      },
      cast(sim, rank) {
        const spell = sim.opt<string>(ID, 'rSpell');
        if (spell === 'Q') {
          sim.schedule(CAST, () => apexTurret(sim, rank));
        } else if (spell === 'E') {
          sim.setCooldown('E', E_CD);
          sim.schedule(CAST, () => hitE(sim, reDamage(rank, sim.sheet), 'R · Lightning Grenade', 'R'));
        } else {
          sim.setCooldown('W', rankValue(W_CD, Math.max(1, sim.rank('W'))));
          sim.schedule(CAST, () => {
            if (!sim.target.targetable) return;
            const n = rockets(sim);
            sim.deal(hit(ID, 'R', 'R · Rocket Swarm', 'magic', rwFirst(rank, sim.sheet)));
            const rest = rwTotal(rank, sim.sheet, n) - rwFirst(rank, sim.sheet);
            if (rest > 0) sim.deal(hit(ID, 'R', 'R · Rocket Swarm (extra)', 'magic', rest));
            chargeBeams(sim, 1);
          });
        }
      },
      describe(rank, sheet) {
        return [
          `Apex Turret: ${fmt(apexAttack(rank, sheet))} per attack (${RQ_AS}/s, 8 s), beam ${fmt(apexBeam(rank, sheet))}`,
          `Rocket Swarm: ${fmt(rwTotal(rank, sheet, W_ROCKETS))} to one champion · Lightning Grenade: ${fmt(reDamage(rank, sheet))}`,
        ];
      },
    },
  },
};
