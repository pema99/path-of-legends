/**
 * Ambessa — numbers from CommunityDragon game data (reference/kits/Ambessa.json, 16.24),
 * mechanics from the League Wiki.
 */
import { critFactor } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon, shield } from './shared';

const ID = 'kit:Ambessa';

// Drakehound's Step / Medarda Maxim
const P_MAX_STACKS = 3;
const P_DURATION = 4;
const P_AS = 50;
const P_BUFF = 'ambessa.maxim';
const DASH_TIME = 0.3;

// Cunning Sweep (Q1) and Sundering Slam (Q2): edge / first-enemy values; inner / others take 50%.
const Q_CD = [14, 13, 12, 11, 10];
const Q_CAST = 0.25;
const Q_WINDOW = 4;
const Q1_BASE = [40, 60, 80, 100, 120];
const Q1_BAD = 0.6;
const Q1_PCT = [0.04, 0.045, 0.05, 0.055, 0.06];
const Q1_PCT_BAD = 0.0003; // +3% max health per 100 bonus AD
const Q2_BASE = [50, 75, 100, 125, 150];
const Q2_BAD = 0.9;
const Q2_PCT = [0.04, 0.045, 0.05, 0.055, 0.06];
const Q2_PCT_BAD = 0.0004; // +4% per 100 bonus AD
const Q_MIN_RATIO = 0.5;

const W_CD = [18, 17, 16, 15, 14];
const W_BASE = [50, 75, 100, 125, 150];
const W_BAD = 0.5;
const W_HIGH = 1.5;
const W_BRACE = 0.5;
const W_SHIELD_BAD = 1.5;

const E_CD = [13, 12, 11, 10, 9];
const E_BASE = [40, 60, 80, 100, 120];
const E_BAD = 0.5;
const E_CAST = 0.225; // wiki lockout

const R_CD = [130, 115, 100];
const R_BASE = [150, 250, 350];
const R_BAD = 0.8;
const R_CAST = 0.7;
const R_SUPPRESS = 0.75;
const R_ARPEN = [10, 20, 30];
const R_HEAL = [0.15, 0.175, 0.2]; // + 50% life steal, of post-mitigation active-ability damage

/** Medarda Maxim bonus damage per empowered attack: 5–25 (by level) + 20% bonus AD. */
export const maximDamage = (sheet: StatSheet) => byLevel(5, 25, sheet.level) + 0.2 * bonus(sheet, 'ad');

const q1Damage = (rank: number, sheet: StatSheet, maxHp: number) =>
  rankValue(Q1_BASE, rank) + Q1_BAD * bonus(sheet, 'ad') + (rankValue(Q1_PCT, rank) + Q1_PCT_BAD * bonus(sheet, 'ad')) * maxHp;
const q2Damage = (rank: number, sheet: StatSheet, maxHp: number) =>
  rankValue(Q2_BASE, rank) + Q2_BAD * bonus(sheet, 'ad') + (rankValue(Q2_PCT, rank) + Q2_PCT_BAD * bonus(sheet, 'ad')) * maxHp;
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + W_BAD * bonus(sheet, 'ad');
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_BAD * bonus(sheet, 'ad');
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_BAD * bonus(sheet, 'ad');
/** Repudiation shield: 50–320 (by level) + 150% bonus AD. */
export const wShield = (sheet: StatSheet) => byLevel(50, 320, sheet.level) + W_SHIELD_BAD * bonus(sheet, 'ad');

const maxim = simState(() => ({ stacks: 0, until: -1 }));

const dashes = (sim: SimApi) => sim.opt<boolean>(ID, 'dash');

/** Medarda Maxim: a stack per ability cast (Cunning Sweep and its recast count twice), each empowering an attack. */
const maximAttacks = (w: AnalyticWindow) =>
  Math.min(w.autos, 2 * (w.castsBySlot.Q ?? 0) + (w.castsBySlot.W ?? 0) + (w.castsBySlot.E ?? 0) + (w.castsBySlot.R ?? 0));
const dashing = (ctx: AnalyticContext) => (ctx.opt<boolean>('dash') ? 1 : 0);

const effect: Effect = {
  id: ID,
  name: 'Ambessa',
  kind: 'kit',
  analytic: {
    onHit: true,
    late: true,
    damage: (ctx, w) => [{ source: 'Passive · Medarda Maxim', physical: maximAttacks(w) * maximDamage(ctx.sheet) * critFactor(ctx.sheet) }],
    stats: (_ctx, w) => {
      const up = w.autos > 0 ? maximAttacks(w) / w.autos : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: P_AS * up, kind: 'buff', source: 'Medarda Maxim' }] : [];
    },
    // Public Execution's passive: heals a share of ability damage.
    restore: (ctx) =>
      ctx.rank('R') > 0
        ? [{ type: 'heal', source: 'R · Public Execution (passive)', power: false, amount: (rankValue(R_HEAL, ctx.rank('R')) + (0.5 * ctx.sheet.total.lifeSteal) / 100) * ctx.dealtAbility }]
        : [],
  },
  options: [
    {
      id: 'dash',
      label: "Drakehound's Step dash after each ability",
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'The dash makes Lacerate strike a second time (and triggers on-dash effects).',
    },
    {
      id: 'qEdge',
      label: 'Cunning Sweep hits with the blade edge',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'The outer edge deals double damage.',
    },
    {
      id: 'wBlocked',
      label: 'Repudiation blocks champion damage (+50% damage)',
      type: 'boolean',
      default: false,
      affects: ['damage'],
    },
    {
      id: 'wShield',
      label: 'Repudiation shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    "Every ability cast grants a Medarda Maxim stack (in game after its lockout); stacks expire together after 4 s.",
    'Sundering Slam is assumed to hit; its cooldown starts on the recast.',
  ],
  modifiers(ctx) {
    const rank = ctx.rank('R');
    if (rank <= 0) return [];
    const pen = rankValue(R_ARPEN, rank);
    // Percentage penetration stacks multiplicatively (see Terminus in items/marksman.ts).
    return [
      {
        stat: 'armorPenPct',
        op: 'add',
        stage: 3,
        kind: 'kit',
        source: 'Public Execution',
        value: pen,
      },
    ];
  },
  hooks: {
    onDamage(sim, d) {
      if (sim.rank('R') <= 0 || d.effectId !== ID || !d.tags.includes('ability')) return;
      const pct = rankValue(R_HEAL, sim.rank('R')) + (0.5 * sim.sheet.total.lifeSteal) / 100;
      // Omnivamp: not scaled by heal and shield power.
      heal(sim, 'Ambessa', 'R', 'R · Public Execution (passive)', pct * d.final, { power: false });
    },
    onCast(sim) {
      const st = sim.state(maxim);
      st.stacks = Math.min(P_MAX_STACKS, (sim.t <= st.until ? st.stacks : 0) + 1);
      st.until = sim.t + P_DURATION;
      sim.setBuff(P_BUFF, [{ stat: 'attackSpeed', op: 'add', value: P_AS, kind: 'buff', source: 'Medarda Maxim' }], P_DURATION);
    },
    onAttack(sim, h) {
      const st = sim.state(maxim);
      if (!h.basic || st.stacks <= 0 || sim.t > st.until) return;
      st.stacks--;
      if (st.stacks === 0) sim.clearBuff(P_BUFF);
      // Game data shows the bonus multiplied by crit damage: it crits with the attack.
      h.addOnHit(hit(ID, 'P', 'Passive · Medarda Maxim', 'physical', maximDamage(sim.sheet) * sim.critMultiplier(), ['onHit']));
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('wShield') || ctx.rank('W') <= 0) return undefined;
    const shield = wShield(ctx.sheet);
    return { shield, describe: () => [`Repudiation: ${fmt(shield)} shield for 1.5 s`] };
  },
};

export const ambessa: ChampionKit = {
  key: 'Ambessa',
  effect,
  passive: {
    name: "Drakehound's Step",
    icon: kitIcon('Ambessa', 'P'),
    describe(sheet) {
      return [
        `Each ability grants a stack (max 3, 4 s); attacks consume one for +${P_AS}% attack speed and +${fmt(maximDamage(sheet))} physical`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['R', 'E', 'AA', 'Q', 'AA', 'Q', 'AA', 'W', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Cunning Sweep: 20–60 (+30% bonus AD) + 2–3% (+1.5% per 100 bonus AD) max health physical
    // damage; enemies hit by the edge take double. If it hits, Sundering Slam can be cast within
    // 4 s: 25–75 (+45% bonus AD) + 2–3% (+2% per 100 bonus AD) max health, double to the first
    // enemy hit."
    Q: {
      slot: 'Q',
      name: 'Cunning Sweep / Sundering Slam',
      icon: kitIcon('Ambessa', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'Q · Cunning Sweep', physical: (ctx.opt<boolean>('qEdge') ? 1 : Q_MIN_RATIO) * q1Damage(rank, ctx.sheet, ctx.target.maxHealth), aoe: true },
          { source: 'Q · Sundering Slam', physical: q2Damage(rank, ctx.sheet, ctx.target.maxHealth) },
        ],
        hits: 2,
        dash: 2,
        lockout: () => 2 * Q_CAST,
      },
      cast(sim, rank) {
        if (dashes(sim)) sim.schedule(Q_CAST, () => sim.dash());
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          const mult = sim.opt<boolean>(ID, 'qEdge') ? 1 : Q_MIN_RATIO;
          sim.deal(hit(ID, 'Q', 'Q · Cunning Sweep', 'physical', mult * q1Damage(rank, sim.sheet, sim.target.maxHp), ['ability', 'aoe']));
        });
      },
      recast: {
        window: Q_CAST + Q_WINDOW,
        cooldownOnRecast: true,
        lockout: () => Q_CAST,
        cast(sim, rank) {
          if (dashes(sim)) sim.schedule(Q_CAST, () => sim.dash());
          sim.schedule(Q_CAST, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'Q', 'Q · Sundering Slam', 'physical', q2Damage(rank, sim.sheet, sim.target.maxHp)));
          });
        },
      },
      describe(rank, sheet, target) {
        return [
          `Cunning Sweep (edge): ${fmt(q1Damage(rank, sheet, target.maxHealth))} physical (half off the edge)`,
          `Sundering Slam (recast, first enemy): ${fmt(q2Damage(rank, sheet, target.maxHealth))} physical`,
        ];
      },
    },
    // "Ambessa gains a 50–320 (+150% bonus AD) shield for 1.5 s and braces for up to 0.5 s, then
    // deals 50–150 (+50% bonus AD) physical damage, 50% more if she blocked champion damage."
    W: {
      slot: 'W',
      name: 'Repudiation',
      icon: kitIcon('Ambessa', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_BRACE,
      analytic: {
        damage: (rank, ctx) => ({ physical: (ctx.opt<boolean>('wBlocked') ? W_HIGH : 1) * wDamage(rank, ctx.sheet) }),
        aoe: true,
        dash: 1,
        restore: (_rank, ctx) => [{ type: 'shield', amount: wShield(ctx.sheet), inEhp: ctx.opt<boolean>('wShield') }],
      },
      cast(sim, rank) {
        shield(sim, 'Ambessa', 'W', 'W · Repudiation', wShield(sim.sheet), { inEhp: sim.opt<boolean>(ID, 'wShield') });
        if (dashes(sim)) sim.schedule(W_BRACE, () => sim.dash());
        sim.schedule(W_BRACE, () => {
          if (!sim.target.targetable) return;
          const mult = sim.opt<boolean>(ID, 'wBlocked') ? W_HIGH : 1;
          sim.deal(hit(ID, 'W', 'W · Repudiation', 'physical', mult * wDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(wDamage(rank, sheet))} (${fmt(W_HIGH * wDamage(rank, sheet))} after blocking)`,
          `Shield: ${fmt(wShield(sheet))} for 1.5 s`,
        ];
      },
    },
    // "Ambessa whips around herself, dealing 40–120 (+50% bonus AD) physical damage. Starting
    // Drakehound's Step from it strikes a second time at the end of the dash."
    E: {
      slot: 'E',
      name: 'Lacerate',
      icon: kitIcon('Ambessa', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: {
        // Lacerate strikes again after the dash.
        damage: (rank, ctx) => ({ physical: eDamage(rank, ctx.sheet) * (1 + dashing(ctx)) }),
        hits: 2,
        aoe: true,
        dash: 1,
      },
      cast(sim, rank) {
        const strike = () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Lacerate', 'physical', eDamage(rank, sim.sheet), ['ability', 'aoe']));
        };
        sim.schedule(E_CAST, strike);
        if (dashes(sim)) {
          sim.schedule(E_CAST, () => sim.dash());
          sim.schedule(E_CAST + DASH_TIME, strike);
        }
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDamage(rank, sheet))} per strike (×2 with Drakehound's Step)`];
      },
    },
    // "Passive: 10/20/30% armor penetration. Active: Ambessa blinks to an enemy champion,
    // suppresses it for 0.75 s, then slams it for 150/250/350 (+80% bonus AD) physical damage
    // and stuns it for 0.4 s." Cast time 0.7 s.
    R: {
      slot: 'R',
      name: 'Public Execution',
      icon: kitIcon('Ambessa', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST + R_SUPPRESS,
      analytic: { damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet) }), cc: 2, immobilize: 2, dash: 1 },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          sim.dash();
          if (sim.target.targetable) sim.applyCC('suppress', R_SUPPRESS);
        });
        sim.schedule(R_CAST + R_SUPPRESS, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Public Execution', 'physical', rDamage(rank, sim.sheet)));
          sim.applyCC('stun', 0.4);
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(rDamage(rank, sheet))}`,
          `Passive: ${fmt(rankValue(R_ARPEN, rank))}% armor penetration`,
        ];
      },
    },
  },
};
