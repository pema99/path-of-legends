/**
 * Tahm Kench — values from the League Wiki (V26.20) cross-checked against
 * CommunityDragon tahmkench.bin.json.
 */
import { kitIcons } from '../../data';
import { bonus, simState, type ChampionKit, type Effect, type StatSheet } from '../../engine/types';
import { fmt, rankValue } from '../util';

const ID = 'kit:TahmKench';
const AAT = 'tahm.aat'; // An Acquired Taste stacks on the target
const AAT_MAX = 3;
const AAT_DURATION = 5;

const Q_BASE = [75, 120, 165, 210, 255];
const Q_CD = [7, 6.5, 6, 5.5, 5];
const W_BASE = [100, 135, 170, 205, 240];
const W_CD = [21, 20, 19, 18, 17];
const W_REFUND = [0.4, 0.425, 0.45, 0.475, 0.5];
const E_GREY = [0.15, 0.23, 0.31, 0.39, 0.47];
const E_GREY_ENHANCED = [0.42, 0.44, 0.46, 0.48, 0.5];
const Q_HEAL = [10, 20, 30, 40, 50];
const Q_HEAL_MISSING = [0.05, 0.055, 0.06, 0.065, 0.07];
const R_BASE = [100, 250, 400];
const R_ALLY_SHIELD = [650, 800, 950]; // + 100% AP
const R_CD = [120, 100, 80];

const icon = (slot: string) => {
  const k = kitIcons.TahmKench;
  return slot === 'P' ? k.passive.icon : k.spells.find((s) => s.slot === slot)!.icon;
};

/**
 * An Acquired Taste: 5 + 5/level until 12 (CDragon ByCharLevelBreakpoints),
 * + 4% bonus health, + AP × 1.25% per 100 bonus health.
 */
export function passiveDamage(sheet: StatSheet) {
  const bonusHp = bonus(sheet, 'health');
  return 5 * Math.min(sheet.level, 12) + 0.04 * bonusHp + sheet.total.ap * 0.0125 * (bonusHp / 100);
}

const passiveParts = (sheet: StatSheet) => {
  const bonusHp = bonus(sheet, 'health');
  return {
    base: 5 * Math.min(sheet.level, 12),
    hp: 0.04 * bonusHp,
    ap: sheet.total.ap * 0.0125 * (bonusHp / 100),
    apRatio: 1.25 * (bonusHp / 100),
  };
};

/** After an empowered Tongue Lash, Devour can be cast without stacks until this time. */
const devourWindow = simState(() => ({ devourUntil: -1 }));

const effect: Effect = {
  id: ID,
  name: 'Tahm Kench',
  kind: 'kit',
  options: [
    {
      id: 'wHitsChampion',
      label: 'Abyssal Dive hits a champion (cooldown refund)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Refunds 40–50% of W cooldown when it hits an enemy champion.',
    },
    {
      id: 'regurgitate',
      label: 'Regurgitate timing',
      type: 'select',
      default: '1',
      choices: [
        { value: '1', label: 'Earliest (1 s)' },
        { value: '3', label: 'Full duration (3 s)' },
      ],
      affects: ['damage'],
      help: 'How long the enemy stays in Tahm’s belly before Regurgitate deals damage.',
    },
    {
      id: 'devourTarget',
      label: 'Devour target',
      type: 'select',
      default: 'enemy',
      choices: [
        { value: 'enemy', label: 'Enemy' },
        { value: 'ally', label: 'Ally (shield)' },
      ],
      affects: ['damage'],
    },
    {
      id: 'thickSkin',
      label: 'Thick Skin grey health in eHP',
      type: 'select',
      default: 'single',
      choices: [
        { value: 'off', label: 'Ignore' },
        { value: 'single', label: 'One conversion to shield' },
        { value: 'continuous', label: 'Continuous conversion (optimistic)' },
      ],
      affects: ['ehp'],
      help: 'Single: pool × (1 + r). Continuous: pool / (1 − r), as if all grey health keeps converting.',
    },
    {
      id: 'thickSkinEnhanced',
      label: 'Thick Skin enhanced (2+ enemy champions nearby)',
      type: 'boolean',
      default: false,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Passive stacks expire all at once after 5 s (in game: one at a time).',
    'Tongue Lash hits at the end of its cast (no travel time).',
    'Tongue Lash checks for 3 stacks before adding its own.',
  ],
  analytic: {
    // An Acquired Taste on every attack.
    onHit: true,
    damage: (ctx, w) => ({ magic: w.attacks * passiveDamage(ctx.sheet) }),
  },
  hooks: {
    onAttack(sim, hit) {
      hit.addOnHit({
        source: 'Passive · on-hit',
        effectId: ID,
        type: 'magic',
        raw: passiveDamage(sim.sheet),
        tags: ['onHit'],
        slot: 'P',
      });
      sim.target.addStacks(AAT, 1, AAT_MAX, AAT_DURATION);
    },
  },
  defense(ctx) {
    const mode = ctx.opt<string>('thickSkin');
    const rank = ctx.rank('E');
    if (mode === 'off' || rank <= 0) return undefined;
    const r = rankValue(ctx.opt<boolean>('thickSkinEnhanced') ? E_GREY_ENHANCED : E_GREY, rank);
    const mult = mode === 'continuous' ? 1 / (1 - r) - 1 : r;
    return {
      healthPoolMultiplier: mult,
      describe: () => [`Thick Skin: ${fmt(r * 100)}% grey health → +${fmt(mult * 100)}% health pool`],
    };
  },
};

export const tahmKench: ChampionKit = {
  key: 'TahmKench',
  effect,
  passive: {
    name: 'An Acquired Taste',
    icon: icon('P'),
    describe(sheet) {
      const p = passiveParts(sheet);
      return [
        `Bonus magic damage on-hit and on Tongue Lash: ${fmt(p.base + p.hp + p.ap)}`,
        `= ${fmt(p.base)} (level) + ${fmt(p.hp)} (4% bonus HP) + ${fmt(p.ap)} (${fmt(p.apRatio, 2)}% AP)`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['AA', 'Q', 'AA', 'R', 'W', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'AA'],
  abilities: {
    Q: {
      slot: 'Q',
      name: 'Tongue Lash',
      icon: icon('Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0.25,
      analytic: {
        hits: 2,
        damage: (rank, ctx) => ({ magic: rankValue(Q_BASE, rank) + ctx.sheet.total.ap + passiveDamage(ctx.sheet) }),
        restore: (rank, ctx) => {
          const missing = Math.max(0, 1 - ctx.setting<number>('selfHealthPct') / 100) * ctx.sheet.total.health;
          return [{ type: 'heal', amount: rankValue(Q_HEAL, rank) + rankValue(Q_HEAL_MISSING, rank) * missing }];
        },
      },
      cast(sim, rank) {
        sim.schedule(0.25, () => {
          const empowered = sim.target.getStacks(AAT) >= AAT_MAX;
          sim.deal({
            source: 'Q · Tongue Lash',
            effectId: ID,
            type: 'magic',
            raw: rankValue(Q_BASE, rank) + sim.sheet.total.ap,
            tags: ['ability'],
            slot: 'Q',
          });
          // The passive is a separate damage instance on Q (applies Bloodletter's twice).
          sim.deal({
            source: 'Q · An Acquired Taste',
            effectId: ID,
            type: 'magic',
            raw: passiveDamage(sim.sheet),
            tags: ['ability'],
            slot: 'Q',
          });
          sim.applyCC('slow', 2);
          // Hitting a champion heals 10–50 (+ 5–7% missing health; "My current health" setting).
          const missing = Math.max(0, 1 - sim.setting<number>('selfHealthPct') / 100) * sim.sheet.total.health;
          sim.heal(rankValue(Q_HEAL, rank) + rankValue(Q_HEAL_MISSING, rank) * missing, { source: 'Q · Tongue Lash', effectId: ID, slot: 'Q' });
          if (empowered) {
            sim.target.clearStacks(AAT);
            sim.applyCC('stun', 1.5);
            sim.state(devourWindow).devourUntil = sim.t + 0.5;
          } else {
            sim.target.addStacks(AAT, 1, AAT_MAX, AAT_DURATION);
          }
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rankValue(Q_BASE, rank) + sheet.total.ap)} + passive ${fmt(passiveDamage(sheet))}`];
      },
    },
    W: {
      slot: 'W',
      name: 'Abyssal Dive',
      icon: icon('W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      analytic: {
        aoe: true,
        damage: (rank, ctx) => ({ magic: rankValue(W_BASE, rank) + 1.5 * ctx.sheet.total.ap }),
        // Hitting a champion refunds part of the cooldown.
        cooldown: (rank, ctx) => rankValue(W_CD, rank) * (ctx.opt<boolean>('wHitsChampion') ? 1 - rankValue(W_REFUND, rank) : 1),
      },
      lockout: () => 2.0, // 1.35 s channel + 0.15 s delay + 0.65 s lockout ≈ TotalTime 2.0 (CDragon)
      cast(sim, rank) {
        sim.schedule(1.5, () => {
          sim.dash(); // Abyssal Dive is a blink
          if (!sim.target.targetable) return;
          sim.deal({
            source: 'W · Abyssal Dive',
            effectId: ID,
            type: 'magic',
            raw: rankValue(W_BASE, rank) + 1.5 * sim.sheet.total.ap,
            tags: ['ability', 'aoe'],
            slot: 'W',
          });
          sim.applyCC('knockup', 1);
          if (sim.opt<boolean>(ID, 'wHitsChampion')) sim.refundCooldown('W', rankValue(W_REFUND, rank));
        });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(rankValue(W_BASE, rank) + 1.5 * sheet.total.ap)}`,
          `Cooldown refund on champion hit: ${fmt(rankValue(W_REFUND, rank) * 100)}%`,
        ];
      },
    },
    E: {
      slot: 'E',
      name: 'Thick Skin',
      icon: icon('E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => 3,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank) {
        return [
          `Grey health: ${fmt(rankValue(E_GREY, rank) * 100)}% of damage taken (${fmt(rankValue(E_GREY_ENHANCED, rank) * 100)}% enhanced)`,
        ];
      },
    },
    R: {
      slot: 'R',
      name: 'Devour',
      icon: icon('R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0.25,
      analytic: {
        // On an enemy: Regurgitate. On an ally: a shield (no damage).
        damage: (rank, ctx) =>
          ctx.opt<string>('devourTarget') === 'ally'
            ? {}
            : [{ source: 'R · Regurgitate', magic: rankValue(R_BASE, rank) + (0.15 + 0.07 * (ctx.sheet.total.ap / 100)) * ctx.target.maxHealth }],
        // The devoured enemy can't be hit until it is spat out.
        lockout: (_rank, ctx) => 0.25 + (ctx.opt<string>('devourTarget') === 'ally' ? 0 : Number(ctx.opt<string>('regurgitate'))),
        cc: 2,
        immobilize: 2,
        restore: (rank, ctx) =>
          ctx.opt<string>('devourTarget') === 'ally'
            ? [{ type: 'shield', amount: rankValue(R_ALLY_SHIELD, rank) + ctx.sheet.total.ap, source: 'R · Devour (ally)', ally: true }]
            : [],
      },
      canCast(sim) {
        if (sim.opt<string>(ID, 'devourTarget') === 'ally') return true;
        return sim.target.getStacks(AAT) >= AAT_MAX || sim.state(devourWindow).devourUntil >= sim.t;
      },
      cast(sim, rank) {
        // Devouring an ally: "they are granted a shield" of 650–950 (+ 100% AP). No damage.
        if (sim.opt<string>(ID, 'devourTarget') === 'ally') {
          sim.schedule(0.25, () =>
            sim.shield(rankValue(R_ALLY_SHIELD, rank) + sim.sheet.total.ap, { source: 'R · Devour (ally)', effectId: ID, slot: 'R', ally: true }),
          );
          return;
        }
        sim.target.clearStacks(AAT);
        sim.state(devourWindow).devourUntil = -1;
        const inBelly = Number(sim.opt<string>(ID, 'regurgitate'));
        sim.schedule(0.25, () => {
          sim.applyCC('suppress', inBelly);
          sim.target.untargetableUntil = sim.t + inBelly;
          sim.schedule(inBelly, () => {
            const ap = sim.sheet.total.ap;
            sim.deal({
              source: 'R · Regurgitate',
              effectId: ID,
              type: 'magic',
              raw: rankValue(R_BASE, rank) + (0.15 + 0.07 * (ap / 100)) * sim.target.maxHp,
              tags: ['ability'],
              slot: 'R',
            });
            sim.applyCC('knockup', 0.5);
          });
        });
      },
      describe(rank, sheet, target) {
        const pct = 15 + 7 * (sheet.total.ap / 100);
        return [
          `Regurgitate: ${fmt(rankValue(R_BASE, rank))} + ${fmt(pct, 1)}% target max HP = ${fmt(rankValue(R_BASE, rank) + (pct / 100) * target.maxHealth)} magic`,
          'Requires 3 stacks of An Acquired Taste.',
        ];
      },
    },
  },
};
