/**
 * Kayn — values from CommunityDragon game data (reference/kits/Kayn.json, 16.24), mechanics
 * from the League Wiki.
 *
 * Kayn's form (base, Shadow Assassin, Darkin Slayer / Rhaast) is chosen once per game, so it
 * is an option rather than a runtime state. What each form changes for damage:
 * - Shadow Assassin: passive bonus magic damage for 3 s after entering combat, re-armed by
 *   emerging from Umbral Trespass; Blade's Reach has no cast time (a shadow sweeps for him).
 * - Rhaast: Reaping Slash and Umbral Trespass deal % max health damage instead; Blade's Reach
 *   knocks up.
 */
import { uptime } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Kayn';
type Form = 'base' | 'assassin' | 'darkin';

// Passive: Shadow Assassin bonus = 20% → 40% (by level, game data KaynAssMinValue/MaxValue)
// of post-mitigation physical and magic damage, for 3 s after entering champion combat.
const ASS_MIN = 0.2;
const ASS_MAX = 0.4;
const ASS_DURATION = 3;

const Q_BASE = [75, 105, 135, 165, 195]; // per hit (dash and swing)
const Q_BAD = 0.85;
const Q_CD = [7, 6.5, 6, 5.5, 5];
const Q_DASH = 0.15; // game data cast time (the wiki lists none): the dash hit
const Q_SWING = 0.4167; // wiki: Kayn can act again after ~0.416 s, when the swing lands
const Q_DARKIN_AD = 0.65;
const Q_DARKIN_PCT = 0.06; // game data SlayerBaseMaxHPDamage 6 (+3.5% per 100 bonus AD)
const Q_DARKIN_PCT_BAD = 0.035 / 100;

const W_BASE = [85, 130, 175, 220, 265];
const W_BAD = 1.1;
const W_CD = [13, 12, 11, 10, 9];
const W_CAST = 0.55;

const E_CD = [21, 19, 17, 15, 13];
const E_CD_ASSASSIN = 10;

const R_BASE = [150, 250, 350];
const R_BAD = 1.5;
const R_CD = [120, 100, 80];
const R_DARKIN_PCT = 0.15;
const R_DARKIN_PCT_BAD = 0.001; // game data: 0.1% per bonus AD (10% per 100)
const R_DARKIN_HEAL = 0.75; // SlayerHealPercent
const R_MARK = 3.15; // castable on champions Kayn damaged in the last 3.15 s
// 0.1 s cast + 0.25 s dash + 0.5 s before the channel + earliest recast + ~0.5 s emerge delay.
const R_TOTAL = 1.5;

const bAd = (s: StatSheet) => bonus(s, 'ad');
export const assassinBonus = (level: number) => byLevel(ASS_MIN, ASS_MAX, level);
const qBase = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_BAD * bAd(s);
const qDarkinPct = (s: StatSheet) => Q_DARKIN_PCT + Q_DARKIN_PCT_BAD * bAd(s);
const qDarkin = (s: StatSheet, maxHp: number) => Q_DARKIN_AD * s.total.ad + qDarkinPct(s) * maxHp;
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + W_BAD * bAd(s);
const rBase = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_BAD * bAd(s);
const rDarkinPct = (s: StatSheet) => R_DARKIN_PCT + R_DARKIN_PCT_BAD * bAd(s);

const form = (sim: SimApi) => sim.opt<string>(ID, 'form') as Form;

const kaynState = simState((sim) => ({
  /** Last time Kayn damaged the target (Umbral Trespass needs a hit in the last 3.15 s). */
  lastHitAt: -Infinity,
  /** Shadow Assassin: the next damage starts the 3 s window. */
  assReady: sim.opt<boolean>(ID, 'assassinOpener'),
  assUntil: -1,
}));

const formOf = (ctx: AnalyticContext) => ctx.opt<string>('form') as Form;
/** Shadow Assassin windows: 3 s from the opener, and after each Umbral Trespass. */
const assassinShare = (ctx: AnalyticContext, w: AnalyticWindow) => {
  if (formOf(ctx) !== 'assassin') return 0;
  const windows = (w.castsBySlot.R ?? 0) + (w.fresh && ctx.opt<boolean>('assassinOpener') ? 1 : 0);
  return uptime(windows, w, ASS_DURATION);
};

const effect: Effect = {
  id: ID,
  name: 'Kayn',
  kind: 'kit',
  analytic: {
    late: true,
    // Shadow Assassin: a share of non-true damage dealt in its windows, as magic damage.
    damage: (ctx, w) => {
      const k = assassinShare(ctx, w);
      if (!(k > 0)) return {};
      const nonTrue = ctx.dealt - ctx.dealtRaw.true * ctx.mult('true');
      return [{ source: 'Passive · Shadow Assassin', magic: (k * assassinBonus(ctx.level) * nonTrue) / ctx.mult('magic') }];
    },
    // Rhaast heals a share of ability damage.
    restore: (ctx) =>
      formOf(ctx) === 'darkin' ? [{ type: 'heal', source: 'P · The Darkin Scythe', amount: (0.25 + 0.00005 * bonus(ctx.sheet, 'health')) * ctx.dealtAbility }] : [],
  },
  options: [
    {
      id: 'form',
      label: 'Form',
      type: 'select',
      default: 'darkin',
      choices: [
        { value: 'base', label: 'Kayn (not transformed)' },
        { value: 'assassin', label: 'Shadow Assassin (blue)' },
        { value: 'darkin', label: 'Rhaast, Darkin Slayer (red)' },
      ],
      affects: ['damage'],
    },
    {
      id: 'assassinOpener',
      label: 'Shadow Assassin bonus starts with the fight',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'The passive needs 8 s out of champion combat to re-arm; emerging from Umbral Trespass also re-arms it.',
    },
  ],
  notes: [
    'Shadow Assassin passive re-arms only on emerging from Umbral Trespass (combat never pauses here).',
    'Umbral Trespass is one action: Kayn emerges at the earliest moment (~1.5 s after the cast).',
  ],
  hooks: {
    onDamage(sim, d) {
      if (d.final <= 0) return;
      if (form(sim) === 'darkin' && d.effectId === ID && d.tags.includes('ability'))
        heal(sim, 'Kayn', 'P', 'P · The Darkin Scythe', (0.25 + 0.00005 * bonus(sim.sheet, 'health')) * d.final);
      const st = sim.state(kaynState);
      st.lastHitAt = sim.t;
      if (form(sim) !== 'assassin' || d.type === 'true') return;
      if (d.effectId === ID && d.slot === 'P') return; // the bonus itself
      if (sim.t >= st.assUntil) {
        if (!st.assReady) return;
        // The damage that triggers it is itself amplified (wiki).
        st.assReady = false;
        st.assUntil = sim.t + ASS_DURATION;
      }
      const raw = assassinBonus(sim.level) * d.final;
      // Doesn't inherit damage tags (wiki): a plain proc, not ability damage.
      sim.deal(hit(ID, 'P', 'Passive · Shadow Assassin', 'magic', raw, ['proc']));
    },
  },
};

export const kayn: ChampionKit = {
  key: 'Kayn',
  effect,
  passive: {
    name: 'The Darkin Scythe',
    icon: kitIcon('Kayn', 'P'),
    describe(_sheet, level) {
      return [
        `Shadow Assassin: for 3 s after entering champion combat, +${fmt(assassinBonus(level) * 100, 1)}% of physical and magic damage dealt as bonus magic damage.`,
        'Rhaast: heals for 25% (+0.5% per 100 bonus health) of ability damage dealt to champions.',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['W', 'AA', 'Q', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'AA', 'E'],
  abilities: {
    // Reaping Slash: "Kayn dashes, dealing 75–195 (+85% bonus AD) physical damage to enemies he
    // passes through, then swings, dealing the same damage again. Darkin: instead 65% AD
    // (+6% (+3.5% per 100 bonus AD) of the target's max health) per hit."
    Q: {
      slot: 'Q',
      name: 'Reaping Slash',
      icon: kitIcon('Kayn', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_SWING,
      analytic: {
        damage: (rank, ctx) => ({ physical: 2 * (formOf(ctx) === 'darkin' ? qDarkin(ctx.sheet, ctx.target.maxHealth) : qBase(rank, ctx.sheet)) }),
        hits: 2,
        aoe: true,
        dash: 1,
      },
      cast(sim, rank) {
        sim.dash();
        const darkin = form(sim) === 'darkin';
        const strike = (label: string) => {
          if (!sim.target.targetable) return;
          const raw = darkin ? qDarkin(sim.sheet, sim.target.maxHp) : qBase(rank, sim.sheet);
          sim.deal(hit(ID, 'Q', `Q · Reaping Slash (${label})`, 'physical', raw, ['ability', 'aoe']));
        };
        sim.schedule(Q_DASH, () => strike('dash'));
        sim.schedule(Q_SWING, () => strike('swing'));
      },
      describe(rank, sheet, target) {
        return [
          `Per hit (×2): ${fmt(qBase(rank, sheet))} physical`,
          `Rhaast per hit (×2): 65% AD + ${fmt(qDarkinPct(sheet) * 100, 2)}% max HP = ${fmt(qDarkin(sheet, target.maxHealth))} physical`,
        ];
      },
    },
    // Blade's Reach: "after 0.55 s, deals 85–265 (+110% bonus AD) physical damage in a line and
    // slows. Shadow Assassin: a shadow performs the sweep (no cast time), longer range. Darkin:
    // knocks up for 1 s." KaynAssW lists 90–270 base but has no damage formula; the tooltip and
    // wiki use KaynW's values for every form.
    W: {
      slot: 'W',
      name: "Blade's Reach",
      icon: kitIcon('Kayn', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: (_rank, _sheet, sim) => (sim && form(sim) === 'assassin' ? 0 : W_CAST),
      analytic: {
        damage: (rank, ctx) => ({ physical: wDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
        immobilize: 0,
        lockout: (_rank, ctx) => (formOf(ctx) === 'assassin' ? 0 : W_CAST),
      },
      cast(sim, rank) {
        const f = form(sim);
        sim.schedule(W_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', "W · Blade's Reach", 'physical', wDamage(rank, sim.sheet), ['ability', 'aoe']));
          if (f === 'darkin') sim.applyCC('knockup', 1);
          else sim.applyCC('slow', 1.5);
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(wDamage(rank, sheet))} after 0.55 s`,
          'Shadow Assassin: no cast time. Rhaast: knocks up for 1 s.',
        ];
      },
    },
    // Shadow Step: movement speed, terrain walking and a heal. No damage.
    E: {
      slot: 'E',
      name: 'Shadow Step',
      icon: kitIcon('Kayn', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank, _sheet, sim) => (sim && form(sim) === 'assassin' ? E_CD_ASSASSIN : rankValue(E_CD, rank)),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [{ type: 'heal', amount: [90, 100, 110, 120, 130][rank - 1] + 0.45 * bonus(ctx.sheet, 'ad') }],
      },
      cast(sim, rank) {
        heal(sim, 'Kayn', 'E', 'E · Shadow Step', [90, 100, 110, 120, 130][rank - 1] + 0.45 * bonus(sim.sheet, 'ad'));
      },
      describe() {
        return ['Walks through terrain with bonus movement speed (no damage). Shadow Assassin: 10 s cooldown.'];
      },
    },
    // Umbral Trespass: "Kayn infests a champion he damaged in the last 3.15 s, then bursts out,
    // dealing 150–350 (+150% bonus AD) physical damage. Darkin: instead 15% (+10% per 100 bonus
    // AD) of the target's max health. Shadow Assassin: emerging resets the passive."
    // Cooldown starts after the effect.
    R: {
      slot: 'R',
      name: 'Umbral Trespass',
      icon: kitIcon('Kayn', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_TOTAL,
      analytic: {
        damage: (rank, ctx) => ({ physical: formOf(ctx) === 'darkin' ? rDarkinPct(ctx.sheet) * ctx.target.maxHealth : rBase(rank, ctx.sheet) }),
        dash: 2,
        cycleExtra: () => R_TOTAL,
        restore: (_rank, ctx) =>
          formOf(ctx) === 'darkin' ? [{ type: 'heal', amount: R_DARKIN_HEAL * rDarkinPct(ctx.sheet) * ctx.target.maxHealth * ctx.mult('physical') }] : [],
      },
      canCast: (sim) => sim.t - sim.state(kaynState).lastHitAt <= R_MARK,
      cast(sim, rank) {
        sim.dash();
        sim.setCooldownRemaining('R', Infinity); // starts when Kayn emerges
        sim.schedule(R_TOTAL, () => {
          sim.setCooldown('R', rankValue(R_CD, rank));
          sim.dash();
          if (!sim.target.targetable) return;
          const f = form(sim);
          if (f === 'assassin') sim.state(kaynState).assReady = true;
          const raw = f === 'darkin' ? rDarkinPct(sim.sheet) * sim.target.maxHp : rBase(rank, sim.sheet);
          sim.deal(hit(ID, 'R', 'R · Umbral Trespass', 'physical', raw));
          // Darkin: also heals 75% of that max-health damage (before mitigation).
          if (f === 'darkin') heal(sim, 'Kayn', 'R', 'R · Umbral Trespass', R_DARKIN_HEAL * raw);
        });
      },
      describe(rank, sheet, target) {
        const pct = rDarkinPct(sheet);
        return [
          `Physical damage: ${fmt(rBase(rank, sheet))}`,
          `Rhaast: ${fmt(pct * 100, 1)}% max HP = ${fmt(pct * target.maxHealth)} physical; heals ${fmt(R_DARKIN_HEAL * pct * target.maxHealth)}`,
          'Needs a champion Kayn damaged in the last 3.15 s.',
        ];
      },
    },
  },
};
