/**
 * Kai'Sa — values from CommunityDragon kaisa.bin.json (reference/kits/Kaisa.json), mechanics
 * from the League Wiki (Template:Data_Kai'Sa/*).
 */
import { uptime } from '../../engine/analytic';
import { champions } from '../../data';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = "kit:Kaisa";
const PLASMA = 'kaisa.plasma';
const PLASMA_DURATION = 4;
const PLASMA_DETONATE = 5; // the 5th stack detonates
const E_BUFF = 'kaisa.supercharge';

// Q
const Q_BASE = [35, 50, 65, 80, 95];
const Q_BONUS_AD = 0.55;
const Q_AP = 0.15;
const Q_EXTRA_HIT = 0.25; // missiles after the first on the same target deal 25%
const Q_CD = [10, 9, 8, 7, 6];
// W
const W_BASE = [30, 55, 80, 105, 130];
const W_AD = 1.3;
const W_AP = 0.45;
// Game data (KaisaW cooldown). Data Dragon and the wiki say 20/18.5/17/15.5/14.
const W_CD = [20, 18.5, 17, 15.5, 14]; // Data Dragon + wiki (the game data base cooldown field reads 22–14)
const W_EVOLVED_REFUND = 0.75;
const W_SPEED = 1750;
// E
const E_AS = [40, 50, 60, 70, 80];
const E_DURATION = 4;
const E_CD = [16, 14.5, 13, 11.5, 10];
const E_REDUCTION_PER_ATTACK = 0.5;
// R
const R_BASE = [100, 150, 200];
const R_AD = [0.9, 1.35, 1.8];
const R_AP = 1.2;
const R_CD = [130, 100, 70];

/**
 * Living Weapon: an ability evolves at 100 AD / 100 AP / 100% attack speed gained from items
 * and level growth (not level-1 stats, not adaptive force). Re-checked from the current sheet.
 */
export function evolutions(sheet: StatSheet) {
  const adaptive = sheet.total.adaptiveForce;
  const level1Ad = champions.Kaisa.stats.ad[0];
  const ad = sheet.total.ad - level1Ad - (sheet.adaptiveAs === 'ad' ? 0.6 * adaptive : 0);
  const ap = sheet.total.ap - (sheet.adaptiveAs === 'ap' ? adaptive : 0);
  return { Q: ad >= 100 - 1e-9, W: ap >= 100 - 1e-9, E: sheet.total.attackSpeed >= 100 - 1e-9 };
}

/** Caustic Wounds on-hit: 4–30 (+12% AP), plus 1–8 (+3% AP) per Plasma stack before this hit (max 4). */
export const causticWounds = (sheet: StatSheet, stacks: number) =>
  byLevel(4, 30, sheet.level) + 0.12 * sheet.total.ap + Math.min(4, stacks) * (byLevel(1, 8, sheet.level) + 0.03 * sheet.total.ap);

/** Plasma detonation: 15% (+6% per 100 AP) of the target's missing health. */
export const detonationRatio = (sheet: StatSheet) => 0.15 + 0.0006 * sheet.total.ap;

export const missileDamage = (rank: number, sheet: StatSheet) =>
  rankValue(Q_BASE, rank) + Q_BONUS_AD * bonus(sheet, 'ad') + Q_AP * sheet.total.ap;

/** Damage of `n` missiles on one target: the first full, the rest 25%. */
const missilesTotal = (rank: number, sheet: StatSheet, n: number) =>
  n <= 0 ? 0 : missileDamage(rank, sheet) * (1 + Q_EXTRA_HIT * (n - 1));

const qMissiles = (sheet: StatSheet, share: number) => {
  const total = evolutions(sheet).Q ? 12 : 6;
  return Math.max(1, Math.round(total * share));
};

const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + W_AD * sheet.total.ad + W_AP * sheet.total.ap;

/** Supercharge charge time: 1.2 s / (1 + bonus AS), at least 0.6 s. */
export const chargeTime = (sheet?: StatSheet) => (sheet ? Math.max(0.6, 1.2 / (1 + Math.max(0, sheet.total.attackSpeed) / 100)) : 1.2);

const plasmaSeen = simState(() => ({ lastAt: -Infinity }));

/** Add Plasma stacks; the 5th consumes them all and deals the missing-health detonation. */
function applyPlasma(sim: SimApi, n: number) {
  sim.state(plasmaSeen).lastAt = sim.t;
  const stacks = sim.target.addStacks(PLASMA, n, PLASMA_DETONATE, PLASMA_DURATION);
  if (stacks < PLASMA_DETONATE) return;
  sim.target.clearStacks(PLASMA);
  // After this hit's own damage (the attack, or Void Seeker).
  sim.schedule(0, () => {
    if (!sim.target.targetable) return;
    const missing = Math.max(0, sim.target.maxHp - sim.target.hp);
    sim.deal(hit(ID, 'P', 'Passive · Plasma detonation', 'magic', detonationRatio(sim.sheet) * missing, ['proc']));
  });
}

const share = (sim: SimApi) => Number(sim.opt<string>(ID, 'qShare'));

const wPlasma = (ctx: AnalyticContext) => (evolutions(ctx.sheet).W ? 3 : 2);
/** Plasma stacks applied: one per attack, two (three evolved) per Void Seeker; every 5th detonates. */
const plasma = (ctx: AnalyticContext, w: AnalyticWindow) => w.attacks + (w.castsBySlot.W ?? 0) * wPlasma(ctx);

const effect: Effect = {
  id: ID,
  name: "Kai'Sa",
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const n = plasma(ctx, w);
      const detonations = w.fresh ? Math.floor(n / PLASMA_DETONATE) : n / PLASMA_DETONATE;
      // Caustic Wounds grows with the stacks already on the target (0–4, about 2 on average).
      const stacks = Math.min(4, (PLASMA_DETONATE - 1) / 2);
      return [
        { source: 'Passive · Caustic Wounds', magic: w.attacks * causticWounds(ctx.sheet, stacks), onHit: true },
        { source: 'Passive · Plasma detonation', magic: detonations * detonationRatio(ctx.sheet) * Math.max(0, 1 - ctx.targetHp) * ctx.target.maxHealth },
      ];
    },
    stats: (ctx, w) => {
      const up = ctx.rank('E') > 0 ? uptime(w.castsBySlot.E ?? 0, w, E_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * rankValue(E_AS, ctx.rank('E')), kind: 'buff', source: 'Supercharge' }] : [];
    },
  },
  options: [
    {
      id: 'qShare',
      label: 'Icathian Rain missiles on the target',
      type: 'select',
      default: '1',
      choices: [
        { value: '1', label: 'All (isolated target)' },
        { value: '0.5', label: 'Half (one other enemy nearby)' },
        { value: '0.3333', label: 'A third (two other enemies nearby)' },
      ],
      affects: ['damage'],
      help: 'Missiles split evenly among nearby enemies; after the first, each one on the same target deals 25%.',
    },
    {
      id: 'rShield',
      label: 'Killer Instinct shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Evolutions are read from the current stats (100 AD / 100 AP / 100% attack speed from items and levels).',
    'Plasma detonates right after the hit that applies the 5th stack.',
  ],
  hooks: {
    onAttack(sim, h) {
      const stacks = sim.target.getStacks(PLASMA);
      h.addOnHit({
        source: 'Passive · Caustic Wounds',
        effectId: ID,
        type: 'magic',
        raw: causticWounds(sim.sheet, stacks),
        tags: ['onHit'],
        slot: 'P',
      });
      applyPlasma(sim, 1);
      // Basic attacks reduce Supercharge's remaining cooldown by 0.5 s.
      if (sim.rank('E') > 0) sim.setCooldownRemaining('E', sim.cooldownRemaining('E') - E_REDUCTION_PER_ATTACK);
    },
  },
  defense(ctx) {
    const rank = ctx.rank('R');
    if (rank <= 0 || !ctx.opt<boolean>('rShield')) return undefined;
    const s = ctx.sheet.total;
    const shield = rankValue(R_BASE, rank) + rankValue(R_AD, rank) * s.ad + R_AP * s.ap;
    return { shield, describe: () => [`Killer Instinct shield: ${fmt(shield)}`] };
  },
};

export const kaisa: ChampionKit = {
  key: 'Kaisa',
  effect,
  passive: {
    name: 'Second Skin',
    icon: kitIcon('Kaisa', 'P'),
    describe(sheet) {
      const evo = evolutions(sheet);
      const evolved = (['Q', 'W', 'E'] as const).filter((s) => evo[s]);
      return [
        `Caustic Wounds: ${fmt(causticWounds(sheet, 0))} magic on-hit, up to ${fmt(causticWounds(sheet, 4))} at 4 Plasma stacks`,
        `5th stack: ${fmt(detonationRatio(sheet) * 100, 1)}% of missing health as magic damage`,
        `Evolved: ${evolved.length ? evolved.join(', ') : 'none'}`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['AA', 'R', 'AA', 'Q', 'AA', 'W', 'E', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // Icathian Rain: 6 missiles (12 evolved, at 100 bonus AD) split among nearby enemies, each
    // 35–95 (+55% bonus AD)(+15% AP) physical; missiles after the first on a target deal 25%.
    // Missiles fire over 1 s and hit 0.4 s after firing.
    Q: {
      slot: 'Q',
      name: 'Icathian Rain',
      icon: kitIcon('Kaisa', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ physical: missilesTotal(rank, ctx.sheet, qMissiles(ctx.sheet, Number(ctx.opt<string>('qShare')))) }),
        aoe: true,
        hits: (_rank, ctx) => qMissiles(ctx.sheet, Number(ctx.opt<string>('qShare'))),
      },
      cast(sim, rank) {
        const n = qMissiles(sim.sheet, share(sim));
        for (let i = 0; i < n; i++)
          sim.schedule(0.4 + i / n, () => {
            if (!sim.target.targetable) return;
            const raw = missileDamage(rank, sim.sheet) * (i === 0 ? 1 : Q_EXTRA_HIT);
            sim.deal(hit(ID, 'Q', 'Q · Icathian Rain', 'physical', raw, ['ability', 'aoe']));
          });
      },
      describe(rank, sheet) {
        const all = evolutions(sheet).Q ? 12 : 6;
        return [
          `Per missile: ${fmt(missileDamage(rank, sheet))} physical (${fmt(missileDamage(rank, sheet) * Q_EXTRA_HIT)} after the first)`,
          `All ${all} missiles on one target: ${fmt(missilesTotal(rank, sheet, all))}`,
        ];
      },
    },
    // Void Seeker: 30–130 (+130% AD)(+45% AP) magic to the first enemy hit and 2 Plasma stacks
    // (evolved at 100 AP: 3 stacks and 75% cooldown refund on champion hit).
    W: {
      slot: 'W',
      name: 'Void Seeker',
      icon: kitIcon('Kaisa', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0.4,
      analytic: {
        damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }),
        // Evolved: hitting a champion refunds 75% of the cooldown.
        period: (_rank, ctx, cd) => (evolutions(ctx.sheet).W ? cd * (1 - W_EVOLVED_REFUND) : cd),
      },
      cast(sim, rank) {
        // Travel time assumes the target is at basic attack range.
        sim.schedule(0.4 + 525 / W_SPEED, () => {
          if (!sim.target.targetable) return;
          const evolved = evolutions(sim.sheet).W;
          sim.deal(hit(ID, 'W', 'W · Void Seeker', 'magic', wDamage(rank, sim.sheet)));
          applyPlasma(sim, evolved ? 3 : 2);
          if (evolved) sim.refundCooldown('W', W_EVOLVED_REFUND);
        });
      },
      describe(rank, sheet) {
        const evolved = evolutions(sheet).W;
        return [
          `Magic damage: ${fmt(wDamage(rank, sheet))}, applies ${evolved ? 3 : 2} Plasma`,
          ...(evolved ? ['Evolved: 75% cooldown refund on champion hit'] : []),
        ];
      },
    },
    // Supercharge: charges for 1.2 s / (1 + bonus AS) (min 0.6 s; no attacks meanwhile), then
    // +40–80% bonus attack speed for 4 s. Basic attacks reduce its cooldown by 0.5 s.
    // Evolved (100% attack speed): brief invisibility.
    E: {
      slot: 'E',
      name: 'Supercharge',
      icon: kitIcon('Kaisa', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0, // she can cast abilities while charging, but not attack
      cast(sim, rank) {
        sim.blockAttacks(chargeTime(sim.sheet));
        sim.schedule(chargeTime(sim.sheet), () =>
          sim.setBuff(E_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(E_AS, rank), source: 'Supercharge' }], E_DURATION),
        );
      },
      analytic: {
        damage: () => ({}),
        hits: 0,
        lockout: (_rank, ctx) => chargeTime(ctx.sheet),
        // Each attack takes 0.5 s off its cooldown.
        period: (_rank, ctx, cd) => cd / (1 + E_REDUCTION_PER_ATTACK * attacksPerSecond(ctx.sheet)),
      },
      describe(rank, sheet) {
        return [
          `+${fmt(rankValue(E_AS, rank))}% attack speed for 4 s after a ${fmt(chargeTime(sheet), 2)} s charge`,
        ];
      },
    },
    // Killer Instinct: dash near a champion with Plasma; shield 100/150/200 (+90/135/180% AD)
    // (+120% AP) for 2 s. Resets the basic attack timer.
    R: {
      slot: 'R',
      name: 'Killer Instinct',
      icon: kitIcon('Kaisa', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        dash: 1,
        resets: 1,
        restore: (rank, ctx) => {
          const s = ctx.sheet.total;
          return [{ type: 'shield', amount: rankValue(R_BASE, rank) + rankValue(R_AD, rank) * s.ad + R_AP * s.ap, inEhp: ctx.opt<boolean>('rShield') }];
        },
      },
      canCast: (sim) => sim.t - sim.state(plasmaSeen).lastAt <= PLASMA_DURATION,
      cast(sim, rank) {
        const s = sim.sheet.total;
        shield(sim, 'Kaisa', 'R', 'R · Killer Instinct', rankValue(R_BASE, rank) + rankValue(R_AD, rank) * s.ad + R_AP * s.ap, { inEhp: sim.opt<boolean>(ID, 'rShield') });
        sim.dash();
        sim.resetAttack();
      },
      describe(rank, sheet) {
        const s = sheet.total;
        return [`Shield: ${fmt(rankValue(R_BASE, rank) + rankValue(R_AD, rank) * s.ad + R_AP * s.ap)} for 2 s`, 'Requires a target with Plasma.'];
      },
    },
  },
};
