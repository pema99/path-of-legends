/**
 * Samira — numbers from CommunityDragon game data (reference/kits/Samira.json, 16.24),
 * mechanics from the League Wiki.
 */
import { critFactor, uptime } from '../../engine/analytic';
import { bonus, simState, totalCritDamage, type ChampionKit, type Effect, type SimApi, type StatSheet, type AbilitySlot, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Samira';

const STYLE_MAX = 6;
const STYLE_DURATION = 6;

const Q_BASE = [0, 5, 10, 15, 20];
const Q_AD = 1.1;
const Q_CRIT_MOD = 0.5; // crits for 50% of the bonus crit damage: 150% at the base 200%
const Q_CD = [6, 5, 4, 3, 2];
const Q_CAST = 0.25;

const W_BASE = [20, 35, 50, 65, 80];
const W_BONUS_AD = 0.5;
const W_CD = [30, 28, 26, 24, 22];
const W_SPIN = 0.75;

const E_BASE = [50, 60, 70, 80, 90];
const E_BONUS_AD = 0.2;
const E_AS = [20, 25, 30, 35, 40];
const E_AS_DURATION = 5;
const E_CD = [20, 18, 16, 14, 12];
const E_DASH = 650 / 1600; // DashTotalDistance / DashSpeed
const E_BUFF = 'samira.eAS';

const R_BASE = [20, 40, 60];
const R_AD = 0.3;
const R_SHOTS = 10;
const R_INTERVAL = 0.2;
const R_DURATION = 2.277;
const R_CD = 5;

/**
 * Daredevil Impulse blade damage (game data): 2 + 1 per level (19 at 18) + 3.5–10.5% AD.
 * The wiki lists 2–21 (+3.5–11.32% AD); game data used. Increased by 0–100% based on the
 * target's missing health (taken as linear).
 */
export const bladeBase = (sheet: StatSheet) => 1 + sheet.level + byLevel(0.035, 0.105, sheet.level) * sheet.total.ad;
const bladeDamage = (sim: SimApi) => bladeBase(sim.sheet) * (1 + Math.max(0, 1 - sim.target.hp / sim.target.maxHp));

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AD * s.total.ad;
/** Flair's crit damage: 1 + 50% × (crit damage − 1). */
const qCritDamage = (s: StatSheet) => 1 + Q_CRIT_MOD * (totalCritDamage(s) - 1);
const wSlash = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + W_BONUS_AD * bonus(s, 'ad');
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_BONUS_AD * bonus(s, 'ad');
const rShot = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_AD * s.total.ad;

/** Style: stacks, the last source that hit (unique from the previous hit), expiry; W/R channels. */
const styleState = simState((sim) => ({
  stacks: Math.max(0, Math.min(STYLE_MAX, Math.round(sim.opt<number>(ID, 'startStyle')))),
  last: '',
  expires: Infinity,
  wUntil: -1,
  rUntil: -1,
}));

function currentStyle(sim: SimApi) {
  const st = sim.state(styleState);
  if (sim.t > st.expires) {
    st.stacks = 0;
    st.last = '';
  }
  return st;
}

/** A hit on the champion: +1 Style if its source differs from the previous hit; refreshes duration. */
function style(sim: SimApi, source: string) {
  const st = currentStyle(sim);
  if (source !== st.last) st.stacks = Math.min(STYLE_MAX, st.stacks + 1);
  st.last = source;
  st.expires = sim.t + STYLE_DURATION;
}

const melee = (sim: SimApi) => sim.opt<boolean>(ID, 'melee');

function blade(sim: SimApi, slot: string, source: string) {
  sim.deal(hit(ID, slot, source, 'magic', bladeDamage(sim), slot === 'P' ? ['proc'] : ['ability']));
}

/** The blade bonus: more the lower the target (at t in a combo, on average in a rotation). */
const bladeAt = (ctx: AnalyticContext, t?: number) => bladeBase(ctx.sheet) * (2 - (t === undefined ? ctx.targetHp : ctx.targetHpAt(t)));
const bladeOf = (ctx: AnalyticContext, w: AnalyticWindow, slot: AbilitySlot, delay: number) => {
  const ts = w.castTimes?.[slot];
  return ts?.length ? ts.reduce((a, t) => a + bladeAt(ctx, t + delay), 0) / ts.length : bladeAt(ctx);
};
/**
 * Share of Inferno Trigger casts with 6 Style (a hit unlike the previous one adds 1). In a
 * rotation, every cast between attacks adds 2 (it and the next attack), so it waits for that.
 */
function rReady(ctx: AnalyticContext, w: AnalyticWindow) {
  if (!w.castTimes) return 1;
  const ev: { t: number; s: string }[] = (w.autoTimes ?? []).map((t) => ({ t, s: 'AA' }));
  for (const s of ['Q', 'W', 'E', 'R'] as const) for (const t of w.castTimes[s] ?? []) ev.push({ t, s });
  ev.sort((a, b) => a.t - b.t);
  let stacks = Math.max(0, Math.min(STYLE_MAX, Math.round(ctx.opt<number>('startStyle'))));
  let last = '';
  let ok = 0;
  for (const e of ev)
    if (e.s === 'R') {
      if (stacks >= STYLE_MAX) ok++;
      stacks = 0;
      last = '';
    } else if (e.s !== last) {
      stacks = Math.min(STYLE_MAX, stacks + 1);
      last = e.s;
    }
  return ok / Math.max(1, w.castTimes.R?.length ?? 0);
}
const meleeOf = (ctx: AnalyticContext) => ctx.opt<boolean>('melee');

const effect: Effect = {
  id: ID,
  name: 'Samira',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      if (!meleeOf(ctx)) return [];
      const ts = w.autoTimes;
      const per = ts?.length ? ts.reduce((a, t) => a + bladeAt(ctx, t), 0) / ts.length : bladeAt(ctx);
      return [{ source: 'P · Daredevil Impulse', magic: w.autos * per }];
    },
    stats: (ctx, w) => {
      const r = ctx.rank('E');
      const up = r > 0 ? uptime(w.castsBySlot.E ?? 0, w, E_AS_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * rankValue(E_AS, r), kind: 'buff', source: 'Wild Rush' }] : [];
    },
  },
  options: [
    {
      id: 'melee',
      label: 'Fighting in melee range (blade bonus damage)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Attacks, Flair (slash) and Blade Whirl within 200 units deal Daredevil Impulse bonus magic damage. Wild Rush always does.',
    },
    {
      id: 'startStyle',
      label: 'Style stacks at the start of the fight',
      type: 'number',
      default: 0,
      min: 0,
      max: STYLE_MAX,
      step: 1,
      affects: ['damage'],
      help: 'Inferno Trigger needs 6 stacks. Each hit with a source different from the previous one adds a stack.',
    },
  ],
  notes: [
    'Attacks on immobilized targets (6 bolts of 17% AD, ~102% AD) count as normal attacks.',
    'Inferno Trigger fires its 10 shots every 0.2 s (in game: sporadic within 0.2 s windows).',
    'Wild Rush explosives (Flair during the dash) are modelled like a normal Flair.',
  ],
  hooks: {
    onDamage(sim, d) {
      if (d.effectId !== ID || (d.slot !== 'Q' && d.slot !== 'R')) return;
      sim.heal((sim.sheet.total.lifeSteal / 100) * d.final, { source: 'Life steal', effectId: ID, power: false });
    },
    onAttack(sim, h) {
      if (!h.basic) return;
      style(sim, 'AA');
      if (melee(sim))
        // Not an on-hit effect: extra damage of the attack itself.
        h.addOnHit(hit(ID, 'P', 'P · Daredevil Impulse', 'magic', bladeDamage(sim), ['proc']));
    },
  },
};

export const samira: ChampionKit = {
  key: 'Samira',
  effect,
  passive: {
    name: 'Daredevil Impulse',
    icon: kitIcon('Samira', 'P'),
    describe(sheet) {
      const b = bladeBase(sheet);
      return [
        `Blade bonus (melee range): ${fmt(b)} magic, up to ${fmt(2 * b)} vs. low-health targets`,
        'Style: +1 per hit unique from the previous hit, up to 6 (6 s); Inferno Trigger needs 6.',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // E, AA, Q, AA, W, AA builds the 6 Style stacks for R.
  defaultCombo: ['E', 'AA', 'Q', 'AA', 'W', 'AA', 'R', 'AA', 'Q'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Samira fires a shot or swings her sword (enemy in melee range), dealing 0–20 (+110% AD)
    // physical damage. Can crit for 150% (+ bonus crit damage × 50%)." Blade bonus on the slash.
    Q: {
      slot: 'Q',
      name: 'Flair',
      icon: kitIcon('Samira', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        // Crits for half the bonus crit damage.
        damage: (rank, ctx, w) => [
          {
            source: meleeOf(ctx) ? 'Q · Flair (slash)' : 'Q · Flair',
            physical: qDamage(rank, ctx.sheet) * (1 + Math.min(1, ctx.sheet.total.critChance / 100) * (qCritDamage(ctx.sheet) - 1)),
          },
          { source: 'Q · Daredevil Impulse', magic: meleeOf(ctx) ? bladeOf(ctx, w, 'Q', Q_CAST) : 0 },
        ],
        hits: (_rank, ctx) => (meleeOf(ctx) ? 2 : 1),
      },
      canCast(sim) {
        const st = sim.state(styleState);
        return sim.t >= st.wUntil && sim.t >= st.rUntil;
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          const slash = melee(sim);
          sim.deal(
            hit(ID, 'Q', slash ? 'Q · Flair (slash)' : 'Q · Flair', 'physical', qDamage(rank, sim.sheet) * sim.critMultiplier(qCritDamage(sim.sheet))),
          );
          if (slash) blade(sim, 'Q', 'Q · Daredevil Impulse');
          style(sim, 'Q');
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(qDamage(rank, sheet))} (crits for ${fmt(qCritDamage(sheet) * 100)}%)`,
          'Slash in melee range adds the blade bonus.',
        ];
      },
    },
    // "Samira slashes around her for 0.75 s, dealing 20–80 (+50% bonus AD) physical damage twice.
    // Can't attack or cast Flair meanwhile." Blade bonus on each slash.
    W: {
      slot: 'W',
      name: 'Blade Whirl',
      icon: kitIcon('Samira', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx, w) => [
          { source: 'W · Blade Whirl', physical: 2 * wSlash(rank, ctx.sheet), aoe: true },
          { source: 'W · Daredevil Impulse', magic: meleeOf(ctx) ? 2 * bladeOf(ctx, w, 'W', W_SPIN / 2) : 0 },
        ],
        hits: (_rank, ctx) => (meleeOf(ctx) ? 4 : 2),
        lockout: () => W_SPIN,
      },
      canCast(sim) {
        return sim.t >= sim.state(styleState).rUntil;
      },
      cast(sim, rank) {
        sim.blockAttacks(W_SPIN);
        sim.state(styleState).wUntil = sim.t + W_SPIN;
        for (const d of [0, W_SPIN])
          sim.schedule(d, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'W', 'W · Blade Whirl', 'physical', wSlash(rank, sim.sheet), ['ability', 'aoe']));
            if (melee(sim)) blade(sim, 'W', 'W · Daredevil Impulse');
            style(sim, 'W'); // both slashes count as one source
          });
      },
      describe(rank, sheet) {
        return [`2 slashes × ${fmt(wSlash(rank, sheet))} physical = ${fmt(2 * wSlash(rank, sheet))}`];
      },
    },
    // "Samira dashes through an enemy, dealing 50–90 (+20% bonus AD) magic damage, and gains
    // 20–40% attack speed for 5 s (from the start of the dash)." Blade bonus applies.
    E: {
      slot: 'E',
      name: 'Wild Rush',
      icon: kitIcon('Samira', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      // Flair and Inferno Trigger can be cast during the dash; attacks wait for it to end.
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx, w) => [
          { source: 'E · Wild Rush', magic: eDamage(rank, ctx.sheet), aoe: true },
          { source: 'E · Daredevil Impulse', magic: bladeOf(ctx, w, 'E', E_DASH / 2) },
        ],
        hits: 2,
        dash: 1,
        lockout: () => E_DASH,
      },
      cast(sim, rank) {
        sim.dash();
        sim.blockAttacks(E_DASH);
        sim.setBuff(E_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(E_AS, rank), kind: 'buff', source: 'Wild Rush' }], E_AS_DURATION);
        sim.schedule(E_DASH / 2, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Wild Rush', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          blade(sim, 'E', 'E · Daredevil Impulse');
          style(sim, 'E');
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))} + blade bonus; +${rankValue(E_AS, rank)}% attack speed for 5 s`];
      },
    },
    // "Requires 6 Style. For 2.277 s Samira shoots 10 times at each nearby enemy, 20/40/60
    // (+30% AD) physical damage per shot; each shot can crit. Can't attack, Flair or Blade Whirl
    // meanwhile." Static 5 s cooldown.
    R: {
      slot: 'R',
      name: 'Inferno Trigger',
      icon: kitIcon('Samira', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      noHaste: true,
      cooldown: () => R_CD,
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx, w) => ({ physical: rReady(ctx, w) * R_SHOTS * rShot(rank, ctx.sheet) * critFactor(ctx.sheet) }),
        aoe: true,
        hits: R_SHOTS,
        lockout: () => R_DURATION,
        // 6 Style first: two per other cast (it and the next attack).
        period: (_rank, ctx, cd) => {
          const haste = 100 / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);
          const rate = (cds: number[], slot: 'Q' | 'W' | 'E') => (ctx.rank(slot) > 0 ? 1 / (rankValue(cds, ctx.rank(slot)) * haste) : 0);
          const s = 2 * (rate(Q_CD, 'Q') + rate(W_CD, 'W') + rate(E_CD, 'E'));
          return Math.max(cd, s > 0 ? STYLE_MAX / s + R_DURATION : 1e9);
        },
      },
      canCast(sim) {
        return currentStyle(sim).stacks >= STYLE_MAX;
      },
      cast(sim, rank) {
        const st = sim.state(styleState);
        st.rUntil = sim.t + R_DURATION;
        st.wUntil = -1; // ends Blade Whirl early
        sim.blockAttacks(R_DURATION);
        for (let i = 1; i <= R_SHOTS; i++)
          sim.schedule(i * R_INTERVAL, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'R', 'R · Inferno Trigger', 'physical', rShot(rank, sim.sheet) * sim.critMultiplier(), ['ability', 'aoe']));
            style(sim, 'R');
          });
        sim.schedule(R_DURATION, () => {
          const s = sim.state(styleState);
          s.stacks = 0;
          s.last = '';
        });
      },
      describe(rank, sheet) {
        return [`10 shots × ${fmt(rShot(rank, sheet))} physical = ${fmt(R_SHOTS * rShot(rank, sheet))} (before crits)`, 'Requires 6 Style stacks.'];
      },
    },
  },
};
