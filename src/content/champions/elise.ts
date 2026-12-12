/**
 * Elise — values from CommunityDragon elise.bin.json (reference/kits/Elise.json, 16.24),
 * mechanics from the League Wiki.
 *
 * Two forms share the Q/W/E slots: Human (Neurotoxin, Volatile Spiderling, Cocoon) and Spider
 * (Venomous Bite, Skittering Frenzy, Rappel). Each slot's def dispatches on the current form
 * (per-run state); each form keeps its own cooldowns, saved and restored on Spider Form as in
 * jayce.ts. Spider abilities share the rank of their Human counterpart.
 *
 * Spiderlings: Human abilities that hit store one (up to 2/3/4/5 by R rank); Spider Form
 * summons the stored ones (at full health), which attack the target until killed (an option)
 * or stored again when Elise turns Human.
 */
import { formShare, uptime } from '../../engine/analytic';
import { simState, type AbilityDef, type ChampionKit, type Effect, type SimApi, type StatSheet, type TargetProfile, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { formIcon, heal, hit, kitIcon } from './shared';

const ID = 'kit:Elise';
type Form = 'human' | 'spider';
const BASICS = ['Q', 'W', 'E'] as const;
type Basic = (typeof BASICS)[number];

// Human form
const HQ_BASE = [40, 70, 100, 130, 160]; // + (4% + 3% per 100 AP) of current health
const HQ_CD = 6;
const HQ_CAST = 0.25;
const HW_BASE = [60, 100, 140, 180, 220]; // (+75% AP)
const HW_CD = 12;
const HW_CAST = 0.125; // wiki; game data lists no cast time
const HW_EXPLODE = 1; // waits 0.75 s, then crawls to the target
const HE_STUN = [1.6, 1.8, 2, 2.2, 2.4];
const HE_CD = [12, 11.5, 11, 10.5, 10];
const HE_CAST = 0.25;
// Spider form
const SQ_BASE = [50, 80, 110, 140, 170]; // + (8% + 3% per 100 AP) of missing health
const SQ_CD = 6;
const SQ_CAST = 0.25;
const SW_PASSIVE_AS = [5, 10, 15, 20, 25]; // spiderlings, percent
const SW_ACTIVE_AS = [70, 85, 100, 115, 130]; // Elise and spiderlings, percent
const SW_DURATION = 3;
const SW_CD = 6; // EliseSpiderW cooldown
const SE_CD = [22, 21, 20, 19, 18];
const SE_AMP = [0.4, 0.55, 0.7, 0.85, 1]; // PBonusIncrease: Spider Queen damage +40–100%
const SE_AMP_DURATION = 5;
const SE_LOCKOUT = 1; // 0.6 s lift-off + 0.4 s descent, recast right away
// Spider Form (R), by rank
const R_CD = 3;
const R_ONHIT = [14, 24, 34, 44]; // PassiveBonusDamage (+15% AP)
const SPIDERLING_CAP = [2, 3, 4, 5];
const SPIDERLING_DMG = [10, 20, 30, 40]; // (+15% AP)
const SPIDERLING_AS = 0.665;

const FRENZY = 'elise.frenzy';

const rRankAt = (level: number) => (level >= 16 ? 4 : level >= 11 ? 3 : level >= 6 ? 2 : 1);

export const neurotoxinDamage = (rank: number, s: StatSheet, currentHp: number) =>
  rankValue(HQ_BASE, rank) + (0.04 + 0.0003 * s.total.ap) * currentHp;
const hwDamage = (rank: number, s: StatSheet) => rankValue(HW_BASE, rank) + 0.75 * s.total.ap;
export const biteDamage = (rank: number, s: StatSheet, missingHp: number) =>
  rankValue(SQ_BASE, rank) + (0.08 + 0.0003 * s.total.ap) * missingHp;
export const spiderOnHit = (r: number, s: StatSheet) => rankValue(R_ONHIT, r) + 0.15 * s.total.ap;
export const spiderlingHit = (r: number, s: StatSheet) => rankValue(SPIDERLING_DMG, r) + 0.15 * s.total.ap;

const eliseState = simState((sim) => {
  const cap = rankValue(SPIDERLING_CAP, sim.rank('R'));
  return {
    form: (sim.opt<string>(ID, 'startForm') === 'spider' ? 'spider' : 'human') as Form,
    /** Absolute time each form's Q/W/E come off cooldown (the inactive form's keep ticking). */
    readyAt: { human: { Q: 0, W: 0, E: 0 }, spider: { Q: 0, W: 0, E: 0 } } as Record<Form, Record<Basic, number>>,
    stored: Math.max(0, Math.min(cap, Math.round(sim.opt<number>(ID, 'spiderlingsStart')))),
    active: 0,
    spiderGen: 0,
    spiderUntil: -1,
    rappelUntil: -1,
    rappelAmp: 0,
  };
});
type EliseState = ReturnType<typeof eliseState.init>;

/** A Human ability hit an enemy: store a dormant Spiderling. */
function store(sim: SimApi, st: EliseState) {
  st.stored = Math.min(rankValue(SPIDERLING_CAP, sim.rank('R')), st.stored + 1);
}

/** Spider Form: stored Spiderlings come out and attack until killed or stored again. */
function summon(sim: SimApi, st: EliseState) {
  st.active = st.stored;
  st.stored = 0;
  if (st.active <= 0) return;
  const gen = ++st.spiderGen;
  st.spiderUntil = sim.t + sim.opt<number>(ID, 'spiderlingLifetime');
  const alive = () => st.spiderGen === gen && sim.t <= st.spiderUntil + 1e-9;
  const interval = () => {
    const w = sim.rank('W');
    const bonusAs = (w > 0 ? rankValue(SW_PASSIVE_AS, w) : 0) + (sim.hasBuff(FRENZY) ? rankValue(SW_ACTIVE_AS, w) : 0);
    return 1 / (SPIDERLING_AS * (1 + bonusAs / 100));
  };
  const attack = () => {
    if (!alive()) {
      if (st.spiderGen === gen) st.active = 0; // killed
      return;
    }
    // All Spiderlings' attacks as one instance: spell damage, area damage for spell effects.
    if (sim.target.targetable)
      sim.deal(hit(ID, 'R', 'R · Spiderlings', 'magic', st.active * spiderlingHit(sim.rank('R'), sim.sheet), ['ability', 'aoe']));
    sim.schedule(interval(), attack, 'dot');
  };
  // 'dot' so pending Spiderling attacks don't extend a combo's duration.
  sim.schedule(interval(), attack, 'dot');
}

/** Turning Human: surviving Spiderlings are stored again. */
function unsummon(sim: SimApi, st: EliseState) {
  if (st.active > 0 && sim.t <= st.spiderUntil + 1e-9) st.stored = Math.min(rankValue(SPIDERLING_CAP, sim.rank('R')), st.stored + st.active);
  st.active = 0;
  st.spiderGen++;
}

/**
 * Elise in closed form: switching forms (R in use) she casts both forms' spells, each at its own
 * cooldown, so a use of Q/W/E is one human and one spider cast; she spends about three quarters
 * of the fight in Spider Form (its spells are quicker to chain). Without switching she stays in
 * her starting form.
 */
const spiderShare = (ctx: AnalyticContext, w: AnalyticWindow) =>
  ctx.rank('R') > 0 && w.used.has('R') ? 0.75 : ctx.opt<string>('startForm') === 'spider' ? 1 : 0;
const both = (ctx: AnalyticContext, w: AnalyticWindow) => spiderShare(ctx, w) > 0 && spiderShare(ctx, w) < 1;
/**
 * Spiderling attacks (each hit: all of them). They come out in Spider Form: one stored per human
 * spell hit, up to the cap (returning to storage on the way back, so a rotation keeps the cap).
 * A combo: those stored before turning into a spider, attacking for their lifetime.
 */
function spiderlings(ctx: AnalyticContext, w: AnalyticWindow) {
  const r = Math.max(1, ctx.rank('R'));
  const share = spiderShare(ctx, w);
  if (share <= 0) return 0;
  const cap = rankValue(SPIDERLING_CAP, r);
  const start = Math.round(ctx.opt<number>('spiderlingsStart'));
  let n = cap;
  if (w.fresh) {
    const rAt = w.castTimes?.R?.[0] ?? 0;
    const human = (['Q', 'W', 'E'] as const).reduce((a, k) => a + (w.castTimes?.[k] ?? []).filter((t) => t < rAt).length, 0);
    n = share >= 1 ? start : Math.min(cap, start + human);
  }
  const wr = ctx.rank('W');
  const life = Math.max(0, ctx.opt<number>('spiderlingLifetime'));
  const time = w.fresh ? life : w.duration * share;
  // Skittering Frenzy speeds them up too (3 s per spider W).
  const frenzy = wr > 0 && time > 0 ? Math.min(1, (SW_DURATION * (w.castsBySlot.W ?? 0) * (w.fresh ? 0.5 : share)) / time) : 0;
  const as = SPIDERLING_AS * (1 + ((wr > 0 ? rankValue(SW_PASSIVE_AS, wr) : 0) + frenzy * (wr > 0 ? rankValue(SW_ACTIVE_AS, wr) : 0)) / 100);
  return Math.max(0, n) * as * time;
}

const effect: Effect = {
  id: ID,
  name: 'Elise',
  kind: 'kit',
  analytic: {
    // Spider Form is melee.
    meleeShare: (ctx, w) => formShare(w, ctx.opt<string>('startForm') === 'spider', w.castTimes?.R) ?? spiderShare(ctx, w),
    damage: (ctx, w) => {
      const r = Math.max(1, ctx.rank('R'));
      const share = spiderShare(ctx, w);
      const rappel = ctx.rank('E') > 0 ? rankValue(SE_AMP, ctx.rank('E')) * uptime(w.castsBySlot.E ?? 0, w, SE_AMP_DURATION) * (both(ctx, w) ? 0.5 : 1) : 0;
      return [
        { source: 'R · Spider Form attack', magic: w.autos * share * spiderOnHit(r, ctx.sheet) * (1 + rappel), onHit: true },
        // Each spiderling hit is all of them attacking together.
        { source: 'R · Spiderlings', magic: spiderlings(ctx, w) * spiderlingHit(r, ctx.sheet), aoe: true },
      ];
    },
    restore: (ctx, w) => [{ type: 'heal', source: 'R · Spider Form', amount: w.autos * spiderShare(ctx, w) * ([6, 8, 10, 12][Math.max(0, ctx.rank('R') - 1)] + 0.08 * ctx.sheet.total.ap) }],
    stats: (ctx, w) => {
      const wr = ctx.rank('W');
      const up = wr > 0 && spiderShare(ctx, w) > 0 ? uptime(w.castsBySlot.W ?? 0, w, SW_DURATION) : 0;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: rankValue(SW_ACTIVE_AS, wr) * up, kind: 'buff', source: 'Skittering Frenzy' }] : [];
    },
  },
  options: [
    {
      id: 'startForm',
      label: 'Starting form',
      type: 'select',
      default: 'human',
      choices: [
        { value: 'human', label: 'Human (ranged)' },
        { value: 'spider', label: 'Spider (melee)' },
      ],
      affects: ['damage'],
      help: 'Form at the start of the combo/rotation. Q/W/E use the current form; R switches.',
    },
    {
      id: 'spiderlingsStart',
      label: 'Stored Spiderlings at fight start',
      type: 'number',
      default: 5,
      min: 0,
      max: 5,
      step: 1,
      affects: ['damage'],
      help: 'Capped at 2/3/4/5 by Spider Form rank. Human abilities that hit store one more each.',
    },
    {
      id: 'spiderlingLifetime',
      label: 'Spiderlings survive for (s) after Spider Form',
      type: 'number',
      default: 6,
      min: 0,
      max: 60,
      step: 1,
      affects: ['damage'],
      help: 'How long the summoned Spiderlings keep attacking before the enemy kills them. They return at full health on the next Spider Form.',
    },
  ],
  notes: [
    'Neurotoxin and Cocoon hit at the end of their cast (no travel time); Volatile Spiderling explodes 1 s after the cast.',
    'Spiderlings all attack together, as one hit, until their chosen lifetime ends.',
  ],
  hooks: {
    init(sim) {
      const st = sim.state(eliseState);
      sim.setMelee(st.form === 'spider');
      if (st.form === 'spider') summon(sim, st);
    },
    onAttack(sim, h) {
      if (!h.basic) return; // Venomous Bite applies on-hits but isn't a basic attack
      const st = sim.state(eliseState);
      if (st.form !== 'spider') return;
      const amp = sim.t <= st.rappelUntil + 1e-9 ? st.rappelAmp : 0;
      const raw = spiderOnHit(sim.rank('R'), sim.sheet) * (1 + amp);
      h.addOnHit(hit(ID, 'R', amp ? 'R · Spider Form attack (Rappel)' : 'R · Spider Form attack', 'magic', raw, ['onHit']));
      heal(sim, 'Elise', 'R', 'R · Spider Form', [6, 8, 10, 12][Math.max(0, sim.rank('R') - 1)] + 0.08 * sim.sheet.total.ap);
    },
  },
};

/** One form's version of a Q/W/E slot. */
interface FormSpell {
  name: string;
  cooldown(rank: number): number;
  lockout: number;
  canCast?(sim: SimApi, rank: number, st: EliseState): boolean;
  cast(sim: SimApi, rank: number, st: EliseState): void;
  describe(rank: number, sheet: StatSheet, target: TargetProfile): string;
}

function formAbility(slot: Basic, targetsEnemy: boolean, human: FormSpell, spider: FormSpell): AbilityDef {
  const of = (st: EliseState) => (st.form === 'spider' ? spider : human);
  const current = (sim?: SimApi) => (sim ? of(sim.state(eliseState)) : human);
  const icon = kitIcon('Elise', slot);
  return {
    slot,
    name: `${human.name} / ${spider.name}`,
    icon,
    forms: [
      { name: human.name, icon },
      { name: spider.name, icon: formIcon('Elise', `EliseSpider${slot}`) },
    ],
    maxRank: 5,
    targetsEnemy,
    cooldown: (rank, _sheet, sim) => current(sim).cooldown(rank),
    lockout: (_rank, _sheet, sim) => current(sim).lockout,
    canCast(sim, rank) {
      const st = sim.state(eliseState);
      return of(st).canCast?.(sim, rank, st) ?? true;
    },
    cast(sim, rank) {
      const st = sim.state(eliseState);
      of(st).cast(sim, rank, st);
    },
    describe(rank, sheet, target) {
      return [
        `Human · ${human.describe(rank, sheet, target)} (cooldown ${fmt(human.cooldown(rank), 1)} s)`,
        `Spider · ${spider.describe(rank, sheet, target)} (cooldown ${fmt(spider.cooldown(rank), 1)} s)`,
      ];
    },
  };
}

export const elise: ChampionKit = {
  key: 'Elise',
  ranks: { ultLevels: [1, 6, 11, 16], freeUlt: true },
  effect,
  passive: {
    name: 'Spider Queen',
    icon: kitIcon('Elise', 'P'),
    describe(sheet) {
      const r = rRankAt(sheet.level);
      return [
        `Human: abilities that hit store a Spiderling (up to ${rankValue(SPIDERLING_CAP, r)}).`,
        `Spider: attacks deal +${fmt(spiderOnHit(r, sheet))} magic; Spiderlings hit for ${fmt(spiderlingHit(r, sheet))} magic (${SPIDERLING_AS} attacks/s).`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  // Cocoon, Neurotoxin, Volatile Spiderling, then Spider: Venomous Bite, Skittering Frenzy attacks.
  defaultCombo: ['E', 'Q', 'W', 'R', 'Q', 'W', 'AA', 'AA', 'AA'],
  // Spider: Rappel before Skittering Frenzy so the frenzy isn't spent in the air.
  defaultPriority: ['Q', 'E', 'W', 'R', 'AA'],
  abilities: {
    Q: formAbility(
      'Q',
      true,
      // Neurotoxin: "deals 40–160 magic damage plus 4% (+3% per 100 AP) of the target's current health."
      {
        name: 'Neurotoxin',
        cooldown: () => HQ_CD,
        lockout: HQ_CAST,
        cast(sim, rank, st) {
          sim.schedule(HQ_CAST, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'Q', 'Q · Neurotoxin', 'magic', neurotoxinDamage(rank, sim.sheet, sim.target.hp)));
            store(sim, st);
          });
        },
        describe: (rank, sheet) =>
          `Neurotoxin: ${fmt(rankValue(HQ_BASE, rank))} + ${fmt(4 + 0.03 * sheet.total.ap, 1)}% current health magic`,
      },
      // Venomous Bite: "lunges at the target, dealing 50–170 magic damage plus 8% (+3% per 100 AP)
      // of its missing health, applying on-hit effects."
      {
        name: 'Venomous Bite',
        cooldown: () => SQ_CD,
        lockout: SQ_CAST,
        cast(sim, rank) {
          sim.dash();
          sim.schedule(SQ_CAST, () => {
            if (!sim.target.targetable) return;
            const missing = sim.target.maxHp - sim.target.hp;
            sim.strike(hit(ID, 'Q', 'Q · Venomous Bite', 'magic', biteDamage(rank, sim.sheet, missing)), { isAttack: false });
          });
        },
        describe: (rank, sheet) =>
          `Venomous Bite: ${fmt(rankValue(SQ_BASE, rank))} + ${fmt(8 + 0.03 * sheet.total.ap, 1)}% missing health magic, applies on-hit`,
      },
    ),
    W: formAbility(
      'W',
      true,
      // Volatile Spiderling: "a spiderling crawls to the target and explodes for 60–220 (+75% AP)
      // magic damage."
      {
        name: 'Volatile Spiderling',
        cooldown: () => HW_CD,
        lockout: HW_CAST,
        cast(sim, rank, st) {
          sim.schedule(HW_EXPLODE, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'W', 'W · Volatile Spiderling', 'magic', hwDamage(rank, sim.sheet), ['ability', 'aoe']));
            store(sim, st);
          });
        },
        describe: (rank, sheet) => `Volatile Spiderling: ${fmt(hwDamage(rank, sheet))} magic`,
      },
      // Skittering Frenzy: "Passive: Spiderlings gain 5–25% bonus attack speed. Active: Elise and
      // her Spiderlings gain 70–130% bonus attack speed for 3 s; resets the attack timer."
      {
        name: 'Skittering Frenzy',
        cooldown: () => SW_CD,
        lockout: 0,
        cast(sim, rank) {
          const v = rankValue(SW_ACTIVE_AS, rank);
          sim.setBuff(FRENZY, [{ stat: 'attackSpeed', op: 'add', value: v, kind: 'buff', source: 'Skittering Frenzy' }], SW_DURATION);
          sim.resetAttack();
        },
        describe: (rank) =>
          `Skittering Frenzy: +${rankValue(SW_ACTIVE_AS, rank)}% attack speed for ${SW_DURATION} s (Spiderlings +${rankValue(SW_PASSIVE_AS, rank)}% passive)`,
      },
    ),
    E: formAbility(
      'E',
      false,
      // Cocoon: "stuns the first enemy hit for 1.6–2.4 s." No damage.
      {
        name: 'Cocoon',
        cooldown: (rank) => rankValue(HE_CD, rank),
        lockout: HE_CAST,
        cast(sim, rank, st) {
          sim.schedule(HE_CAST, () => {
            if (!sim.target.targetable) return;
            sim.applyCC('stun', rankValue(HE_STUN, rank));
            store(sim, st);
          });
        },
        describe: (rank) => `Cocoon: ${fmt(rankValue(HE_STUN, rank), 1)} s stun`,
      },
      // Rappel: "Elise ascends, then descends on the target; Spider Queen's bonus damage is
      // increased by 40–100% for 5 s."
      {
        name: 'Rappel',
        cooldown: (rank) => rankValue(SE_CD, rank),
        lockout: SE_LOCKOUT,
        cast(sim, rank, st) {
          sim.schedule(SE_LOCKOUT, () => {
            if (st.form === 'spider') sim.restartCooldown('E'); // cooldown starts on landing (wiki)
            sim.dash();
            st.rappelUntil = sim.t + SE_AMP_DURATION;
            st.rappelAmp = rankValue(SE_AMP, rank);
          });
        },
        describe: (rank) => `Rappel: Spider Form attack damage +${fmt(rankValue(SE_AMP, rank) * 100)}% for ${SE_AMP_DURATION} s`,
      },
    ),
    // Spider Form: "transforms into a spider (melee): attacks deal 14–44 (+15% AP) bonus magic
    // damage, and stored Spiderlings (10–40 (+15% AP) magic per attack) are summoned."
    R: {
      slot: 'R',
      name: 'Spider Form / Human Form',
      icon: kitIcon('Elise', 'R'),
      forms: [
        { name: 'Spider Form', icon: kitIcon('Elise', 'R') },
        { name: 'Human Form', icon: kitIcon('Elise', 'R') },
      ],
      maxRank: 4,
      targetsEnemy: false,
      isCast: false, // form swaps don't count as casting an ability (no Spellblade)
      cooldown: () => R_CD,
      lockout: () => 0,
      // Don't cut Skittering Frenzy short; only switch when the other form has an ability ready.
      canCast(sim) {
        const st = sim.state(eliseState);
        if (sim.hasBuff(FRENZY)) return false;
        const to: Form = st.form === 'human' ? 'spider' : 'human';
        return BASICS.some((s) => sim.rank(s) > 0 && st.readyAt[to][s] <= sim.t + 1e-9);
      },
      cast(sim) {
        const st = sim.state(eliseState);
        const from = st.form;
        const to: Form = from === 'human' ? 'spider' : 'human';
        for (const s of BASICS) {
          st.readyAt[from][s] = sim.t + sim.cooldownRemaining(s);
          sim.setCooldownRemaining(s, Math.max(0, st.readyAt[to][s] - sim.t));
        }
        st.form = to;
        sim.clearBuff(FRENZY); // ends early on a form swap
        if (to === 'spider') summon(sim, st);
        else unsummon(sim, st);
        sim.setMelee(to === 'spider');
      },
      describe(rank, sheet) {
        return [
          `Spider attacks +${fmt(spiderOnHit(rank, sheet))} magic; up to ${rankValue(SPIDERLING_CAP, rank)} Spiderlings, ${fmt(spiderlingHit(rank, sheet))} magic per attack`,
          'Swaps Q/W/E; each form keeps its own cooldowns.',
        ];
      },
    },
  },
};

// Closed forms (Analytical): each use is one cast per form while switching.
elise.abilities.Q.analytic = {
  damage: (rank, ctx, w) => {
    const share = spiderShare(ctx, w);
    const k = both(ctx, w) ? 1 : 0;
    return [
      { source: 'Q · Neurotoxin', magic: (share < 1 ? 1 : 0) * neurotoxinDamage(rank, ctx.sheet, ctx.targetHp * ctx.target.maxHealth) },
      { source: 'Q · Venomous Bite', magic: (share >= 1 || k ? 1 : 0) * biteDamage(rank, ctx.sheet, (1 - ctx.targetHp) * ctx.target.maxHealth) },
    ];
  },
  hits: 2,
  // Switching forms, a combo presses it once per form.
  presses: 2,
  charges: 2,
};
elise.abilities.W.analytic = {
  damage: (rank, ctx, w) => ({ magic: spiderShare(ctx, w) < 1 ? hwDamage(rank, ctx.sheet) : 0 }),
  aoe: true,
  presses: 2,
  charges: 2,
};
elise.abilities.E.analytic = { damage: () => ({}), hits: 0, cc: 1, immobilize: 1 };
elise.abilities.R.analytic = { damage: () => ({}), hits: 0 };
