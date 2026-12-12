/**
 * Nidalee — values from CommunityDragon nidalee.bin.json (reference/kits/Nidalee.json, 16.24),
 * mechanics from the League Wiki.
 *
 * Two forms share the Q/W/E slots: Human (Javelin Toss, Bushwhack, Primal Surge) and Cougar
 * (Takedown, Pounce, Swipe). Each slot's def dispatches on the current form (per-run state);
 * each form keeps its own cooldowns, saved and restored on Aspect of the Cougar as in jayce.ts.
 * Human abilities use their own ranks; Cougar abilities scale with Aspect of the Cougar's rank
 * (R: free, ranks at levels 1/6/11/16).
 */
import { formShare, uptime } from '../../engine/analytic';
import { bonus, simState, type AbilityDef, type AnalyticContext, type AnalyticWindow, type ChampionKit, type Effect, type SimApi, type StatSheet, type TargetProfile, totalCritDamage } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { dot, formIcon, heal, hit, kitIcon } from './shared';

const ID = 'kit:Nidalee';
type Form = 'human' | 'cougar';
const BASICS = ['Q', 'W', 'E'] as const;
type Basic = (typeof BASICS)[number];

// Human form
const JAV_MIN = [70, 90, 110, 130, 150]; // SpearMinimumDamage (+50% AP)
const JAV_MAX_MULT = 3.25; // DamageMulti
const JAV_NEAR = 525; // bonus starts past this distance...
const JAV_FAR = 1300; // ...and is full (+225%) at this distance
const JAV_CD = 6;
const JAV_CAST = 0.25;
const BW_TICK = [10, 20, 30, 40, 50]; // BaseDamagePerTick (+5% AP), 4 ticks
const BW_TICKS = 4;
const BW_CD = [13, 12, 11, 10, 9];
const BW_CAST = 0.25; // wiki; game data lists no cast time
const BW_ARM = 1.5; // the trap arms over 1.5 s
const PS_AS = [20, 30, 40, 50, 60]; // BonusAS, percent
const PS_DURATION = 7;
const PS_CD = 12;
const PS_CAST = 0.25; // wiki; game data lists no cast time
// Cougar form, by Aspect of the Cougar rank
const TD_BASE = [5, 30, 55, 80]; // TakedownBaseDamage (+75% AD, +40% AP)
const TD_AMP = [1, 1.25, 1.5, 1.75]; // TakedownDamageAmp: +x% per 1% missing health
const TD_HUNTED = 1.3;
const TD_WINDOW = 10;
const PN_BASE = [50, 90, 130, 170]; // PounceDamage (+50% bonus AD, +30% AP)
const PN_HUNT_CD = [3, 2.5, 2, 1.5]; // PounceCooldown: cooldown after a Hunted Pounce
const PN_DASH = 0.25; // assumed: no dash speed in game data or the wiki
const SW_BASE = [70, 130, 190, 250]; // SwipeDamage (+70% bonus AD, +55% AP)
const SW_CAST = 0.25; // wiki
const COUGAR_CD = 6;
const R_CD = 3;
const HUNT_DURATION = 4;
const HUNT_EXTEND = 1.5;

const SURGE = 'nidalee.primalSurge';

/** Aspect of the Cougar's rank at a level (for tooltips, which get no ranks). */
const rRankAt = (level: number) => (level >= 16 ? 4 : level >= 11 ? 3 : level >= 6 ? 2 : 1);
const bonusAd = (s: StatSheet) => bonus(s, 'ad');

/** Javelin Toss damage multiplier: 1× up to 525 units, rising smoothly to 3.25× at 1300. */
export const javelinMult = (distance: number) =>
  1 + (JAV_MAX_MULT - 1) * Math.min(1, Math.max(0, (distance - JAV_NEAR) / (JAV_FAR - JAV_NEAR)));
const javMin = (rank: number, s: StatSheet) => rankValue(JAV_MIN, rank) + 0.5 * s.total.ap;
const bwTick = (rank: number, s: StatSheet) => rankValue(BW_TICK, rank) + 0.05 * s.total.ap;
const tdMin = (r: number, s: StatSheet) => rankValue(TD_BASE, r) + 0.75 * s.total.ad + 0.4 * s.total.ap;
/** Takedown: minimum damage increased by 1–1.75% per 1% of the target's missing health. */
export const takedownDamage = (r: number, s: StatSheet, missingFrac: number, hunted: boolean) =>
  tdMin(r, s) * (1 + rankValue(TD_AMP, r) * Math.min(1, Math.max(0, missingFrac))) * (hunted ? TD_HUNTED : 1);
const pnDamage = (r: number, s: StatSheet) => rankValue(PN_BASE, r) + 0.5 * bonusAd(s) + 0.3 * s.total.ap;
const swDamage = (r: number, s: StatSheet) => rankValue(SW_BASE, r) + 0.7 * bonusAd(s) + 0.55 * s.total.ap;

const nidState = simState((sim) => ({
  form: (sim.opt<string>(ID, 'startForm') === 'cougar' ? 'cougar' : 'human') as Form,
  /** Absolute time each form's Q/W/E come off cooldown (the inactive form's keep ticking). */
  readyAt: { human: { Q: 0, W: 0, E: 0 }, cougar: { Q: 0, W: 0, E: 0 } } as Record<Form, Record<Basic, number>>,
  huntedUntil: -1,
  /** The first Takedown / Pounce on a Hunted target is enhanced (per Hunt). */
  huntTakedown: false,
  huntPounce: false,
  takedownUntil: -1,
}));
type NidState = ReturnType<typeof nidState.init>;

const isHunted = (sim: SimApi, st: NidState) => sim.t <= st.huntedUntil + 1e-9;

/** Javelin Toss or Bushwhack hit: Hunt the target; in Human form this resets Aspect of the Cougar. */
function hunt(sim: SimApi, st: NidState) {
  st.huntedUntil = sim.t + HUNT_DURATION;
  st.huntTakedown = true;
  st.huntPounce = true;
  if (st.form === 'human') sim.setCooldownRemaining('R', 0);
}

const effect: Effect = {
  id: ID,
  name: 'Nidalee',
  kind: 'kit',
  options: [
    {
      id: 'startForm',
      label: 'Starting form',
      type: 'select',
      default: 'human',
      choices: [
        { value: 'human', label: 'Human (ranged)' },
        { value: 'cougar', label: 'Cougar (melee)' },
      ],
      affects: ['damage'],
      help: 'Form at the start of the combo/rotation. Q/W/E use the current form; R switches.',
    },
    {
      id: 'javelinDistance',
      label: 'Javelin Toss hit distance (units)',
      type: 'number',
      default: 900,
      min: 0,
      max: 1500,
      step: 25,
      affects: ['damage'],
      help: 'Damage rises from 1× at 525 units to 3.25× at 1300 units or more.',
    },
    {
      id: 'trapHits',
      label: 'Bushwhack traps hit the target',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'When off, Bushwhack is never cast in combos or rotations.',
    },
  ],
  notes: [
    'Javelin Toss hits at the end of its cast (no travel time); a Bushwhack trap springs once armed (1.5 s).',
  ],
  hooks: {
    init(sim) {
      sim.setMelee(sim.state(nidState).form === 'cougar');
    },
    onAttack(sim, h) {
      if (!h.basic) return;
      const st = sim.state(nidState);
      if (st.form !== 'cougar' || st.takedownUntil < sim.t) return;
      st.takedownUntil = -1;
      sim.restartCooldown('Q'); // cooldown starts after the empowered attack (wiki)
      const hunted = isHunted(sim, st) && st.huntTakedown;
      if (hunted) st.huntTakedown = false;
      const s = sim.sheet;
      const missing = 1 - sim.target.hp / sim.target.maxHp;
      // Takedown replaces the attack's damage; a crit adds (100% + Infinity Edge) AD as bonus magic damage.
      const crit = (sim.critMultiplier(totalCritDamage(s)) - 1) * s.total.ad;
      h.basic.multiplier = 0;
      h.basic.canCrit = false;
      h.basic.type = 'magic';
      h.basic.flat = takedownDamage(sim.rank('R'), s, missing, hunted) + crit;
      h.basic.source = hunted ? 'Q · Takedown (Hunted)' : 'Q · Takedown';
      h.basic.spell = true; // also spell damage: triggers spell effects (wiki)
    },
  },
};

/** One form's version of a Q/W/E slot. Cougar spells get Aspect of the Cougar's rank. */
interface FormSpell {
  name: string;
  cooldown(rank: number): number;
  lockout: number;
  canCast?(sim: SimApi, rank: number, st: NidState): boolean;
  cast(sim: SimApi, rank: number, st: NidState): void;
  describe(rank: number, sheet: StatSheet, target: TargetProfile): string;
}

function formAbility(slot: Basic, targetsEnemy: boolean, human: FormSpell, cougar: FormSpell): AbilityDef {
  const of = (st: NidState) => (st.form === 'cougar' ? cougar : human);
  const current = (sim?: SimApi) => (sim ? of(sim.state(nidState)) : human);
  const rankFor = (sim: SimApi, rank: number, st: NidState) => (st.form === 'cougar' ? Math.max(1, sim.rank('R')) : rank);
  const icon = kitIcon('Nidalee', slot);
  return {
    slot,
    name: `${human.name} / ${cougar.name}`,
    icon,
    forms: [
      { name: human.name, icon },
      { name: cougar.name, icon: formIcon('Nidalee', `Nidalee_${slot}2`) },
    ],
    maxRank: 5,
    targetsEnemy,
    // Cougar spells scale with R and work before their Human spell has a point.
    usableUnranked: (sim) => sim.state(nidState).form === 'cougar' && sim.rank('R') > 0,
    cooldown: (rank, _sheet, sim) => current(sim).cooldown(sim ? rankFor(sim, rank, sim.state(nidState)) : rank),
    lockout: (_rank, _sheet, sim) => current(sim).lockout,
    canCast(sim, rank) {
      const st = sim.state(nidState);
      return of(st).canCast?.(sim, rankFor(sim, rank, st), st) ?? true;
    },
    cast(sim, rank) {
      const st = sim.state(nidState);
      of(st).cast(sim, rankFor(sim, rank, st), st);
    },
    describe(rank, sheet, target) {
      const r = rRankAt(sheet.level);
      return [
        `Human · ${human.describe(rank, sheet, target)} (cooldown ${fmt(human.cooldown(rank), 1)} s)`,
        `Cougar · ${cougar.describe(r, sheet, target)} (cooldown ${fmt(cougar.cooldown(r), 1)} s)`,
      ];
    },
  };
}

export const nidalee: ChampionKit = {
  key: 'Nidalee',
  ranks: { ultLevels: [1, 6, 11, 16], freeUlt: true },
  effect,
  passive: {
    name: 'Prowl',
    icon: kitIcon('Nidalee', 'P'),
    describe() {
      return [
        'Javelin Toss or Bushwhack hits Hunt the target for 4 s and reset Aspect of the Cougar in Human form.',
        `The first Takedown on a Hunted target deals ${fmt((TD_HUNTED - 1) * 100)}% more damage; the first Pounce on it leaps farther and has a shorter cooldown.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // Javelin Toss, then Cougar: Pounce on the Hunted target, Takedown attack, Swipe.
  defaultCombo: ['Q', 'R', 'W', 'Q', 'AA', 'E'],
  defaultPriority: ['Q', 'W', 'E', 'R', 'AA'],
  abilities: {
    Q: formAbility(
      'Q',
      true,
      // Javelin Toss: "deals 70–150 (+50% AP) magic damage to the first enemy hit, increased by
      // 0%–225% based on distance travelled (525 to 1300 units)."
      {
        name: 'Javelin Toss',
        cooldown: () => JAV_CD,
        lockout: JAV_CAST,
        cast(sim, rank, st) {
          sim.schedule(JAV_CAST, () => {
            if (!sim.target.targetable) return;
            const raw = javMin(rank, sim.sheet) * javelinMult(sim.opt<number>(ID, 'javelinDistance'));
            sim.deal(hit(ID, 'Q', 'Q · Javelin Toss', 'magic', raw));
            hunt(sim, st);
          });
        },
        describe: (rank, sheet) =>
          `Javelin Toss: ${fmt(javMin(rank, sheet))}–${fmt(javMin(rank, sheet) * JAV_MAX_MULT)} magic by distance`,
      },
      // Takedown: "next basic attack within 10 s deals 5–80 (+75% AD) (+40% AP) magic damage,
      // increased by 1–1.75% per 1% of the target's missing health; +30% against Hunted targets.
      // Resets the basic attack timer."
      {
        name: 'Takedown',
        cooldown: () => COUGAR_CD,
        lockout: 0,
        cast(sim, _rank, st) {
          st.takedownUntil = sim.t + TD_WINDOW;
          sim.resetAttack();
        },
        describe: (r, sheet) =>
          `Takedown: next attack ${fmt(takedownDamage(r, sheet, 0, false))}–${fmt(takedownDamage(r, sheet, 1, false))} magic by missing health`,
      },
    ),
    W: formAbility(
      'W',
      true,
      // Bushwhack: "lays a trap that, when sprung, deals 10–50 (+5% AP) magic damage every second
      // for 4 s and Hunts the target."
      {
        name: 'Bushwhack',
        cooldown: (rank) => rankValue(BW_CD, rank),
        lockout: BW_CAST,
        canCast: (sim) => sim.opt<boolean>(ID, 'trapHits'),
        cast(sim, rank, st) {
          sim.schedule(BW_ARM, () => {
            if (!sim.target.targetable) return;
            hunt(sim, st);
            dot(sim, { source: 'W · Bushwhack', effectId: ID, type: 'magic', raw: bwTick(rank, sim.sheet), slot: 'W' }, BW_TICKS, 1);
          });
        },
        describe: (rank, sheet) => `Bushwhack: ${fmt(bwTick(rank, sheet) * BW_TICKS)} magic over 4 s`,
      },
      // Pounce: "dashes, dealing 50–170 (+50% bonus AD) (+30% AP) magic damage on arrival. On a
      // Hunted target: longer range, and the cooldown is reduced to 3/2.5/2/1.5 s."
      {
        name: 'Pounce',
        cooldown: () => COUGAR_CD,
        lockout: PN_DASH,
        cast(sim, r, st) {
          if (isHunted(sim, st) && st.huntPounce) {
            st.huntPounce = false;
            st.huntedUntil = Math.min(st.huntedUntil + HUNT_EXTEND, sim.t + HUNT_DURATION);
            sim.setCooldown('W', rankValue(PN_HUNT_CD, r));
          }
          sim.dash();
          sim.schedule(PN_DASH, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'W', 'W · Pounce', 'magic', pnDamage(r, sim.sheet), ['ability', 'aoe']));
          });
        },
        describe: (r, sheet) => `Pounce: ${fmt(pnDamage(r, sheet))} magic; ${rankValue(PN_HUNT_CD, r)} s cooldown on Hunted`,
      },
    ),
    E: formAbility(
      'E',
      false,
      // Primal Surge: "heals and grants 20–60% bonus attack speed for 7 s" (cast on herself).
      {
        name: 'Primal Surge',
        cooldown: () => PS_CD,
        lockout: PS_CAST,
        cast(sim, rank) {
          const amp = 1 + Math.min(1, (100 - sim.setting<number>('selfHealthPct')) / 95);
          heal(sim, 'Nidalee', 'E', 'E · Primal Surge', ([50, 75, 100, 125, 150][rank - 1] + 0.35 * sim.sheet.total.ap) * amp);
          const v = rankValue(PS_AS, rank);
          sim.setBuff(SURGE, [{ stat: 'attackSpeed', op: 'add', value: v, kind: 'buff', source: 'Primal Surge' }], PS_DURATION);
        },
        describe: (rank) => `Primal Surge: +${rankValue(PS_AS, rank)}% attack speed for ${PS_DURATION} s`,
      },
      // Swipe: "claws in a 180° arc, dealing 70–250 (+70% bonus AD) (+55% AP) magic damage."
      {
        name: 'Swipe',
        cooldown: () => COUGAR_CD,
        lockout: SW_CAST,
        cast(sim, r) {
          sim.schedule(SW_CAST, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'E', 'E · Swipe', 'magic', swDamage(r, sim.sheet), ['ability', 'aoe']));
          });
        },
        describe: (r, sheet) => `Swipe: ${fmt(swDamage(r, sheet))} magic`,
      },
    ),
    // Aspect of the Cougar: "switches between Human (ranged) and Cougar (melee) form."
    R: {
      slot: 'R',
      name: 'Aspect of the Cougar',
      icon: kitIcon('Nidalee', 'R'),
      forms: [
        { name: 'Aspect of the Cougar', icon: kitIcon('Nidalee', 'R') },
        { name: 'Aspect of the Cougar (to Human)', icon: formIcon('Nidalee', 'Nidalee_R2') },
      ],
      maxRank: 4,
      targetsEnemy: false,
      isCast: false, // form swaps don't count as casting an ability (no Spellblade)
      cooldown: () => R_CD,
      lockout: () => 0,
      // Keep a pending Takedown, and only switch when the other form has an ability ready.
      canCast(sim) {
        const st = sim.state(nidState);
        if (st.form === 'cougar' && st.takedownUntil >= sim.t) return false;
        const to: Form = st.form === 'human' ? 'cougar' : 'human';
        return BASICS.some(
          (s) => sim.rank(s) > 0 && st.readyAt[to][s] <= sim.t + 1e-9 && !(to === 'human' && s === 'W' && !sim.opt<boolean>(ID, 'trapHits')),
        );
      },
      cast(sim) {
        const st = sim.state(nidState);
        const from = st.form;
        const to: Form = from === 'human' ? 'cougar' : 'human';
        for (const s of BASICS) {
          st.readyAt[from][s] = sim.t + sim.cooldownRemaining(s);
          sim.setCooldownRemaining(s, Math.max(0, st.readyAt[to][s] - sim.t));
        }
        st.form = to;
        st.takedownUntil = -1; // switching loses an unused Takedown
        sim.setMelee(to === 'cougar');
      },
      describe(_rank, sheet) {
        const r = rRankAt(sheet.level);
        return [
          `Rank ${r} (levels 1/6/11/16): Cougar abilities scale with it.`,
          'Swaps Q/W/E; each form keeps its own cooldowns.',
        ];
      },
    },
  },
};

// Closed forms (Analytical). A combo: each press is in the form Nidalee is in then (Aspect of the
// Cougar presses switch it). A rotation switching forms: each human cast comes with cougar casts
// at their 6 s cooldown. Javelin and Bushwhack hits Hunt the target: Takedown deals 30% more.
const cougarR = (ctx: AnalyticContext) => Math.max(1, ctx.rank('R'));
const startForm = (ctx: AnalyticContext): Form => (ctx.opt<string>('startForm') === 'cougar' ? 'cougar' : 'human');
/** Human and cougar casts per use of a slot (a use being a press in a combo, a human cast in a rotation). */
function perUse(ctx: AnalyticContext, w: AnalyticWindow, slot: Basic, humanCd: number) {
  if (w.castTimes) {
    const presses = w.castTimes[slot] ?? [];
    if (!presses.length) return { human: 0, cougar: 0 };
    const swaps = w.castTimes.R ?? [];
    let cougar = 0;
    for (const t of presses) {
      const n = swaps.filter((r) => r <= t).length;
      if ((startForm(ctx) === 'cougar') !== (n % 2 === 1)) cougar++;
    }
    return { human: (presses.length - cougar) / presses.length, cougar: cougar / presses.length };
  }
  if (!w.used.has('R')) return startForm(ctx) === 'cougar' ? { human: 0, cougar: 1 } : { human: 1, cougar: 0 };
  return { human: 1, cougar: humanCd / COUGAR_CD };
}
const haste = (ctx: AnalyticContext, base: number) => (base * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);
nidalee.effect.analytic = {
  // Cougar Form is melee.
  meleeShare: (ctx, w) => formShare(w, startForm(ctx) === 'cougar', w.castTimes?.R) ?? (w.used.has('R') ? 0.5 : startForm(ctx) === 'cougar' ? 1 : 0),
  stats: (ctx, w) => {
    const e = ctx.rank('E');
    const up = e > 0 ? perUse(ctx, w, 'E', 1).human * uptime(w.castsBySlot.E ?? 0, w, PS_DURATION) : 0;
    return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * rankValue(PS_AS, e), kind: 'buff', source: 'Primal Surge' }] : [];
  },
  // Takedown replaces an attack.
  adjust: (ctx, w) => {
    w.autos = Math.max(0, w.autos - (w.castsBySlot.Q ?? 0) * perUse(ctx, w, 'Q', JAV_CD).cougar);
  },
};
nidalee.abilities.Q.analytic = {
  damage: (rank, ctx, w) => {
    const s = ctx.sheet;
    const k = perUse(ctx, w, 'Q', haste(ctx, JAV_CD));
    const crit = Math.min(1, s.total.critChance / 100) * (totalCritDamage(s) - 1) * s.total.ad;
    return [
      { source: 'Q · Javelin Toss', magic: k.human * javMin(rank, s) * javelinMult(ctx.opt<number>('javelinDistance')) },
      { source: 'Q · Takedown (Hunted)', magic: k.cougar * takedownDamage(cougarR(ctx), s, Math.max(0, 1 - ctx.targetHp), w.used.has('R')), basic: true, onHit: true },
      { source: 'Q · Takedown (Hunted)', physical: k.cougar * crit, basic: true },
    ];
  },
  hits: 2,
  presses: 1,
  // Each form keeps its own cooldown.
  charges: 2,
  resets: 1,
};
nidalee.abilities.W.analytic = {
  damage: (rank, ctx, w) => {
    const k = perUse(ctx, w, 'W', haste(ctx, rankValue(BW_CD, rank)));
    return [
      { source: 'W · Bushwhack', magic: k.human * (ctx.opt<boolean>('trapHits') ? BW_TICKS * bwTick(rank, ctx.sheet) : 0) },
      { source: 'W · Pounce', magic: k.cougar * pnDamage(cougarR(ctx), ctx.sheet), aoe: true },
    ];
  },
  hits: 1 + BW_TICKS,
  presses: 1,
  // Each form keeps its own cooldown.
  charges: 2,
  dash: 1,
};
nidalee.abilities.E.analytic = {
  damage: (_rank, ctx, w) => [{ source: 'E · Swipe', magic: perUse(ctx, w, 'E', haste(ctx, PS_CD)).cougar * swDamage(cougarR(ctx), ctx.sheet), aoe: true }],
  presses: 1,
  // Each form keeps its own cooldown.
  charges: 2,
  restore: (rank, ctx, w) => {
    const amp = 1 + Math.min(1, (100 - ctx.setting<number>('selfHealthPct')) / 95);
    return [{ type: 'heal', amount: perUse(ctx, w, 'E', 1).human * ([50, 75, 100, 125, 150][rank - 1] + 0.35 * ctx.sheet.total.ap) * amp }];
  },
};
nidalee.abilities.R.analytic = { damage: () => ({}), hits: 0 };
