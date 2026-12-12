/**
 * Briar — numbers from CommunityDragon game data (reference/kits/Briar.json, patch 16.24),
 * mechanics from the League Wiki (Template:Data_Briar/*).
 */
import { stacksOf, uptime, covered } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Modifier, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Briar';

// Crimson Curse
const BLEED = 'briar.bleed';
const BLEED_MAX = 5; // MaxBleedStacks
const BLEED_DURATION = 5;
const BLEED_TICK = 0.5;
const BLEED_PER_STACK = 0.25; // BleedPercentAdd: each stack after the first adds 25%

// Head Rush
const Q_BASE = [60, 85, 110, 135, 160];
const Q_CD = [13, 12, 11, 10, 9];
const Q_SHRED = [0.1, 0.125, 0.15, 0.175, 0.2];
const Q_SHRED_DURATION = 5;
const Q_SHRED_DEBUFF = 'briar.qShred';
const Q_STUN = 0.85;
const Q_DASH = 0.3; // no cast time; a 475-range leap at 600–900 speed

// Blood Frenzy / Snack Attack
const W_CD = [14, 13, 12, 11, 10];
const W_AS = [55, 65, 75, 85, 95]; // BerserkAS
const W_DURATION = 5;
const W_DASH = 0.25; // up to 300 units at 1200 speed
const W_BONUS = [5, 20, 35, 50, 65];
const W_AD = 0.05; // game data: TotalAttackBonusDamage = AttackBonusDamage + 1.05 × AD (the attack + 5%)
const W_MISSING = 0.09; // + 2.5% per 100 bonus AD
const FRENZY = 'briar.frenzy';

// Chilling Scream
const E_CD = 16;
const E_BASE = [80, 115, 150, 185, 220]; // MaxBaseDamage (full charge)
const E_WALL = [120, 185, 250, 315, 380];
const E_CHANNEL = 1;
const E_RELEASE = 0.15;
const E_WALL_STUN = 1.5;

// Certain Death
const R_BASE = [150, 250, 350];
const R_CD = [120, 100, 80];
const R_CAST = 1;
const R_DASH = 0.5; // IdealDashTime
const R_RESIST_AD = 0.2; // ResistADRatio
const HEMOMANIA = 'briar.hemomania';
const HEMOMANIA_DURATION = 10;

/** Bleed per tick at 1 stack: half of (2–10 by level + 10% bonus AD) per second. */
export const bleedTick = (sheet: StatSheet) => (byLevel(2, 10, sheet.level) + 0.1 * bonus(sheet, 'ad')) * BLEED_TICK;
const bleedMult = (stacks: number) => 1 + BLEED_PER_STACK * (stacks - 1);

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.6 * bonus(s, 'ad') + 0.6 * s.total.ap;
const wFlat = (rank: number, s: StatSheet) => rankValue(W_BONUS, rank) + W_AD * s.total.ad;
const wMissingRatio = (s: StatSheet) => W_MISSING + 0.025 * (bonus(s, 'ad') / 100);
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + bonus(s, 'ad') + s.total.ap;
const eWall = (rank: number, s: StatSheet) => rankValue(E_WALL, rank) + 2 * bonus(s, 'ad') + 2.4 * s.total.ap;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + 1.3 * s.total.ap;

/** Bleed tick chain running; a Snack Attack waiting for the next attack (by recast time). */
const st = simState(() => ({ ticking: false, snack: false, snackAt: -1 }));

/** Apply one Crimson Curse stack (refreshing the bleed) and start ticking if needed. */
/** Briar's increased healing: 0.4% (+ 0.025% per 100 bonus health) per 1% missing health. */
const healAmp = (sim: SimApi) =>
  1 + ((100 - sim.setting<number>('selfHealthPct')) * (0.4 + 0.00025 * bonus(sim.sheet, 'health'))) / 100;
const E_HEAL = [0.1, 0.115, 0.13, 0.145, 0.16]; // max health over a full charge
const W_SNACK_HEAL = [0.24, 0.28, 0.32, 0.36, 0.4]; // of the Snack Attack's post-mitigation damage
const R_LIFE_STEAL = [0.1, 0.15, 0.2];
const R_LIFE_STEAL_BUFF = 'briar.rLifeSteal';

function applyBleed(sim: SimApi) {
  sim.target.addStacks(BLEED, 1, BLEED_MAX, BLEED_DURATION);
  const s = sim.state(st);
  if (s.ticking) return;
  s.ticking = true;
  const tick = () => {
    const n = sim.target.getStacks(BLEED);
    if (n <= 0) {
      s.ticking = false;
      return;
    }
    const raw = bleedTick(sim.sheet) * bleedMult(n);
    sim.deal(hit(ID, 'P', 'Passive · Crimson Curse bleed', 'physical', raw, ['dot']));
    // "The bleed always heals Briar for 25% of the pre-mitigation damage dealt."
    heal(sim, 'Briar', 'P', 'Passive · Crimson Curse', 0.25 * raw * healAmp(sim));
    sim.schedule(BLEED_TICK, tick, 'dot');
  };
  sim.schedule(BLEED_TICK, tick, 'dot');
}

/**
 * Blood Frenzy's attack speed (Certain Death grants it too, at Blood Frenzy's rank). Blood Frenzy
 * during Hematomania adds nothing; Hematomania replaces an active Blood Frenzy.
 */
function frenzy(sim: SimApi, id: string, duration: number) {
  const as = rankValue(W_AS, Math.max(1, sim.rank('W')));
  if (id === HEMOMANIA) sim.clearBuff(FRENZY);
  const adds = id === HEMOMANIA || !sim.hasBuff(HEMOMANIA);
  sim.setBuff(id, adds ? [{ stat: 'attackSpeed', op: 'add', value: as, kind: 'buff', source: 'Blood Frenzy' }] : [], duration);
}
const frenzied = (sim: SimApi) => sim.hasBuff(FRENZY) || sim.hasBuff(HEMOMANIA);

function snackDamage(sim: SimApi) {
  const missing = Math.max(0, sim.target.maxHp - sim.target.hp);
  return wFlat(sim.rank('W'), sim.sheet) + wMissingRatio(sim.sheet) * missing;
}

const healAmpOf = (ctx: AnalyticContext) =>
  1 + ((100 - ctx.setting<number>('selfHealthPct')) * (0.4 + 0.00025 * bonus(ctx.sheet, 'health'))) / 100;
/** Hits applying the bleed: attacks, Head Rush, Snack Attack, Chilling Scream, Certain Death. */
const bleedHits = (w: AnalyticWindow) => w.autos + (w.castsBySlot.Q ?? 0) + (w.castsBySlot.E ?? 0) + (w.castsBySlot.R ?? 0);
/** The bleed's damage over the window: 2 ticks a second while up, stronger per stack. */
function bleedDamage(ctx: AnalyticContext, w: AnalyticWindow) {
  const hits = bleedHits(w);
  if (!(hits > 0)) return 0;
  const up = covered(hits, w, BLEED_DURATION);
  return (up / BLEED_TICK) * bleedTick(ctx.sheet) * bleedMult(Math.max(1, stacksOf(hits, w, BLEED_DURATION, BLEED_MAX, 1)));
}
const frenzyUp = (w: AnalyticWindow) =>
  Math.min(1, uptime(w.castsBySlot.W ?? 0, w, W_DASH + W_DURATION) + uptime(w.castsBySlot.R ?? 0, w, HEMOMANIA_DURATION));
const snackDamageOf = (ctx: AnalyticContext) =>
  wFlat(Math.max(1, ctx.rank('W')), ctx.sheet) + wMissingRatio(ctx.sheet) * Math.max(0, 1 - ctx.targetHp) * ctx.target.maxHealth;

const effect: Effect = {
  id: ID,
  name: 'Briar',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · Crimson Curse bleed', physical: bleedDamage(ctx, w) }],
    stats: (ctx, w) => {
      const mods: Modifier[] = [];
      const up = frenzyUp(w);
      if (up > 0) mods.push({ stat: 'attackSpeed', op: 'add', value: rankValue(W_AS, Math.max(1, ctx.rank('W'))) * up, kind: 'buff', source: 'Blood Frenzy' });
      const r = ctx.rank('R');
      const ls = r > 0 ? uptime(w.castsBySlot.R ?? 0, w, HEMOMANIA_DURATION) : 0;
      if (ls > 0) mods.push({ stat: 'lifeSteal', op: 'add', value: 100 * rankValue(R_LIFE_STEAL, r) * ls, kind: 'buff', source: 'Hematomania' });
      return mods;
    },
    // Head Rush's armor reduction (5 s).
    shred: (ctx, type, w) => (type === 'physical' && ctx.rank('Q') > 0 ? { pct: rankValue(Q_SHRED, ctx.rank('Q')) * uptime(w.castsBySlot.Q ?? 0, w, Q_SHRED_DURATION) } : undefined),
    restore: (ctx, w) => [{ type: 'heal', source: 'Passive · Crimson Curse', amount: 0.25 * bleedDamage(ctx, w) * healAmpOf(ctx) }],
  },
  options: [
    {
      id: 'eWall',
      label: 'Chilling Scream knocks the target into a wall',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'Fully charged: +120–380 (+200% bonus AD) (+240% AP) magic damage and a 1.5 s stun.',
    },
    {
      id: 'hemomaniaEhp',
      label: 'Certain Death resists in eHP',
      type: 'boolean',
      default: false,
      affects: ['ehp'],
      help: 'While hunting her prey, Briar gains armor and magic resist equal to 20% of her AD.',
    },
  ],
  notes: [
    'Chilling Scream is always fully charged (1 s).',
    'Certain Death’s frenzy lasts 10 s (in game: until the target or Briar dies).',
  ],
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(st);
      if (s.snack && h.basic) {
        s.snack = false;
        h.basic.flat += snackDamage(sim);
        h.basic.source = 'W · Snack Attack';
      }
      applyBleed(sim);
    },
    onDamage(sim, d) {
      // Snack Attack heals 5% max health + 24–40% of the post-mitigation damage dealt.
      if (d.source !== 'W · Snack Attack') return;
      const amount = 0.05 * sim.sheet.total.health + rankValue(W_SNACK_HEAL, sim.rank('W')) * d.final;
      heal(sim, 'Briar', 'W', 'W · Snack Attack', amount * healAmp(sim));
    },
    resistReduction(sim) {
      return sim.target.hasDebuff(Q_SHRED_DEBUFF) ? { pct: rankValue(Q_SHRED, sim.rank('Q')) } : undefined;
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('hemomaniaEhp') || ctx.rank('R') <= 0) return undefined;
    const r = R_RESIST_AD * ctx.sheet.total.ad;
    return { armor: r, mr: r, describe: () => [`Certain Death: +${fmt(r)} armor and magic resist`] };
  },
};

export const briar: ChampionKit = {
  key: 'Briar',
  effect,
  passive: {
    name: 'Crimson Curse',
    icon: kitIcon('Briar', 'P'),
    describe(sheet) {
      const t = bleedTick(sheet);
      return [
        `Attacks and abilities apply a stacking bleed: ${fmt(t, 1)} physical per 0.5 s for 5 s at 1 stack, ${fmt(2 * t, 1)} at 5 stacks`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  // Certain Death in, Head Rush, frenzy and Snack Attack, then Chilling Scream to finish.
  defaultCombo: ['R', 'Q', 'AA', 'W', 'AA', 'AA', 'W', 'AA', 'AA', 'E'],
  defaultPriority: ['R', 'Q', 'W', 'AA', 'E'],
  abilities: {
    // "Briar leaps to the target, dealing 60–160 (+60% bonus AD) (+60% AP) physical damage, applying
    // on-hit and on-attack effects, stunning for 0.85 s and reducing armor and magic resist by
    // 10–20% for 5 s. Resets the attack timer."
    Q: {
      slot: 'Q',
      name: 'Head Rush',
      icon: kitIcon('Briar', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_DASH,
      analytic: { damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }), attacks: 1, resets: 1, dash: 1, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(Q_DASH, () => {
          if (!sim.target.targetable) return;
          sim.strike(hit(ID, 'Q', 'Q · Head Rush', 'physical', qDamage(rank, sim.sheet)));
          sim.applyCC('stun', Q_STUN);
          sim.target.setDebuff(Q_SHRED_DEBUFF, Q_SHRED_DURATION);
          sim.resetAttack();
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(qDamage(rank, sheet))}, applies on-hit`,
          `−${fmt(rankValue(Q_SHRED, rank) * 100, 1)}% armor and magic resist for 5 s`,
        ];
      },
    },
    // "Blood Frenzy: Briar dashes and frenzies for 5 s, gaining 55–95% bonus attack speed (her attacks
    // also cleave nearby enemies). Snack Attack (recast while frenzied): her next attack deals
    // 5–65 (+5% AD) (+9% (+2.5% per 100 bonus AD) of the target's missing health) bonus physical
    // damage and resets the attack timer." Cooldown starts on cast.
    W: {
      slot: 'W',
      name: 'Blood Frenzy / Snack Attack',
      icon: kitIcon('Briar', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_DASH,
      analytic: {
        // The frenzy, then the Snack Attack (an empowered attack).
        damage: (_rank, ctx) => [{ source: 'W · Snack Attack', physical: snackDamageOf(ctx), basic: true }],
        resets: 1,
        dash: 1,
        restore: (rank, ctx) => [
          { type: 'heal', amount: (0.05 * ctx.sheet.total.health + rankValue(W_SNACK_HEAL, rank) * snackDamageOf(ctx) * ctx.mult('physical')) * healAmpOf(ctx) },
        ],
      },
      cast(sim) {
        sim.dash();
        frenzy(sim, FRENZY, W_DASH + W_DURATION);
      },
      recast: {
        window: W_DASH + W_DURATION,
        canRecast: (sim) => frenzied(sim),
        cast(sim) {
          const s = sim.state(st);
          const at = sim.t;
          s.snack = true;
          s.snackAt = at;
          sim.resetAttack();
          // If no attack consumes it within one attack period (combo without AA, or analytical
          // mode), count the bonus damage anyway.
          sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
            if (!s.snack || s.snackAt !== at) return;
            s.snack = false;
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'W', 'W · Snack Attack', 'physical', snackDamage(sim), ['basic']));
            applyBleed(sim);
          });
        },
      },
      describe(rank, sheet) {
        return [
          `Blood Frenzy: +${rankValue(W_AS, rank)}% attack speed for 5 s`,
          `Snack Attack: +${fmt(wFlat(rank, sheet))} + ${fmt(wMissingRatio(sheet) * 100, 1)}% missing health physical`,
        ];
      },
    },
    // "Briar channels up to 1 s (ending Blood Frenzy), then screams for 80–220 (+100% bonus AD)
    // (+100% AP) magic damage at full charge, knocking back. Enemies knocked into a wall take
    // 120–380 (+200% bonus AD) (+240% AP) bonus magic damage and are stunned for 1.5 s."
    // Cooldown 16 s, starts after the effect.
    E: {
      slot: 'E',
      name: 'Chilling Scream',
      icon: kitIcon('Briar', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CHANNEL + E_RELEASE,
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) + (ctx.opt<boolean>('eWall') ? eWall(rank, ctx.sheet) : 0) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
        cycleExtra: () => E_CHANNEL + E_RELEASE,
        restore: (rank, ctx) => [{ type: 'heal', amount: rankValue(E_HEAL, rank) * ctx.sheet.total.health * healAmpOf(ctx) }],
      },
      cast(sim, rank) {
        // Post-effect cooldown.
        sim.setCooldownRemaining('E', sim.cooldownRemaining('E') + E_CHANNEL + E_RELEASE);
        sim.clearBuff(FRENZY);
        sim.clearBuff(HEMOMANIA);
        sim.clearBuff(R_LIFE_STEAL_BUFF);
        sim.state(st).snack = false;
        // Charging heals 10–16% max health over the 1 s channel (every 0.25 s).
        for (let i = 1; i <= 4; i++)
          sim.schedule(i * 0.25, () => heal(sim, 'Briar', 'E', 'E · Chilling Scream', (rankValue(E_HEAL, rank) / 4) * sim.sheet.total.health * healAmp(sim)));
        sim.schedule(E_CHANNEL + E_RELEASE, () => {
          if (!sim.target.targetable) return;
          const wall = sim.opt<boolean>(ID, 'eWall');
          const raw = eDamage(rank, sim.sheet) + (wall ? eWall(rank, sim.sheet) : 0);
          sim.deal(hit(ID, 'E', 'E · Chilling Scream', 'magic', raw, ['ability', 'aoe']));
          applyBleed(sim);
          if (wall) sim.applyCC('stun', E_WALL_STUN);
          else sim.applyCC('knockup', 0.3); // 575-unit knockback at 1800 speed
        });
      },
      describe(rank, sheet) {
        return [
          `Full charge: ${fmt(eDamage(rank, sheet))} magic`,
          `Into a wall: +${fmt(eWall(rank, sheet))} magic and a 1.5 s stun`,
        ];
      },
    },
    // "After 1 s Briar kicks her gemstone, marking the first champion hit, then dashes to it, dealing
    // 150–350 (+130% AP) magic damage. She gains Blood Frenzy's effects plus 20% AD as armor and magic
    // resist until the target dies."
    R: {
      slot: 'R',
      name: 'Certain Death',
      icon: kitIcon('Briar', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST + R_DASH,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), dash: 1 },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => sim.dash());
        sim.schedule(R_CAST + R_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Certain Death', 'magic', rDamage(rank, sim.sheet)));
          applyBleed(sim);
          frenzy(sim, HEMOMANIA, HEMOMANIA_DURATION);
          sim.setBuff(R_LIFE_STEAL_BUFF, [{ stat: 'lifeSteal', op: 'add', value: 100 * rankValue(R_LIFE_STEAL, rank), kind: 'buff', source: 'Hematomania' }], HEMOMANIA_DURATION);
        });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(rDamage(rank, sheet))}`,
          `Then Blood Frenzy attack speed and +${fmt(R_RESIST_AD * sheet.total.ad)} armor and magic resist`,
        ];
      },
    },
  },
};
