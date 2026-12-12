/**
 * Graves — numbers from CommunityDragon game data (reference/kits/Graves.json, 16.24),
 * mechanics from the League Wiki.
 */
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type StatSheet, totalCritDamage, type AnalyticContext } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Graves';

/**
 * Double Barrel: Graves fires 2 shells, then reloads. His stat panel's "attack speed" is really the
 * 2-shell reload rate (wiki), so the attack timer models the reload and the second shell follows
 * the first after this short gap (his true attack timer; the wiki gives no value).
 */
const SHELL_GAP = 0.25;
const shellState = simState(() => ({ fired: 0 }));

/**
 * New Destiny: the first pellet deals this × AD, by level (CDragon SingleBulletDamage,
 * ByCharLevelFormulaCalculationPart, levels 1–18). Each further pellet on the same target deals 33.3% of it.
 */
const PELLET_RATIO = [
  0.700002, 0.711298, 0.723388, 0.736273, 0.749951, 0.764424, 0.779692, 0.795753, 0.812609, 0.830259, 0.848703,
  0.867941, 0.887974, 0.908801, 0.930422, 0.952838, 0.976048, 1.00005,
];
const EXTRA_PELLET = 0.333;
const PELLETS = 4;
const CRIT_PELLETS = 6;
const CRIT_DAMAGE_RATIO = 0.5; // CritDamageMult: each pellet +50% × (crit damage − 1)

const Q_BASE = [50, 75, 100, 125, 150];
const Q_BAD = 0.55;
const Q_DET_BASE = [80, 125, 170, 215, 260];
const Q_DET_BAD = [0.45, 0.6, 0.75, 0.9, 1.05];
const Q_CD = [13, 11.25, 9.5, 7.75, 6];
const Q_CAST = 0.25;
// Game data description: detonates after 1 s (the wiki says 2 s); 0.2 s after hitting terrain.
const Q_DETONATE = 1;

const W_BASE = [60, 110, 160, 210, 260];
const W_CD = [26, 24, 22, 20, 18];
const W_CAST = 0.25;

const E_CD = [16, 15, 14, 13, 12];
const E_ARMOR = [7, 10, 13, 16, 19];
const E_MR_RATIO = 0.5;
const E_MAX_STACKS = 8;
const E_CDR_PER_PELLET = 0.5;
const E_DASH = 0.45; // 275–375 units at 750 speed

const R_BASE = [275, 425, 575];
const R_CONE = [200, 320, 440];
const R_CD = [100, 80, 60];
const R_CAST = 0.25;

export const pelletRatio = (level: number) => PELLET_RATIO[Math.min(18, Math.max(1, level)) - 1];

/** Damage of n pellets on one target, as a multiple of the first pellet. */
const pelletSum = (n: number) => (n <= 0 ? 0 : 1 + EXTRA_PELLET * (n - 1));

/** Pellets that hit on a crit: all 6 when all 4 would hit (point blank), otherwise the same number. */
const critPellets = (n: number) => (n >= PELLETS ? CRIT_PELLETS : n);

/**
 * Expected basic attack damage as a multiple of AD: non-crits fire 4 pellets; crits fire 6, each
 * dealing 1 + 50% × (crit damage − 1) as much.
 */
export function attackRatio(sheet: StatSheet, pellets: number) {
  const c = Math.min(1, Math.max(0, sheet.total.critChance / 100));
  const critDamage = totalCritDamage(sheet);
  const critPellet = 1 + CRIT_DAMAGE_RATIO * (critDamage - 1);
  return pelletRatio(sheet.level) * ((1 - c) * pelletSum(pellets) + c * pelletSum(critPellets(pellets)) * critPellet);
}

const qInitial = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_BAD * bonus(s, 'ad');
const qDetonation = (rank: number, s: StatSheet) => rankValue(Q_DET_BASE, rank) + rankValue(Q_DET_BAD, rank) * bonus(s, 'ad');
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + 0.6 * s.total.ap;
const rDirect = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + 1.5 * bonus(s, 'ad');
const rCone = (rank: number, s: StatSheet) => rankValue(R_CONE, rank) + 1.2 * bonus(s, 'ad');

/** Time between a reload's two shells: 0.25 s, or the first shot's windup if longer. */
const shellGap = (aps: number) => Math.max(SHELL_GAP, 0.26 / aps);
const pelletsOf = (ctx: AnalyticContext) => Math.round(ctx.opt<number>('pellets'));
/** Pellets hitting per attack (crits fire 6 when all 4 would hit). */
const pelletHits = (ctx: AnalyticContext) => {
  const c = Math.min(1, ctx.sheet.total.critChance / 100);
  const p = pelletsOf(ctx);
  return (1 - c) * p + c * critPellets(p);
};

const effect: Effect = {
  id: ID,
  name: 'Graves',
  kind: 'kit',
  analytic: {
    autoAttack: (ctx) => ctx.sheet.total.ad * attackRatio(ctx.sheet, pelletsOf(ctx)),
    // Two shells per reload: the second after 0.25 s (or the first's windup), then the reload takes an attack timer.
    adjust: (ctx, w) => {
      if (w.fresh || !(w.autos > 0)) return;
      const aps = attacksPerSecond(ctx.sheet);
      const k = 2 / (1 + shellGap(aps) * aps) - 1;
      w.autos += k * w.autos;
      w.attacks += k * w.autos / (1 + k);
    },
    // Each pellet hit takes 0.5 s off Quickdraw.
    cooldownRate: (ctx, slot) => (slot === 'E' ? 1 + E_CDR_PER_PELLET * pelletHits(ctx) * (2 / (1 / attacksPerSecond(ctx.sheet) + shellGap(attacksPerSecond(ctx.sheet)))) : 1),
  },
  options: [
    {
      id: 'pellets',
      label: 'Pellets hitting the target per attack',
      type: 'number',
      default: 4,
      min: 1,
      max: 4,
      step: 1,
      affects: ['damage'],
      help: 'All 4 hit at point blank (6 on a crit); fewer at range.',
    },
    {
      id: 'qDetonation',
      label: 'End of the Line detonation hits',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'rHit',
      label: 'Collateral Damage hits the target with',
      type: 'select',
      default: 'direct',
      choices: [
        { value: 'direct', label: 'The shell (direct hit)' },
        { value: 'cone', label: 'The explosion cone only' },
      ],
      affects: ['damage'],
    },
    {
      id: 'trueGrit',
      label: 'True Grit stacks (eHP)',
      type: 'number',
      default: 2,
      min: 0,
      max: E_MAX_STACKS,
      step: 1,
      affects: ['ehp'],
      help: 'Quickdraw toward a champion grants 2; stacks last 4 s, refreshed by hitting champions. Max 8.',
    },
  ],
  notes: [
    'Two shells per reload: the second fires 0.25 s after the first, then the reload takes the attack timer (his displayed attack speed is the reload rate). The reload slowdown at 150–200% bonus attack speed is not modelled.',
    'On a crit, 6 pellets hit only when all 4 would; otherwise the same number as usual.',
  ],
  hooks: {
    onAttack(sim, h) {
      if (h.basic) {
        // First shell of the clip: the second is ready after SHELL_GAP; after the second, reload.
        const shells = sim.state(shellState);
        shells.fired = (shells.fired + 1) % 2;
        if (shells.fired === 1) sim.schedule(SHELL_GAP, () => sim.resetAttack());
      }
      const pellets = Math.round(sim.opt<number>(ID, 'pellets'));
      if (h.basic) {
        // Crits are folded into the multiplier: crit pellets follow their own rule.
        h.basic.multiplier = attackRatio(sim.sheet, pellets);
        h.basic.canCrit = false;
      }
      // Each pellet that hits lowers Quickdraw's cooldown by 0.5 s.
      if (sim.rank('E') > 0) {
        const c = Math.min(1, sim.sheet.total.critChance / 100);
        const hits = (1 - c) * pellets + c * critPellets(pellets);
        sim.setCooldownRemaining('E', sim.cooldownRemaining('E') - E_CDR_PER_PELLET * hits);
      }
    },
  },
  defense(ctx) {
    const rank = ctx.rank('E');
    const stacks = Math.min(E_MAX_STACKS, Math.max(0, Math.round(ctx.opt<number>('trueGrit'))));
    if (rank <= 0 || !stacks) return undefined;
    const armor = rankValue(E_ARMOR, rank) * stacks;
    const mr = armor * E_MR_RATIO;
    return { armor, mr, describe: () => [`True Grit (${stacks} stacks): +${fmt(armor)} armor, +${fmt(mr, 1)} MR`] };
  },
};

export const graves: ChampionKit = {
  key: 'Graves',
  effect,
  passive: {
    name: 'New Destiny',
    icon: kitIcon('Graves', 'P'),
    describe(sheet, level) {
      const r = pelletRatio(level);
      return [
        `Attacks fire 4 pellets: the first deals ${fmt(r * 100, 1)}% AD, each other ${fmt(r * EXTRA_PELLET * 100, 1)}% AD (${fmt(r * pelletSum(4) * sheet.total.ad)} if all hit)`,
        'Crits fire 6 pellets, each dealing 50% of the bonus crit damage; on-hit effects apply once.',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['Q', 'AA', 'E', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Graves fires an explosive shell dealing 50–150 (+55% bonus AD) physical damage. After 1 s
    // (or 0.2 s after hitting terrain) it detonates, dealing 80–260 (+45–105% bonus AD) physical."
    Q: {
      slot: 'Q',
      name: 'End of the Line',
      icon: kitIcon('Graves', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'Q · End of the Line', physical: qInitial(rank, ctx.sheet) },
          { source: 'Q · Detonation', physical: ctx.opt<boolean>('qDetonation') ? qDetonation(rank, ctx.sheet) : 0 },
        ],
        aoe: true,
        hits: 2,
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · End of the Line', 'physical', qInitial(rank, sim.sheet), ['ability', 'aoe']));
        });
        if (!sim.opt<boolean>(ID, 'qDetonation')) return;
        sim.schedule(Q_CAST + Q_DETONATE, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Detonation', 'physical', qDetonation(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(qInitial(rank, sheet))} + ${fmt(qDetonation(rank, sheet))} detonation = ${fmt(qInitial(rank, sheet) + qDetonation(rank, sheet))}`,
        ];
      },
    },
    // "Graves fires a smoke canister dealing 60–260 (+60% AP) magic damage and slowing by 50% for
    // 0.5 s. The cloud nearsights enemies for 4 s."
    W: {
      slot: 'W',
      name: 'Smoke Screen',
      icon: kitIcon('Graves', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.schedule(W_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Smoke Screen', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 0.5);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}`];
      },
    },
    // "Graves dashes and reloads one shell; resets the attack timer. True Grit: 7–19 armor and
    // half as much MR per stack (2 when dashing toward a champion), up to 8, for 4 s. Each pellet
    // hit reduces the cooldown by 0.5 s."
    E: {
      slot: 'E',
      name: 'Quickdraw',
      icon: kitIcon('Graves', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DASH,
      // It reloads a shell and resets the attack timer (half the reset gain: the shell model has the rest).
      analytic: { damage: () => ({}), hits: 0, dash: 1, resets: 0.5 },
      cast(sim) {
        sim.dash();
        sim.resetAttack();
      },
      describe(rank) {
        const a = rankValue(E_ARMOR, rank);
        return [
          `True Grit: +${a} armor and +${fmt(a * E_MR_RATIO, 1)} MR per stack (max 8); resets the attack timer`,
          'Cooldown −0.5 s per pellet hit.',
        ];
      },
    },
    // "Graves fires a shell dealing 275–575 (+150% bonus AD) physical damage to the first champion
    // hit; it then explodes in a cone behind for 200–440 (+120% bonus AD). Graves is knocked back."
    R: {
      slot: 'R',
      name: 'Collateral Damage',
      icon: kitIcon('Graves', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ physical: ctx.opt<string>('rHit') !== 'cone' ? rDirect(rank, ctx.sheet) : rCone(rank, ctx.sheet) }),
        aoe: true,
        dash: 1,
      },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          sim.dash(); // the recoil
          if (!sim.target.targetable) return;
          const direct = sim.opt<string>(ID, 'rHit') !== 'cone';
          const raw = direct ? rDirect(rank, sim.sheet) : rCone(rank, sim.sheet);
          sim.deal(hit(ID, 'R', direct ? 'R · Collateral Damage' : 'R · Collateral Damage (cone)', 'physical', raw, ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(rDirect(rank, sheet))} direct, ${fmt(rCone(rank, sheet))} in the cone`];
      },
    },
  },
};
