/**
 * Shaco — values from CommunityDragon shaco.bin.json (reference/kits/Shaco.json, 16.24),
 * mechanics from the League Wiki (V26.24).
 */
import { critFactor, procs } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, totalCritDamage, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Shaco';

/** Backstab can't affect the same target again for 3 s (CDragon PerUnitCD; wiki patch V6.22). */
const BACKSTAB_CD = 3;

const Q_BASE = [25, 35, 45, 55, 65];
const Q_CD = [13, 12.5, 12, 11.5, 11];
const Q_STEALTH = [2.5, 2.75, 3, 3.25, 3.5];
/** The empowered attack may start up to 0.25 s after stealth ends (CDragon ExtraAATime). */
const Q_EXTRA_AA_TIME = 0.25;
const Q_BLINK_DELAY = 0.125;
/** Backstab crit from Deceive: 1 + 60% × (crit damage − 1) (CDragon NonCritBackstabMod). */
const Q_CRIT_EFFECTIVENESS = 0.6;

const W_ST_BASE = [25, 40, 55, 70, 85];
const W_FEAR = [0.5, 0.75, 1, 1.25, 1.5];
const W_ARM = 2;
const BOX_INTERVAL = 0.5;
/** A sprung box stays 5 s, firing every 0.5 s. */
const BOX_MAX_ATTACKS = 10;

const E_BASE = [70, 95, 120, 145, 170];
const EXECUTE_THRESHOLD = 0.3;
const EXECUTE_MULT = 1.5;

const R_CD = [100, 90, 80];
const R_EXPLOSION = [150, 225, 300];
const R_MINIBOX_ST = [25, 50, 75];
const R_CLONE_AD = 0.6;
const R_CLONE_LIFETIME = 18;
const R_MINIBOXES = 3;
const R_MINIBOX_FEAR = 1;
/** Mini-boxes live 6 s (CDragon BoxLifetime). */
const MINIBOX_MAX_ATTACKS = 12;
const CAST = 0.25;

/** Total crit damage as a multiplier (1.75 + bonus). */
const critDamage = (s: StatSheet) => totalCritDamage(s);
const critChance = (s: StatSheet) => Math.min(1, Math.max(0, s.total.critChance / 100));
/** Expected multiplier of the Deceive attack from behind: a rolled crit uses full crit damage. */
export function deceiveCritMultiplier(s: StatSheet) {
  const full = critDamage(s);
  const backstab = 1 + Q_CRIT_EFFECTIVENESS * (full - 1);
  const c = critChance(s);
  return c * full + (1 - c) * backstab;
}

export const backstabDamage = (s: StatSheet, level: number) => byLevel(20, 35, level) + 0.2 * bonus(s, 'ad');
const shivBackstab = (s: StatSheet, level: number) => byLevel(15, 30, level) + 0.1 * bonus(s, 'ad') + 0.1 * s.total.ap;
const qBonus = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.6 * bonus(s, 'ad');
const boxAttack = (rank: number, s: StatSheet) => rankValue(W_ST_BASE, rank) + 0.15 * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + 0.8 * bonus(s, 'ad') + 0.6 * s.total.ap;
const explosion = (rank: number, s: StatSheet) => rankValue(R_EXPLOSION, rank) + 0.7 * s.total.ap;
const miniBoxAttack = (rank: number, s: StatSheet) => rankValue(R_MINIBOX_ST, rank) + 0.15 * s.total.ap;

const st = simState(() => ({
  /** Deceive's stealth (plus the 0.25 s grace for the empowered attack); -1 = not stealthed. */
  stealthUntil: -1,
  qRank: 0,
  /** Backstab's per-target cooldown. */
  backstabReadyAt: 0,
  /** Hallucinate clone: summon generation (stops an older clone's loop). */
  cloneGen: 0,
}));

/** Breaks Deceive's stealth if active; Deceive's cooldown starts when its effect ends. */
function breakStealth(sim: SimApi): boolean {
  const s = sim.state(st);
  if (sim.t > s.stealthUntil) return false;
  s.stealthUntil = -1;
  sim.setCooldown('Q', rankValue(Q_CD, s.qRank));
  return true;
}

/** Is this attack / Shiv from behind? Depends on the 'behind' option. */
function fromBehind(sim: SimApi, stealthed: boolean) {
  const mode = sim.opt<string>(ID, 'behind');
  return mode === 'always' || (mode === 'stealth' && stealthed);
}

/** Uses Backstab's per-target cooldown if it is ready. */
function takeBackstab(sim: SimApi): boolean {
  const s = sim.state(st);
  if (sim.t + 1e-9 < s.backstabReadyAt) return false;
  s.backstabReadyAt = sim.t + BACKSTAB_CD;
  return true;
}

/** `n` box attacks on the target, 0.5 s apart starting now. Scheduled as 'dot' (pet damage after the combo). */
function boxAttacks(sim: SimApi, n: number, source: string, slot: 'W' | 'R', raw: () => number) {
  for (let j = 0; j < n; j++)
    sim.schedule(
      j * BOX_INTERVAL,
      () => {
        if (sim.target.targetable) sim.deal(hit(ID, slot, source, 'magic', raw(), ['ability', 'aoe']));
      },
      'dot',
    );
}

const boxAttackCount = (sim: SimApi, max: number) =>
  Math.max(0, Math.min(max, Math.round(sim.opt<number>(ID, 'boxAttacks'))));

function summonClone(sim: SimApi, rank: number) {
  const s = sim.state(st);
  const gen = ++s.cloneGen;
  const lifetime = Math.max(0, Math.min(R_CLONE_LIFETIME, sim.opt<number>(ID, 'cloneTime')));
  const until = sim.t + lifetime;
  const onHit = sim.opt<boolean>(ID, 'cloneOnHit');

  const attack = () => {
    if (s.cloneGen !== gen || sim.t > until + 1e-9) return;
    if (sim.target.targetable) {
      // The clone has Shaco's stats and deals 60% damage; it can crit. No Backstab (simplification).
      const inst = hit(ID, 'R', 'R · Clone attacks', 'physical', R_CLONE_AD * sim.sheet.total.ad * sim.critMultiplier(), []);
      // Wiki: the clone applies on-hit (not on-attack) effects; at its 60% share (V10.10).
      if (onHit) sim.strike(inst, { isAttack: false, onHitScale: R_CLONE_AD });
      else sim.deal(inst);
    }
    sim.schedule(1 / attacksPerSecond(sim.sheet), attack, 'dot');
  };
  if (lifetime > 0) sim.schedule(Math.min(lifetime, CAST), attack, 'dot');

  // Death or expiry: explosion and three mini Jack in the Boxes around the clone.
  sim.schedule(
    lifetime,
    () => {
      if (s.cloneGen !== gen || !sim.target.targetable) return;
      sim.deal(hit(ID, 'R', 'R · Clone explosion', 'magic', explosion(rank, sim.sheet), ['ability', 'aoe']));
      sim.applyCC('fear', R_MINIBOX_FEAR);
      const n = boxAttackCount(sim, MINIBOX_MAX_ATTACKS);
      for (let b = 0; b < R_MINIBOXES; b++)
        boxAttacks(sim, n, 'R · Mini-boxes', 'R', () => miniBoxAttack(rank, sim.sheet));
    },
    'dot',
  );
}

const behindOf = (ctx: AnalyticContext) => ctx.opt<string>('behind');
const boxN = (ctx: AnalyticContext, max: number) => Math.max(0, Math.min(max, Math.round(ctx.opt<number>('boxAttacks'))));
const cloneTime = (ctx: AnalyticContext) => Math.max(0, Math.min(R_CLONE_LIFETIME, ctx.opt<number>('cloneTime')));
const cloneAttacks = (ctx: AnalyticContext) => {
  const t = cloneTime(ctx);
  return t > 0 ? Math.floor((t - Math.min(t, CAST)) * attacksPerSecond(ctx.sheet)) + 1 : 0;
};
/** Deceive attacks: the first attack after each Deceive, within its stealth. */
function deceives(w: AnalyticWindow) {
  const qs = w.castTimes?.Q;
  if (!qs) return Math.min(w.autos, w.castsBySlot.Q ?? 0);
  const autos = w.autoTimes ?? [];
  return qs.filter((t) => autos.some((a) => a >= t && a <= t + Q_STEALTH[0] + Q_EXTRA_AA_TIME)).length;
}

const effect: Effect = {
  id: ID,
  name: 'Shaco',
  kind: 'kit',
  analytic: {
    // Deceive's attack (and Backstab from behind) crits for less; Backstab on its own every 3 s when always behind.
    damage: (ctx, w) => {
      const s = ctx.sheet;
      const r = Math.max(1, ctx.rank('Q'));
      const d = ctx.rank('Q') > 0 ? deceives(w) : 0;
      const mode = behindOf(ctx);
      const parts = [];
      if (mode === 'never') parts.push({ source: 'Q · Deceive attack', physical: d * qBonus(r, s) * critFactor(s), basic: true });
      else {
        const m = deceiveCritMultiplier(s);
        parts.push({ source: 'Q · Deceive attack', physical: d * ((qBonus(r, s) + backstabDamage(s, ctx.level)) * m + s.total.ad * (m - critFactor(s))), basic: true });
      }
      if (mode === 'always') {
        const n = Math.max(0, procs(w.autos, w, BACKSTAB_CD) - d);
        parts.push({ source: 'Basic Attack · Backstab', physical: n * backstabDamage(s, ctx.level) * critFactor(s), basic: true });
      }
      return parts;
    },
  },
  options: [
    {
      id: 'behind',
      label: 'Attacks and Two-Shiv Poison from behind',
      type: 'select',
      default: 'stealth',
      choices: [
        { value: 'stealth', label: 'Out of Deceive stealth only' },
        { value: 'always', label: 'Always (Backstab every 3 s)' },
        { value: 'never', label: 'Never' },
      ],
      affects: ['damage'],
      help: 'From behind: Backstab bonus damage (3 s per target), the Deceive attack crits, Two-Shiv Poison deals bonus damage.',
    },
    {
      id: 'boxesPerCast',
      label: 'Boxes the target springs per Jack in the Box',
      type: 'number',
      default: 1,
      min: 1,
      max: 5,
      step: 1,
      affects: ['damage'],
      help: 'Above 1: boxes placed earlier and stacked where the fight happens (they last 40 s).',
    },
    {
      id: 'boxAttacks',
      label: 'Attacks each box lands on the target',
      type: 'number',
      default: 4,
      min: 0,
      max: 12,
      step: 1,
      affects: ['damage'],
      help: 'Sprung boxes fire every 0.5 s while the target is within 300 units: up to 10 (Jack in the Box) or 12 (Hallucinate mini-boxes).',
    },
    {
      id: 'cloneTime',
      label: 'Hallucinate clone fights for (s) before exploding',
      type: 'number',
      default: 6,
      min: 0,
      max: 18,
      step: 1,
      affects: ['damage'],
      help: 'The clone lives up to 18 s and takes 50% more damage; it explodes when it dies or expires.',
    },
    {
      id: 'cloneOnHit',
      label: 'Clone applies on-hit effects (at 60%)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
  ],
  notes: [
    'Jack in the Box lands on the target and springs once armed (2 s after the cast).',
    'The clone stays on the target for the chosen time, then explodes; its attacks never Backstab.',
  ],
  hooks: {
    onAttack(sim, h) {
      // Only Shaco's own basic attacks (strikes from the clone have no `basic`).
      if (!h.basic) return;
      const s = sim.state(st);
      const stealthed = breakStealth(sim);
      const behind = fromBehind(sim, stealthed);
      const backstab = behind && takeBackstab(sim) ? backstabDamage(sim.sheet, sim.level) : 0;
      if (stealthed) {
        const bonusDmg = qBonus(s.qRank, sim.sheet);
        h.basic.source = 'Q · Deceive attack';
        if (behind) {
          // Crits: the attack, Deceive's and Backstab's bonus damage all take the crit modifier.
          const m = deceiveCritMultiplier(sim.sheet);
          h.basic.canCrit = false;
          h.basic.multiplier *= m;
          h.basic.flat += (bonusDmg + backstab) * m;
        } else {
          h.basic.flat += bonusDmg * sim.critMultiplier();
        }
      } else if (backstab > 0) {
        // Backstab adds to the attack's damage instance and is affected by crits.
        h.basic.flat += backstab * sim.critMultiplier();
        h.basic.source = 'Basic Attack · Backstab';
      }
    },
  },
};

export const shaco: ChampionKit = {
  key: 'Shaco',
  effect,
  passive: {
    name: 'Backstab',
    icon: kitIcon('Shaco', 'P'),
    describe(sheet, level) {
      return [
        `Attacks from behind: +${fmt(backstabDamage(sheet, level))} physical (crits), once per target every 3 s`,
        `Two-Shiv Poison from behind: +${fmt(shivBackstab(sheet, level))} magic`,
      ];
    },
  },
  defaultMaxOrder: ['E', 'Q', 'W'],
  defaultCombo: ['W', 'Q', 'AA', 'E', 'R', 'AA', 'AA'],
  defaultPriority: ['R', 'E', 'Q', 'W', 'AA'],
  abilities: {
    // Deceive: "Shaco becomes invisible for 2.5–3.5 s and, after 0.125 s, blinks to the target
    // location. His next basic attack within 0.25 s of stealth ending deals 25–65 (+60% bonus AD)
    // bonus physical damage, affected by crit modifiers. Backstab: the attack critically strikes."
    // Cooldown starts when the effect ends. Wiki: the Backstab crit deals 160%; game data:
    // 1 + 60% × (crit damage − 1), i.e. 160% at 200% crit damage. Game data used.
    Q: {
      slot: 'Q',
      name: 'Deceive',
      icon: kitIcon('Shaco', 'Q'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_BLINK_DELAY,
      analytic: { damage: () => ({}), hits: 0, dash: 1, lockout: () => Q_BLINK_DELAY },
      cast(sim, rank) {
        const s = sim.state(st);
        s.qRank = rank;
        s.stealthUntil = sim.t + rankValue(Q_STEALTH, rank) + Q_EXTRA_AA_TIME;
        // The cooldown restarts when stealth breaks (breakStealth); the engine's cast-time start
        // stands if Shaco never breaks it (slightly early).
        sim.schedule(Q_BLINK_DELAY, () => sim.dash());
      },
      describe(rank, sheet) {
        return [
          `Stealth ${fmt(rankValue(Q_STEALTH, rank), 2)} s; next attack +${fmt(qBonus(rank, sheet))} physical`,
          `From behind it crits: ×${fmt(deceiveCritMultiplier(sheet), 2)} expected (attack, bonus and Backstab)`,
        ];
      },
    },
    // Jack In The Box: "Shaco places a hidden box that arms after 2 s. When an enemy comes near
    // it fears nearby enemies for 0.5–1.5 s, then fires every 0.5 s for 5 s, dealing 10–30
    // (+10% AP) magic damage, or 25–85 (+15% AP) if it attacks only one target."
    W: {
      slot: 'W',
      name: 'Jack In The Box',
      icon: kitIcon('Shaco', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => 15,
      lockout: () => CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: Math.max(1, Math.round(ctx.opt<number>('boxesPerCast'))) * boxN(ctx, BOX_MAX_ATTACKS) * boxAttack(rank, ctx.sheet) }),
        aoe: true,
        hits: (_rank, ctx) => Math.max(1, Math.round(ctx.opt<number>('boxesPerCast'))) * boxN(ctx, BOX_MAX_ATTACKS),
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        const boxes = Math.max(1, Math.round(sim.opt<number>(ID, 'boxesPerCast')));
        sim.schedule(
          CAST + W_ARM,
          () => {
            if (!sim.target.targetable) return;
            sim.applyCC('fear', rankValue(W_FEAR, rank));
            const n = boxAttackCount(sim, BOX_MAX_ATTACKS);
            for (let b = 0; b < boxes; b++) boxAttacks(sim, n, 'W · Jack In The Box', 'W', () => boxAttack(rank, sim.sheet));
          },
          'dot',
        );
      },
      describe(rank, sheet) {
        return [
          `Box attack (single target): ${fmt(boxAttack(rank, sheet))} magic every 0.5 s`,
          `Fear ${fmt(rankValue(W_FEAR, rank), 2)} s; arms after 2 s`,
        ];
      },
    },
    // Two-Shiv Poison: "Shaco throws a shiv dealing 70–170 (+80% bonus AD)(+60% AP) magic damage,
    // increased by 50% if the target is below 30% maximum health. Backstab: 15–30 (by level)
    // (+10% bonus AD)(+10% AP) bonus magic damage, also increased by 50%." Backstab is decided at
    // the start of the 0.25 s cast; throwing it breaks Deceive's stealth.
    E: {
      slot: 'E',
      name: 'Two-Shiv Poison',
      icon: kitIcon('Shaco', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => 8,
      lockout: () => CAST,
      analytic: {
        damage: (rank, ctx) => {
          const s = ctx.sheet;
          // Shiv's Backstab only from stealth, or always from behind.
          const mode = behindOf(ctx);
          const back = mode === 'always' ? 1 : 0;
          return { magic: (eDamage(rank, s) + back * shivBackstab(s, ctx.level)) * (1 + (EXECUTE_MULT - 1) * ctx.targetBelow(EXECUTE_THRESHOLD)) };
        },
      },
      cast(sim, rank) {
        const stealthed = breakStealth(sim);
        const backstab = fromBehind(sim, stealthed) && takeBackstab(sim);
        sim.schedule(CAST, () => {
          if (!sim.target.targetable) return;
          let raw = eDamage(rank, sim.sheet) + (backstab ? shivBackstab(sim.sheet, sim.level) : 0);
          // Execute checks the target's health when the shiv hits.
          if (sim.target.hp < EXECUTE_THRESHOLD * sim.target.maxHp) raw *= EXECUTE_MULT;
          sim.deal(hit(ID, 'E', 'E · Two-Shiv Poison', 'magic', raw));
        });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(eDamage(rank, sheet))} (${fmt(eDamage(rank, sheet) * EXECUTE_MULT)} below 30% health)`,
        ];
      },
    },
    // Hallucinate: "Shaco vanishes and blinks, leaving a clone for up to 18 s that has his stats
    // and deals 60% of his damage (applies on-hit effects). When it dies or expires it explodes
    // for 150/225/300 (+70% AP) magic damage and drops three mini-boxes that fear for 1 s and
    // attack for 25/50/75 (+15% AP) magic damage against a single target."
    R: {
      slot: 'R',
      name: 'Hallucinate',
      icon: kitIcon('Shaco', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => CAST,
      analytic: {
        // The clone attacks for its lifetime, then explodes into three mini-boxes.
        damage: (rank, ctx) => {
          const s = ctx.sheet;
          const n = cloneTime(ctx) > 0 ? boxN(ctx, MINIBOX_MAX_ATTACKS) : 0;
          return [
            { source: 'R · Clone attacks', physical: cloneAttacks(ctx) * R_CLONE_AD * s.total.ad * critFactor(s) },
            { source: 'R · Clone explosion', magic: cloneTime(ctx) > 0 ? explosion(rank, s) : 0, aoe: true },
            { source: 'R · Mini-boxes', magic: R_MINIBOXES * n * miniBoxAttack(rank, s), aoe: true },
          ];
        },
        hits: (_rank, ctx) => 1 + R_MINIBOXES * boxN(ctx, MINIBOX_MAX_ATTACKS),
        attacks: (_rank, ctx) => (ctx.opt<boolean>('cloneOnHit') ? cloneAttacks(ctx) : 0),
        onHitScale: R_CLONE_AD,
        attackSpacing: (_rank, ctx) => 1 / attacksPerSecond(ctx.sheet),
        cc: 1,
        immobilize: 1,
        dash: 1,
      },
      cast(sim, rank) {
        sim.schedule(CAST, () => {
          sim.dash(); // Shaco blinks 150 units
          summonClone(sim, rank);
        });
      },
      describe(rank, sheet) {
        return [
          `Clone attack: ${fmt(R_CLONE_AD * sheet.total.ad)} physical (60% of Shaco's)`,
          `Explosion: ${fmt(explosion(rank, sheet))} magic; 3 mini-boxes: ${fmt(miniBoxAttack(rank, sheet))} magic per attack`,
        ];
      },
    },
  },
};
