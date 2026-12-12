/**
 * Bel'Veth — numbers from CommunityDragon game data (reference/kits/Belveth.json, 16.24),
 * mechanics from the League Wiki (V26.16).
 */
import { stacksOf, uptime } from '../../engine/analytic';
import { ATTACK_SPEED_CAP, bonus, type ChampionKit, type Effect, type Modifier, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Belveth';

const NO_AS_CAP = 9999 - ATTACK_SPEED_CAP; // "no attack speed cap" (game: 9999)
const DECREE_AS = 20; // Empress's Decree: +20% bonus AS for 3 s after any ability cast
const DECREE_DURATION = 3;

const Q_BASE = [12, 14, 16, 18, 20];
const Q_AD = 1.05;
const Q_CD = [4, 3.25, 2.5, 1.75, 1];
const Q_DIR_CD = [16, 15, 14, 13, 12];
const Q_DIRECTIONS = 4;
const Q_HASTE_PER_AS = 0.2; // per-direction cooldown: 0.2 ability haste per 1% bonus AS
const Q_DASH = 0.3; // 400 units at 850 + move speed

const W_BASE = [80, 140, 200, 260, 320];
const W_CD = [12, 11, 10, 9, 8];
const W_KNOCKUP = [0.6, 0.7, 0.8, 0.9, 1];
const W_CAST = 0.5;

const E_BASE = [10, 12, 14, 16, 18];
const E_AD = 0.12;
const E_CD = [24, 21, 18, 15, 12];
const E_DR = [0.2, 0.3, 0.4, 0.5, 0.6];
const E_DURATION = 1.5;
const E_STRIKES = 6;
const E_AS_RATIO = 0.4; // game data: 6 + 6 × (0.4 × bonus AS) strikes
const E_ON_HIT = 0.12;
const E_LIFE_STEAL = [0.2, 0.25, 0.3, 0.35, 0.4]; // BonusLifeSteal during Royal Maelstrom

const R_ON_HIT = [2, 4, 6];
const R_ON_HIT_BONUS_AD = 0.03;
const R_MARK = 'belveth.rMark';
const R_MARK_DURATION = 5;
const R_BASE = [150, 200, 250];
const R_MISSING = 0.2;
const R_CAST = 1;
const R_ONCE = 10_000;
const R_HEALTH = [100, 250, 400];
const R_RANGE_AS = [0.06, 0.13, 0.2]; // total attack speed increase
const R_STEROID_DURATION = 45;
const R_STEROID_UPGRADED = 90; // at 40 Lavender stacks
const R_STEROID_PERMANENT = 80; // stacks for a permanent True Form

/** Lavender: bonus AS per stack (%), 0.1 at level 1, +0.05/level to 5, +0.1/level to 10, +0.15/level to 18. */
export function lavenderPerStack(level: number) {
  const l = Math.max(1, Math.min(18, level));
  if (l <= 5) return 0.1 + 0.05 * (l - 1);
  if (l <= 10) return 0.3 + 0.1 * (l - 5);
  return 0.8 + 0.15 * (l - 10);
}

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AD * s.total.ad;
/**
 * Void Surge has a cooldown per direction (16–12 s, also hasted by 0.2 per 1% bonus AS) besides
 * its short shared cooldown. Four directions are modelled as one cooldown of a quarter of the
 * per-direction cooldown (the long-run rate), never shorter than the shared one. Returned before
 * ability haste (the engine applies it).
 */
export function qCooldown(rank: number, s?: StatSheet) {
  const shared = rankValue(Q_CD, rank);
  const perDir = rankValue(Q_DIR_CD, rank) / Q_DIRECTIONS;
  if (!s) return Math.max(shared, perDir);
  const haste = s.total.abilityHaste + s.total.basicAbilityHaste;
  const asHaste = Q_HASTE_PER_AS * Math.max(0, bonus(s, 'attackSpeed'));
  // Base value whose hasted cooldown equals perDir / (1 + (haste + asHaste) / 100).
  return Math.max(shared, (perDir * (1 + haste / 100)) / (1 + (haste + asHaste) / 100));
}
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + 1.5 * s.total.ap;
export const eStrikes = (s: StatSheet) => Math.floor(E_STRIKES * (1 + E_AS_RATIO * (Math.max(0, bonus(s, 'attackSpeed')) / 100)));
const eStrike = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_AD * s.total.ad;
export const rOnHit = (rank: number, s: StatSheet) => rankValue(R_ON_HIT, rank) + R_ON_HIT_BONUS_AD * bonus(s, 'ad');
const rExplosion = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + 1.5 * s.total.ap;
const rHealth = (rank: number, s: StatSheet) => rankValue(R_HEALTH, rank) + 1.5 * bonus(s, 'ad') + 1.5 * s.total.ap;

const missingPct = (sim: SimApi) => Math.max(0, Math.min(1, 1 - sim.target.hp / sim.target.maxHp));

/** True Form stats: bonus health and +6/13/20% total attack speed (range isn't modelled). */
function trueFormMods(rank: number): Modifier[] {
  return [
    { stat: 'health', op: 'add', stage: 3, kind: 'kit', source: 'True Form', value: (s) => rHealth(rank, s) },
    {
      // "+X% total attack speed": the bonus AS that multiplies current attacks per second by (1 + X).
      stat: 'attackSpeed',
      op: 'add',
      stage: 4,
      kind: 'kit',
      source: 'True Form',
      value: (s) => (rankValue(R_RANGE_AS, rank) * 100 * (s.baseAttackSpeed + s.attackSpeedRatio * (s.total.attackSpeed / 100))) / s.attackSpeedRatio,
    },
  ];
}

/** Hits that stack Endless Banquet: attacks, Void Surge and Royal Maelstrom strikes. */
const banquetHits = (w: AnalyticWindow, s: StatSheet) => w.autos + (w.castsBySlot.Q ?? 0) + (w.castsBySlot.E ?? 0) * eStrikes(s);
const stackCap = (ctx: AnalyticContext) => Math.max(1, Math.round(Number(ctx.opt<number>('rStackCap')) || 1));
/** Damage of a Royal Maelstrom strike grows with the target's missing health. */
const eMissing = (ctx: AnalyticContext) => 1 + Math.max(0, Math.min(1, 1 - ctx.targetHp));

const effect: Effect = {
  id: ID,
  name: "Bel'Veth",
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const rank = ctx.rank('R');
      if (rank <= 0) return {};
      const hits = banquetHits(w, ctx.sheet);
      // Royal Maelstrom strikes add stacks but apply on-hit effects at 12%.
      const applied = w.autos + (w.castsBySlot.Q ?? 0) + (w.castsBySlot.E ?? 0) * eStrikes(ctx.sheet) * E_ON_HIT * eMissing(ctx);
      return [{ source: 'R · Endless Banquet (on-hit)', true: applied * stacksOf(hits, w, R_MARK_DURATION, stackCap(ctx), 1) * rOnHit(rank, ctx.sheet), onHit: true }];
    },
    stats: (ctx, w) => {
      const mods: Modifier[] = [];
      const up = uptime(w.casts, w, DECREE_DURATION);
      if (up > 0) mods.push({ stat: 'attackSpeed', op: 'add', value: DECREE_AS * up, kind: 'buff', source: "Empress's Decree" });
      // True Form cast during a combo: for the rest of it.
      const rank = ctx.rank('R');
      if (rank > 0 && ctx.opt<string>('banquet') === 'coral' && w.fresh && (w.castsBySlot.R ?? 0) > 0)
        for (const m of trueFormMods(rank)) mods.push({ ...m, value: (s: StatSheet) => 0.5 * (m.value as (s: StatSheet) => number)(s) });
      return mods;
    },
  },
  options: [
    {
      id: 'lavender',
      label: 'Lavender stacks',
      type: 'number',
      default: 20,
      min: 0,
      max: 200,
      step: 1,
      affects: ['damage'],
      help: '2 per champion takedown, 1 per large monster or large minion. Bonus AS per stack grows with level.',
    },
    {
      id: 'banquet',
      label: 'Endless Banquet (R)',
      type: 'select',
      default: 'none',
      choices: [
        { value: 'none', label: 'No Void Coral: R passive only' },
        { value: 'coral', label: 'Void Coral available: cast R into True Form' },
        { value: 'trueForm', label: 'Already in True Form' },
      ],
      affects: ['damage', 'ehp'],
      help: 'A Void Coral spawns after a champion or epic monster takedown.',
    },
    {
      id: 'rStackCap',
      label: 'Endless Banquet on-hit: most stacks counted on one target',
      type: 'number',
      default: 10,
      min: 1,
      max: 100,
      step: 1,
      affects: ['damage'],
      help: 'Each hit on the same champion adds a stack (no cap in game); about the number of hits in one fight.',
    },
    {
      id: 'wHitsChampion',
      label: 'Above and Below hits a champion (resets a Void Surge direction)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'eDr',
      label: 'Royal Maelstrom damage reduction in eHP',
      type: 'boolean',
      default: false,
      affects: ['ehp'],
      help: '20–60% damage reduction, only during the 1.5 s channel.',
    },
  ],
  notes: [
    "Void Surge's four directions are one cooldown of a quarter of the per-direction cooldown.",
    "True Form's bonus attack range isn't modelled.",
    'Endless Banquet on-hit stacks stop at the chosen count (one fight against one target).',
  ],
  modifiers(ctx) {
    const mods: Modifier[] = [{ stat: 'attackSpeedCap', op: 'add', value: NO_AS_CAP, kind: 'kit', source: 'Death in Lavender' }];
    const stacks = Math.max(0, Number(ctx.opt<number>('lavender')) || 0);
    if (stacks > 0)
      mods.push({ stat: 'attackSpeed', op: 'add', value: stacks * lavenderPerStack(ctx.level), kind: 'kit', source: 'Lavender' });
    const rank = ctx.rank('R');
    if (rank > 0 && ctx.opt<string>('banquet') === 'trueForm') mods.push(...trueFormMods(rank));
    return mods;
  },
  hooks: {
    onDamage(sim, d) {
      if (d.source !== 'E · Royal Maelstrom') return;
      const ls = sim.sheet.total.lifeSteal / 100 + rankValue(E_LIFE_STEAL, sim.rank('E'));
      sim.heal(ls * d.final, { source: 'E · Royal Maelstrom', effectId: ID, slot: 'E', power: false });
    },
    onCast(sim) {
      sim.setBuff(
        'belveth.decree',
        [{ stat: 'attackSpeed', op: 'add', value: DECREE_AS, kind: 'buff', source: "Empress's Decree" }],
        DECREE_DURATION,
      );
    },
    onAttack(sim, h) {
      // Endless Banquet passive: true damage on-hit, +1× per hit on the marked target.
      const rank = sim.rank('R');
      if (rank <= 0) return;
      const cap = Math.max(1, Math.round(Number(sim.opt<number>(ID, 'rStackCap')) || 1));
      const n = sim.target.addStacks(R_MARK, 1, cap, R_MARK_DURATION);
      h.addOnHit(hit(ID, 'R', 'R · Endless Banquet (on-hit)', 'true', n * rOnHit(rank, sim.sheet), ['onHit']));
    },
  },
  defense(ctx) {
    // True Form's bonus health is a stat modifier (counted when 'Already in True Form').
    const eRank = ctx.rank('E');
    const dr = ctx.opt<boolean>('eDr') && eRank > 0 ? rankValue(E_DR, eRank) : 0;
    if (!dr) return undefined;
    return {
      reduction: { all: dr },
      describe: () => [`Royal Maelstrom: ${fmt(dr * 100)}% damage reduction`],
    };
  },
};

export const belveth: ChampionKit = {
  key: 'Belveth',
  effect,
  passive: {
    name: 'Death in Lavender',
    icon: kitIcon('Belveth', 'P'),
    describe(_sheet, level) {
      return [
        `Lavender: +${fmt(lavenderPerStack(level), 2)}% bonus attack speed per stack (by level); no attack speed cap`,
        "Empress's Decree: +20% bonus attack speed for 3 s after each ability cast",
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // No R: Endless Banquet needs a Void Coral (a takedown), off by default.
  defaultCombo: ['Q', 'AA', 'W', 'AA', 'Q', 'AA', 'E', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Dashes in a direction, dealing 12–20 (+105% AD) physical damage to enemies passed through,
    // applying on-hit to the first. Each of the 4 directions has its own 16–12 s cooldown, reduced
    // by 0.2 ability haste per 1% bonus attack speed. Resets the basic attack timer."
    Q: {
      slot: 'Q',
      name: 'Void Surge',
      icon: kitIcon('Belveth', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank, sheet) => qCooldown(rank, sheet),
      lockout: () => Q_DASH,
      analytic: {
        damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }),
        attacks: 1,
        resets: 1,
        dash: 1,
        // Above and Below hitting a champion resets a direction: half a cooldown saved on average.
        period: (_rank, ctx, cd) => {
          const w = ctx.rank('W');
          const wRate = ctx.opt<boolean>('wHitsChampion') && w > 0 ? (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste) / (100 * rankValue(W_CD, w)) : 0;
          return 1 / (1 / cd + 0.5 * wRate);
        },
      },
      cast(sim, rank) {
        sim.dash();
        sim.schedule(Q_DASH, () => {
          if (!sim.target.targetable) return;
          sim.strike(hit(ID, 'Q', 'Q · Void Surge', 'physical', qDamage(rank, sim.sheet)), { isAttack: false });
          sim.resetAttack();
        });
      },
      describe(rank, sheet) {
        const haste = sheet.total.abilityHaste + sheet.total.basicAbilityHaste + Q_HASTE_PER_AS * Math.max(0, bonus(sheet, 'attackSpeed'));
        return [
          `Physical damage: ${fmt(qDamage(rank, sheet))}, applies on-hit; resets the attack timer`,
          `Per-direction cooldown: ${fmt(rankValue(Q_DIR_CD, rank) / (1 + haste / 100), 1)} s (4 directions)`,
        ];
      },
    },
    // "Slams her tail, dealing 80–320 (+150% AP) magic damage, knocking up for 0.6–1 s. Hitting a
    // champion resets Void Surge's cooldown in that direction."
    W: {
      slot: 'W',
      name: 'Above and Below',
      icon: kitIcon('Belveth', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: wDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(W_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Above and Below', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('knockup', rankValue(W_KNOCKUP, rank));
          if (sim.opt<boolean>(ID, 'wHitsChampion') && sim.rank('Q') > 0) sim.setCooldownRemaining('Q', 0);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}; knock-up ${fmt(rankValue(W_KNOCKUP, rank), 1)} s`];
      },
    },
    // "Channels for 1.5 s, striking the lowest-health enemy 6 (+1 per 40% bonus AS) times for
    // 10–18 (+12% AD) physical damage, increased by 0–100% by missing health; on-hit at 12–24%
    // effectiveness. Takes 20–60% reduced damage."
    E: {
      slot: 'E',
      name: 'Royal Maelstrom',
      icon: kitIcon('Belveth', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DURATION,
      analytic: {
        damage: (rank, ctx) => ({ physical: eStrikes(ctx.sheet) * eStrike(rank, ctx.sheet) * eMissing(ctx) }),
        hits: (_rank, ctx) => eStrikes(ctx.sheet),
        attacks: (_rank, ctx) => eStrikes(ctx.sheet) * E_ON_HIT * eMissing(ctx),
        // Life steal on its strikes, plus the bonus during the channel.
        restore: (rank, ctx) => [
          {
            type: 'heal',
            power: false,
            amount: (ctx.sheet.total.lifeSteal / 100 + rankValue(E_LIFE_STEAL, rank)) * eStrikes(ctx.sheet) * eStrike(rank, ctx.sheet) * eMissing(ctx) * ctx.mult('physical'),
          },
        ],
      },
      cast(sim, rank) {
        const n = eStrikes(sim.sheet);
        const interval = E_DURATION / n;
        for (let i = 0; i < n; i++)
          sim.schedule(i * interval + interval / 2, () => {
            if (!sim.target.targetable) return;
            const m = 1 + missingPct(sim);
            sim.strike(hit(ID, 'E', 'E · Royal Maelstrom', 'physical', eStrike(rank, sim.sheet) * m), {
              isAttack: false,
              onHitScale: E_ON_HIT * m,
            });
          });
      },
      describe(rank, sheet) {
        const n = eStrikes(sheet);
        return [
          `${n} strikes × ${fmt(eStrike(rank, sheet))}–${fmt(2 * eStrike(rank, sheet))} physical (by missing health)`,
          `On-hit at 12–24% effectiveness; ${fmt(rankValue(E_DR, rank) * 100)}% damage reduction while channeling`,
        ];
      },
    },
    // "Passive: attacks and on-hit abilities deal 2/4/6 (+3% bonus AD) true damage, +1× per hit on
    // the same target (mark lasts 5 s). Active: consumes a Void Coral (from a takedown), dealing
    // 150–250 (+150% AP) + 20% missing health true damage, and enters True Form: +100–400 (+150%
    // bonus AD) (+150% AP) health and +6/13/20% total attack speed for 45 / 90 s / permanently
    // (0 / 40 / 80 Lavender stacks)."
    R: {
      slot: 'R',
      name: 'Endless Banquet',
      icon: kitIcon('Belveth', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: () => 1,
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ true: rExplosion(rank, ctx.sheet) + R_MISSING * (1 - ctx.targetHpEnd) * ctx.target.maxHealth }),
        aoe: true,
        dash: 1,
        period: () => Infinity,
      },
      canCast: (sim) => sim.opt<string>(ID, 'banquet') === 'coral',
      cast(sim, rank) {
        sim.dash();
        // One Void Coral: the active is used once per fight (cooldown parked far away).
        sim.setCooldownRemaining('R', R_ONCE);
        sim.schedule(R_CAST, () => {
          const stacks = Number(sim.opt<number>(ID, 'lavender')) || 0;
          const duration = stacks >= R_STEROID_PERMANENT ? Infinity : stacks >= 40 ? R_STEROID_UPGRADED : R_STEROID_DURATION;
          if (sim.opt<string>(ID, 'banquet') !== 'trueForm') sim.setBuff('belveth.trueForm', trueFormMods(rank), duration);
          if (!sim.target.targetable) return;
          const missing = Math.max(0, sim.target.maxHp - sim.target.hp);
          sim.deal(hit(ID, 'R', 'R · Endless Banquet', 'true', rExplosion(rank, sim.sheet) + R_MISSING * missing, ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [
          `On-hit: ${fmt(rOnHit(rank, sheet), 1)} true damage × hits on the marked target`,
          `Active: ${fmt(rExplosion(rank, sheet))} + 20% missing health true damage (needs a Void Coral)`,
          `True Form: +${fmt(rHealth(rank, sheet))} health, +${fmt(rankValue(R_RANGE_AS, rank) * 100)}% total attack speed`,
        ];
      },
    },
  },
};
