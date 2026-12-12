/**
 * Fizz — numbers from CommunityDragon game data (reference/kits/Fizz.json, 16.24),
 * mechanics from the League Wiki.
 */
import { covered, uptime } from '../../engine/analytic';
import { attacksPerSecond, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Fizz';

// Nimble Fighter: each damage instance reduced by 4 (+1% AP), at most 50%.
const P_DR = 4;
const P_DR_AP = 0.01;

const Q_BASE = [10, 25, 40, 55, 70];
const Q_CD = [8, 7.5, 7, 6.5, 6];
const Q_DASH = 0.25; // the wiki gives no dash speed; ~550 units at ~2000+ speed

const W_DOT = [30, 45, 60, 75, 90]; // total over 3 s
const W_DOT_AP = 0.25;
const W_DOT_TICKS = 6; // DoTTicksPerSecond 2 × BleedDuration 3
const W_DOT_INTERVAL = 0.5;
const W_DOT_DURATION = 3;
const W_ACTIVE = [50, 75, 100, 125, 150];
const W_ACTIVE_AP = 0.45;
const W_ACTIVE_WINDOW = 4;
const W_ONHIT = [20, 25, 30, 35, 40];
const W_ONHIT_AP = 0.3;
const W_ONHIT_DURATION = 5;
const W_CD = [7, 6, 5, 4, 3];

const E_BASE = [80, 130, 180, 230, 280];
const E_AP = 0.95;
const E_CD = [16, 14, 12, 10, 8];
const E_PLAYFUL = 1.25; // 0.75 s balancing on the trident + 0.5 s hop down

const R_BASE = [180, 300, 420];
const R_AP = 0.6;
const R_CD = [120, 100, 80];
const R_CAST = 0.25;
const R_DETONATION = 2;
const R_LURE_SPEED = 1300;
/** Shark size by lure flight distance: damage multiplier (MidDamageMulti / LargeDamageMulti) and a typical distance. */
const SHARKS: Record<string, { mult: number; distance: number; label: string }> = {
  guppy: { mult: 1, distance: 400, label: 'Guppy (under 455 units)' },
  chomper: { mult: 1.25, distance: 700, label: 'Chomper (455–910 units)' },
  gigalodon: { mult: 1.5, distance: 1000, label: 'Gigalodon (over 910 units)' },
};

const qMagic = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + 0.55 * sheet.total.ap;
const wTick = (rank: number, sheet: StatSheet) => (rankValue(W_DOT, rank) + W_DOT_AP * sheet.total.ap) / W_DOT_TICKS;
const wActive = (rank: number, sheet: StatSheet) => rankValue(W_ACTIVE, rank) + W_ACTIVE_AP * sheet.total.ap;
const wOnHit = (rank: number, sheet: StatSheet) => rankValue(W_ONHIT, rank) + W_ONHIT_AP * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap;
const rSmall = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AP * sheet.total.ap;

/**
 * Bleed: refreshed by each attack, ticking every 0.5 s while active. W active: pending
 * empowered attack (by cast time) and the on-hit window that follows it.
 */
const st = simState(() => ({ bleedUntil: -1, ticking: false, wPendingAt: -1, wExpires: -1, onHitUntil: -1 }));

function bleedTick(sim: SimApi) {
  const s = sim.state(st);
  if (sim.t > s.bleedUntil + 1e-9 || !sim.target.targetable) {
    s.ticking = false;
    return;
  }
  sim.deal(hit(ID, 'W', 'W · Seastone Trident (bleed)', 'magic', wTick(sim.rank('W'), sim.sheet), ['dot', 'proc']));
  if (sim.t + W_DOT_INTERVAL > s.bleedUntil + 1e-9) s.ticking = false;
  else sim.schedule(W_DOT_INTERVAL, () => bleedTick(sim), 'dot');
}

function wEmpowered(sim: SimApi, rank: number) {
  const s = sim.state(st);
  s.wPendingAt = -1;
  sim.restartCooldown('W'); // cooldown starts after the empowered attack (wiki)
  // Assumes the empowered attack doesn't kill: attacks gain bonus on-hit damage for 5 s.
  s.onHitUntil = sim.t + W_ONHIT_DURATION;
  return hit(ID, 'W', 'W · Seastone Trident', 'magic', wActive(rank, sim.sheet), ['ability']);
}

const shark = (ctx: AnalyticContext) => SHARKS[ctx.opt<string>('shark')] ?? SHARKS.chomper;

const effect: Effect = {
  id: ID,
  name: 'Fizz',
  kind: 'kit',
  analytic: {
    onHit: true,
    damage: (ctx, w) => {
      const rank = ctx.rank('W');
      if (rank <= 0) return {};
      // Attacks bleed (ticks every 0.5 s for 3 s); after the active, attacks deal bonus damage for 5 s.
      const bleed = (covered(w.attacks, w, W_DOT_DURATION) / W_DOT_INTERVAL) * wTick(rank, ctx.sheet);
      const after = Math.max(0, w.autos - (w.castsBySlot.W ?? 0)) * uptime(w.castsBySlot.W ?? 0, w, W_ONHIT_DURATION);
      return [
        { source: 'W · Seastone Trident (bleed)', magic: bleed, onHit: false },
        { source: 'W · Seastone Trident (on-hit)', magic: after * wOnHit(rank, ctx.sheet) },
      ];
    },
  },
  options: [
    {
      id: 'shark',
      label: 'Chum the Waters shark size',
      type: 'select',
      default: 'chomper',
      choices: Object.entries(SHARKS).map(([value, s]) => ({ value, label: s.label })),
      affects: ['damage'],
      help: 'The farther the lure flies before it hooks the target, the bigger the shark: 100% / 125% / 150% damage.',
    },
  ],
  notes: [
    'Playful / Trickster is modelled as Playful: damage on landing 1.25 s after the cast.',
    'Seastone Trident’s empowered attack is assumed not to kill (its on-hit bonus follows).',
    'Nimble Fighter’s flat damage reduction per hit is not counted in eHP.',
  ],
  hooks: {
    onAttack(sim, h) {
      const rank = sim.rank('W');
      if (rank <= 0) return;
      const s = sim.state(st);
      // Passive: attacks (and Urchin Strike, which applies on-hit) make the target bleed.
      s.bleedUntil = sim.t + W_DOT_DURATION;
      if (!s.ticking) {
        s.ticking = true;
        sim.schedule(W_DOT_INTERVAL, () => bleedTick(sim), 'dot');
      }
      if (h.basic && s.wPendingAt >= 0 && sim.t <= s.wExpires + 1e-9) {
        h.addOnHit(wEmpowered(sim, rank));
        return;
      }
      if (sim.t <= s.onHitUntil + 1e-9)
        h.addOnHit(hit(ID, 'W', 'W · Seastone Trident (on-hit)', 'magic', wOnHit(rank, sim.sheet), ['onHit']));
    },
  },
  // ENGINE-GAP: Nimble Fighter reduces each damage instance by a flat 4 (+1% AP); eHP has no
  // per-instance flat reduction, so it isn't counted.
};

export const fizz: ChampionKit = {
  key: 'Fizz',
  effect,
  passive: {
    name: 'Nimble Fighter',
    icon: kitIcon('Fizz', 'P'),
    describe(sheet) {
      return [`Ghosted; takes ${fmt(P_DR + P_DR_AP * sheet.total.ap, 1)} less damage from each instance (at most 50%).`];
    },
  },
  defaultMaxOrder: ['E', 'W', 'Q'],
  // Shark first (it erupts 2 s later), dash in, reset the attack with W, hop out and back.
  defaultCombo: ['R', 'Q', 'W', 'AA', 'E', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'E', 'AA'],
  abilities: {
    // "Fizz dashes through the target enemy, dealing 100% AD physical damage and applying
    // on-hit effects, plus 10–70 (+55% AP) magic damage."
    Q: {
      slot: 'Q',
      name: 'Urchin Strike',
      icon: kitIcon('Fizz', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_DASH,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'Q · Urchin Strike (physical)', physical: ctx.sheet.total.ad, basic: true },
          { source: 'Q · Urchin Strike', magic: qMagic(rank, ctx.sheet) },
        ],
        attacks: 1,
        dash: 1,
      },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(Q_DASH, () => {
          if (!sim.target.targetable) return;
          // The physical part can't crit.
          sim.strike(hit(ID, 'Q', 'Q · Urchin Strike (physical)', 'physical', sim.sheet.total.ad, ['basic']), { isAttack: false });
          sim.deal(hit(ID, 'Q', 'Q · Urchin Strike', 'magic', qMagic(rank, sim.sheet)));
        });
      },
      describe(rank, sheet) {
        return [`${fmt(sheet.total.ad)} physical (applies on-hit) + ${fmt(qMagic(rank, sheet))} magic`];
      },
    },
    // "Passive: attacks bleed for 30–90 (+25% AP) magic damage over 3 s. Active: the next attack
    // within 4 s deals 50–150 (+45% AP) bonus magic damage and resets the attack timer; if it
    // doesn't kill, attacks deal 20–40 (+30% AP) on-hit magic damage for 5 s."
    W: {
      slot: 'W',
      name: 'Seastone Trident',
      icon: kitIcon('Fizz', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: wActive(rank, ctx.sheet) }),
        resets: 1,
        cycleExtra: (_rank, ctx) => 0.25 / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const castAt = sim.t;
        s.wPendingAt = castAt;
        s.wExpires = castAt + W_ACTIVE_WINDOW;
        sim.resetAttack();
        // No attack within one attack period (combo without AA, analytical mode): count the
        // empowered damage anyway, as if the attack landed.
        sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
          if (s.wPendingAt !== castAt || !sim.target.targetable) return;
          sim.deal(wEmpowered(sim, rank));
        });
      },
      describe(rank, sheet) {
        return [
          `Bleed: ${fmt(wTick(rank, sheet) * W_DOT_TICKS)} magic over 3 s`,
          `Empowered attack: +${fmt(wActive(rank, sheet))} magic, then +${fmt(wOnHit(rank, sheet))} on-hit for 5 s`,
        ];
      },
    },
    // "Playful: Fizz hops onto his trident (untargetable 0.75 s), then lands dealing 80–280
    // (+95% AP) magic damage and slowing. Trickster (recast): slam down early for the same damage."
    E: {
      slot: 'E',
      name: 'Playful / Trickster',
      icon: kitIcon('Fizz', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_PLAYFUL,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1, dash: 1, cycleExtra: () => E_PLAYFUL },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(E_PLAYFUL, () => {
          sim.restartCooldown('E'); // cooldown starts post-effect (wiki)
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Playful', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 2);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}`];
      },
    },
    // "A lure attaches to the first champion hit; 2 s later a shark erupts, dealing 180/300/420
    // (+60% AP) magic damage (Guppy), ×1.25 (Chomper) or ×1.5 (Gigalodon) by flight distance,
    // and knocking the holder up for 1 s."
    R: {
      slot: 'R',
      name: 'Chum the Waters',
      icon: kitIcon('Fizz', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rSmall(rank, ctx.sheet) * shark(ctx).mult }), aoe: true, cc: 2, immobilize: 1 },
      cast(sim, rank) {
        const shark = SHARKS[sim.opt<string>(ID, 'shark')] ?? SHARKS.chomper;
        const flight = shark.distance / R_LURE_SPEED;
        sim.schedule(R_CAST + flight, () => {
          if (!sim.target.targetable) return;
          sim.applyCC('slow', R_DETONATION);
          sim.schedule(R_DETONATION, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'R', 'R · Chum the Waters', 'magic', rSmall(rank, sim.sheet) * shark.mult, ['ability', 'aoe']));
            sim.applyCC('knockup', 1);
          });
        });
      },
      describe(rank, sheet) {
        const d = rSmall(rank, sheet);
        return [`Magic damage: ${fmt(d)} / ${fmt(d * 1.25)} / ${fmt(d * 1.5)} (Guppy / Chomper / Gigalodon)`];
      },
    },
  },
};
