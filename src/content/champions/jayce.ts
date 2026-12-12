/**
 * Jayce — values from CommunityDragon jayce.bin.json (reference/kits/Jayce.json, 16.24),
 * mechanics from the League Wiki.
 *
 * Two forms share the Q/W/E slots: Mercury Hammer (To the Skies!, Lightning Field, Thundering
 * Blow) and Mercury Cannon (Shock Blast, Hyper Charge, Acceleration Gate). Each slot's def
 * dispatches on the current form (per-run state). Each form keeps its own cooldowns: on
 * Transform the active form's remaining cooldowns are saved as absolute ready times (they keep
 * ticking in the other form, as in game) and the other form's are restored with
 * `setCooldownRemaining`. Casts set their own form's cooldown with `setCooldown`.
 *
 * Transform has a single rank; its values step up at levels 6/11/16 (game data
 * `levelBreakpoints`), so it is modeled as rank 1 from level 1, free, scaling with level.
 */
import { critFactor, formShare, uptime } from '../../engine/analytic';
import { bonus, simState, type AbilityDef, type AnalyticContext, type AnalyticWindow, type ChampionKit, type Effect, type SimApi, type StatSheet, type TargetProfile } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { dot, formIcon, hit, kitIcon } from './shared';

const ID = 'kit:Jayce';
type Form = 'hammer' | 'cannon';
const BASICS = ['Q', 'W', 'E'] as const;
type Basic = (typeof BASICS)[number];

// Hammer Stance
const HQ_BASE = [60, 110, 160, 210, 260, 310];
const HQ_CD = [16, 14, 12, 10, 8, 6];
const HQ_LEAP = 0.5; // the leap takes 0.5 s; damage on landing
const HW_BASE = [140, 200, 260, 320, 380, 440]; // total over 4 s
const HW_CD = 10;
const HW_TICKS = 4;
const HE_PCT = [0.08, 0.108, 0.136, 0.164, 0.192, 0.22];
const HE_CD = [20, 18, 16, 14, 12, 10];
const HE_CAST = 0.25;
// Cannon Stance
const CQ_BASE = [80, 121, 162, 203, 244, 285];
const CQ_CD = 8;
const CQ_CAST = 0.2143;
const CQ_GATE_MULT = 1.4;
const CW_PCT = [0.7, 0.78, 0.86, 0.94, 1.02, 1.1];
const CW_CD = [13, 11.4, 9.8, 8.2, 6.6, 5];
const CW_ATTACKS = 3;
const CW_DURATION = 3.6; // bin Duration 3.6 (the wiki says 4 s)
const CW_AS = 360; // bonus attack speed, percent
const CE_CD = 16;
const GATE_DURATION = 4;
// Transform (R): values by level breakpoints 1/6/11/16
const R_CD = 6;
const R_LEVELS = [1, 6, 11, 16];
const R_HAMMER_DMG = [25, 60, 95, 130];
const R_HAMMER_RESISTS = [5, 12, 19, 26];
const R_CANNON_SHRED = [0.2, 0.25, 0.3, 0.35];
const R_SHRED_DURATION = 5;

const HYPER = 'jayce.hyperCharge';
const SHRED = 'jayce.shred';

const tier = (level: number) => Math.max(0, R_LEVELS.filter((l) => level >= l).length - 1);
const bonusAd = (s: StatSheet) => bonus(s, 'ad');

const hqDamage = (rank: number, s: StatSheet) => rankValue(HQ_BASE, rank) + 1.35 * bonusAd(s);
const hwDamage = (rank: number, s: StatSheet) => rankValue(HW_BASE, rank) + s.total.ap;
const heDamage = (rank: number, s: StatSheet, maxHp: number) => rankValue(HE_PCT, rank) * maxHp + bonusAd(s);
const cqDamage = (rank: number, s: StatSheet) => rankValue(CQ_BASE, rank) + 1.3 * bonusAd(s);
export const hammerAttackBonus = (s: StatSheet) => R_HAMMER_DMG[tier(s.level)] + 0.3 * bonusAd(s);
export const hammerResists = (s: StatSheet) => R_HAMMER_RESISTS[tier(s.level)] + 0.075 * bonusAd(s);

const jayceState = simState((sim) => ({
  form: (sim.opt<string>(ID, 'startForm') === 'hammer' ? 'hammer' : 'cannon') as Form,
  /** Absolute time each form's Q/W/E come off cooldown (the inactive form's keep ticking). */
  readyAt: { hammer: { Q: 0, W: 0, E: 0 }, cannon: { Q: 0, W: 0, E: 0 } } as Record<Form, Record<Basic, number>>,
  /** The next basic attack is empowered by the last Transform (into this form). */
  empower: null as Form | null,
  hyperLeft: 0,
  hyperRank: 0,
  hyperId: 0,
  gateUntil: -1,
  shredPct: 0,
}));
type JayceState = ReturnType<typeof jayceState.init>;

/** Hyper Charge ends (3 attacks used, or 4 s passed): its cooldown starts now ("post-effect"). */
function endHyper(sim: SimApi, st: JayceState) {
  st.hyperLeft = 0;
  sim.clearBuff(HYPER);
  sim.setCooldown('W', rankValue(CW_CD, st.hyperRank));
}

const shredReduction = { pct: 0 };

const effect: Effect = {
  id: ID,
  name: 'Jayce',
  kind: 'kit',
  options: [
    {
      id: 'startForm',
      label: 'Starting form',
      type: 'select',
      default: 'cannon',
      choices: [
        { value: 'cannon', label: 'Mercury Cannon (ranged)' },
        { value: 'hammer', label: 'Mercury Hammer (melee)' },
      ],
      affects: ['damage'],
      help: 'Form at the start of the combo/rotation. Q/W/E use the current form; R switches.',
    },
    {
      id: 'gateQ',
      label: 'Shock Blast goes through Acceleration Gate',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Shock Blast cast within 4 s after Acceleration Gate deals 40% more damage.',
    },
    {
      id: 'hammerEhp',
      label: 'eHP in Hammer Stance (bonus armor and MR)',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Shock Blast hits at the end of its cast (no travel time); Acceleration Gate must be cast first.',
    'Transform waits until Hyper Charge attacks are used.',
  ],
  hooks: {
    init(sim) {
      sim.setMelee(sim.state(jayceState).form === 'hammer');
    },
    onAttack(sim, h) {
      if (!h.basic) return; // abilities applying on-hit (none of Jayce's) don't consume these
      const st = sim.state(jayceState);
      if (st.hyperLeft > 0) {
        h.basic.multiplier = rankValue(CW_PCT, st.hyperRank);
        h.basic.source = 'W · Hyper Charge attack';
        if (--st.hyperLeft === 0) endHyper(sim, st);
      }
      if (st.empower === 'hammer') {
        h.addOnHit(hit(ID, 'R', 'R · Mercury Hammer empowered attack', 'magic', hammerAttackBonus(sim.sheet), ['onHit']));
      } else if (st.empower === 'cannon') {
        st.shredPct = R_CANNON_SHRED[tier(sim.level)];
        // Applies with the hit, so it reduces resists for the damage after this attack.
        sim.schedule(0, () => sim.target.setDebuff(SHRED, R_SHRED_DURATION));
      }
      st.empower = null;
    },
    resistReduction(sim) {
      if (!sim.target.hasDebuff(SHRED)) return undefined;
      shredReduction.pct = sim.state(jayceState).shredPct;
      return shredReduction;
    },
  },
  defense(ctx) {
    if (!ctx.opt<boolean>('hammerEhp')) return undefined;
    const r = hammerResists(ctx.sheet);
    return { armor: r, mr: r, describe: () => [`Hammer Stance: +${fmt(r, 1)} armor and magic resist`] };
  },
};

/** One form's version of a Q/W/E slot. */
interface FormSpell {
  name: string;
  cooldown(rank: number): number;
  /** Cast time / leap: how long Jayce can't act. */
  lockout: number;
  canCast?(sim: SimApi, rank: number, st: JayceState): boolean;
  cast(sim: SimApi, rank: number, st: JayceState): void;
  describe(rank: number, sheet: StatSheet, target: TargetProfile): string;
}

/** A slot whose def dispatches on the current form. */
function formAbility(slot: Basic, targetsEnemy: boolean, hammer: FormSpell, cannon: FormSpell): AbilityDef {
  const of = (st: JayceState) => (st.form === 'hammer' ? hammer : cannon);
  // Outside simulation (tooltips) there is no current form: show Hammer's values.
  const current = (sim?: SimApi) => (sim ? of(sim.state(jayceState)) : hammer);
  const icon = kitIcon('Jayce', slot);
  return {
    slot,
    name: `${hammer.name} / ${cannon.name}`,
    icon,
    forms: [
      { name: hammer.name, icon: formIcon('Jayce', `Jayce${slot}_Melee`) },
      { name: cannon.name, icon: formIcon('Jayce', `Jayce${slot}_Ranged`) },
    ],
    maxRank: 6,
    targetsEnemy,
    cooldown: (rank, _sheet, sim) => current(sim).cooldown(rank),
    lockout: (_rank, _sheet, sim) => current(sim).lockout,
    canCast(sim, rank) {
      const st = sim.state(jayceState);
      return of(st).canCast?.(sim, rank, st) ?? true;
    },
    cast(sim, rank) {
      const st = sim.state(jayceState);
      of(st).cast(sim, rank, st);
    },
    describe(rank, sheet, target) {
      return [
        `Hammer · ${hammer.describe(rank, sheet, target)} (cooldown ${fmt(hammer.cooldown(rank), 1)} s)`,
        `Cannon · ${cannon.describe(rank, sheet, target)} (cooldown ${fmt(cannon.cooldown(rank), 1)} s)`,
      ];
    },
  };
}

export const jayce: ChampionKit = {
  key: 'Jayce',
  ranks: { ultLevels: [1], freeUlt: true },
  effect,
  passive: {
    name: 'Hextech Capacitor',
    icon: kitIcon('Jayce', 'P'),
    describe(sheet) {
      const t = tier(sheet.level);
      return [
        'Transforming grants 30 bonus movement speed for 0.75 s.',
        `Hammer Stance: +${fmt(hammerResists(sheet), 1)} armor and MR; next attack +${fmt(hammerAttackBonus(sheet))} magic damage.`,
        `Cannon Stance: next attack reduces armor and MR by ${fmt(R_CANNON_SHRED[t] * 100)}% for ${R_SHRED_DURATION} s.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  // From Cannon: gate + Shock Blast, Hyper Charge attacks, then Hammer: leap, empowered attack, field, knockback.
  defaultCombo: ['E', 'Q', 'W', 'AA', 'AA', 'AA', 'R', 'Q', 'AA', 'W', 'E'],
  // Gate before Shock Blast; Transform only once the current form's spells are on cooldown.
  defaultPriority: ['E', 'Q', 'W', 'R', 'AA'],
  abilities: {
    Q: formAbility(
      'Q',
      true,
      // To the Skies!: "leaps to the target enemy, dealing 60–310 (+135% bonus AD) physical
      // damage to nearby enemies on arrival and slowing them by 35–60% for 2 s."
      {
        name: 'To the Skies!',
        cooldown: (rank) => rankValue(HQ_CD, rank),
        lockout: HQ_LEAP,
        cast(sim, rank) {
          sim.dash();
          sim.schedule(HQ_LEAP, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'Q', 'Q · To the Skies!', 'physical', hqDamage(rank, sim.sheet), ['ability', 'aoe']));
            sim.applyCC('slow', 2);
          });
        },
        describe: (rank, sheet) => `To the Skies!: ${fmt(hqDamage(rank, sheet))} physical`,
      },
      // Shock Blast: "fires an orb dealing 80–285 (+130% bonus AD) physical damage. Passing
      // through Acceleration Gate increases its damage by 40%."
      {
        name: 'Shock Blast',
        cooldown: () => CQ_CD,
        lockout: CQ_CAST,
        cast(sim, rank, st) {
          const gated = st.gateUntil >= sim.t && sim.opt<boolean>(ID, 'gateQ');
          sim.schedule(CQ_CAST, () => {
            if (!sim.target.targetable) return;
            const raw = cqDamage(rank, sim.sheet) * (gated ? CQ_GATE_MULT : 1);
            sim.deal(hit(ID, 'Q', gated ? 'Q · Shock Blast (gate)' : 'Q · Shock Blast', 'physical', raw, ['ability', 'aoe']));
          });
        },
        describe: (rank, sheet) =>
          `Shock Blast: ${fmt(cqDamage(rank, sheet))} physical, ${fmt(cqDamage(rank, sheet) * CQ_GATE_MULT)} through the gate`,
      },
    ),
    W: formAbility(
      'W',
      false,
      // Lightning Field: "deals 35–110 (+25% AP) magic damage every second for 4 s to nearby
      // enemies (140–440 (+100% AP) total)."
      {
        name: 'Lightning Field',
        cooldown: () => HW_CD,
        lockout: 0,
        cast(sim, rank) {
          if (!sim.target.targetable) return;
          const perTick = hwDamage(rank, sim.sheet) / HW_TICKS;
          dot(sim, { source: 'W · Lightning Field', effectId: ID, type: 'magic', raw: perTick, slot: 'W', tags: ['ability', 'aoe', 'dot'] }, HW_TICKS, 1);
        },
        describe: (rank, sheet) => `Lightning Field: ${fmt(hwDamage(rank, sheet))} magic over 4 s`,
      },
      // Hyper Charge: "next 3 basic attacks within 4 s deal 70–110% AD physical damage and gain
      // 360% bonus attack speed. Resets the attack timer." Cooldown starts after the effect.
      {
        name: 'Hyper Charge',
        cooldown: (rank) => rankValue(CW_CD, rank),
        lockout: 0,
        cast(sim, rank, st) {
          st.hyperLeft = CW_ATTACKS;
          st.hyperRank = rank;
          const id = ++st.hyperId;
          sim.setBuff(HYPER, [{ stat: 'attackSpeed', op: 'add', value: CW_AS, kind: 'buff', source: 'Hyper Charge' }], CW_DURATION);
          sim.resetAttack();
          sim.setCooldownRemaining('W', Infinity); // starts when the attacks are used up
          // 'dot' so a pending expiry doesn't extend a combo's duration.
          sim.schedule(CW_DURATION, () => {
            if (st.hyperId === id && st.hyperLeft > 0) endHyper(sim, st);
          }, 'dot');
        },
        describe: (rank, sheet) =>
          `Hyper Charge: 3 attacks of ${fmt(rankValue(CW_PCT, rank) * 100)}% AD (${fmt(rankValue(CW_PCT, rank) * sheet.total.ad)}) with +${CW_AS}% attack speed`,
      },
    ),
    E: formAbility(
      'E',
      false,
      // Thundering Blow: "after 0.25 s, deals 8–22% of the target's max health (+100% bonus AD)
      // magic damage and knocks them back."
      {
        name: 'Thundering Blow',
        cooldown: (rank) => rankValue(HE_CD, rank),
        lockout: HE_CAST,
        cast(sim, rank) {
          sim.schedule(HE_CAST, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'E', 'E · Thundering Blow', 'magic', heDamage(rank, sim.sheet, sim.target.maxHp)));
            sim.applyCC('knockup', 0.35);
          });
        },
        describe: (rank, sheet, target) =>
          `Thundering Blow: ${fmt(rankValue(HE_PCT, rank) * 100, 1)}% max HP + ${fmt(bonusAd(sheet))} = ${fmt(heDamage(rank, sheet, target.maxHealth))} magic`,
      },
      // Acceleration Gate: "deploys a gate for 4 s; Shock Blast fired through it deals 40% more
      // damage." Only cast when Shock Blast is ready to go through it.
      {
        name: 'Acceleration Gate',
        cooldown: () => CE_CD,
        lockout: 0,
        canCast: (sim) => sim.cooldownRemaining('Q') <= 0,
        cast(sim, _rank, st) {
          st.gateUntil = sim.t + GATE_DURATION;
        },
        describe: () => 'Acceleration Gate: Shock Blast through it deals +40%',
      },
    ),
    // Transform: "switches form. Hammer: +5–26 (+7.5% bonus AD) armor and MR, next attack deals
    // 25–130 (+30% bonus AD) bonus magic damage. Cannon: next attack reduces armor and MR by
    // 20–35% for 5 s." Values by level (1/6/11/16).
    R: {
      slot: 'R',
      name: 'Transform: Mercury Cannon / Mercury Hammer',
      icon: kitIcon('Jayce', 'R'),
      forms: [
        { name: 'Transform: Mercury Cannon', icon: formIcon('Jayce', 'JayceR_Ranged') },
        { name: 'Transform: Mercury Hammer', icon: formIcon('Jayce', 'JayceR_Melee') },
      ],
      maxRank: 1,
      targetsEnemy: false,
      isCast: false, // transforms don't count as casting an ability (no Spellblade)
      cooldown: () => R_CD,
      lockout: () => 0,
      // Don't throw away Hyper Charge attacks (the rotation would otherwise switch right after W).
      canCast: (sim) => sim.state(jayceState).hyperLeft === 0,
      cast(sim) {
        const st = sim.state(jayceState);
        if (st.hyperLeft > 0) endHyper(sim, st);
        const from = st.form;
        const to: Form = from === 'hammer' ? 'cannon' : 'hammer';
        for (const s of BASICS) {
          st.readyAt[from][s] = sim.t + sim.cooldownRemaining(s);
          sim.setCooldownRemaining(s, st.readyAt[to][s] - sim.t);
        }
        st.form = to;
        st.empower = to;
        sim.setMelee(to === 'hammer');
      },
      describe(_rank, sheet) {
        const t = tier(sheet.level);
        return [
          `To Hammer: +${fmt(hammerResists(sheet), 1)} armor/MR, next attack +${fmt(hammerAttackBonus(sheet))} magic`,
          `To Cannon: next attack shreds ${fmt(R_CANNON_SHRED[t] * 100)}% armor and MR for ${R_SHRED_DURATION} s`,
          'Swaps Q/W/E; each form keeps its own cooldowns.',
        ];
      },
    },
  },
};

// Closed forms (Analytical): switching forms (R in use), each use of Q/W/E is one cast per form,
// each at its own cooldown; a combo presses them once per form.
const switching = (_ctx: AnalyticContext, w: AnalyticWindow) => w.used.has('R');
const inForm = (ctx: AnalyticContext, w: AnalyticWindow, form: Form) =>
  switching(ctx, w) ? 1 : (ctx.opt<string>('startForm') === 'hammer' ? 'hammer' : 'cannon') === form ? 1 : 0;
/** Each form's spells come once per stay in it: a cycle of two transforms at the least. */
const formCycle = (ctx: AnalyticContext, cd: number) =>
  Math.max(cd, (2 * R_CD * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.ultimateHaste));
const gated = (ctx: AnalyticContext, w: AnalyticWindow) => (ctx.opt<boolean>('gateQ') && inForm(ctx, w, 'cannon') && ctx.rank('E') > 0 ? CQ_GATE_MULT : 1);
jayce.effect.analytic = {
  // Hammer stance is melee.
  meleeShare: (ctx, w) => formShare(w, ctx.opt<string>('startForm') === 'hammer', w.castTimes?.R) ?? (switching(ctx, w) ? 0.5 : ctx.opt<string>('startForm') === 'hammer' ? 1 : 0),
  // Each transform empowers the next attack: into the hammer, bonus magic damage; into the cannon, armor shred for 5 s.
  damage: (ctx, w) => {
    const r = w.castsBySlot.R ?? 0;
    return [{ source: 'R · Mercury Hammer empowered attack', magic: Math.min(w.autos, r / 2) * hammerAttackBonus(ctx.sheet), onHit: true }];
  },
  shred: (ctx, type, w) =>
    type === 'physical' && switching(ctx, w) ? { pct: R_CANNON_SHRED[tier(ctx.level)] * uptime((w.castsBySlot.R ?? 0) / 2, w, R_SHRED_DURATION) } : undefined,
  // Hyper Charge's three attacks are a combo's next three; in a rotation, at +360% attack speed, they take about one attack's time.
  adjust: (ctx, w) => {
    const n = (w.castsBySlot.W ?? 0) * inForm(ctx, w, 'cannon') * (w.fresh ? CW_ATTACKS : 1);
    w.autos = Math.max(0, w.autos - n);
  },
};
jayce.abilities.Q.analytic = {
  damage: (rank, ctx, w) => [
    { source: 'Q · To the Skies!', physical: inForm(ctx, w, 'hammer') * hqDamage(rank, ctx.sheet), aoe: true },
    { source: 'Q · Shock Blast', physical: inForm(ctx, w, 'cannon') * cqDamage(rank, ctx.sheet) * gated(ctx, w), aoe: true },
  ],
  hits: 2,
  presses: 2,
  charges: 2,
  period: (_rank, ctx, cd) => formCycle(ctx, cd),
  cc: 1,
  dash: 1,
};
jayce.abilities.W.analytic = {
  damage: (rank, ctx, w) => [
    { source: 'W · Lightning Field', magic: inForm(ctx, w, 'hammer') * hwDamage(rank, ctx.sheet), aoe: true },
    // Three fast attacks at 70–110% damage.
    { source: 'W · Hyper Charge attack', physical: inForm(ctx, w, 'cannon') * CW_ATTACKS * rankValue(CW_PCT, rank) * ctx.sheet.total.ad * critFactor(ctx.sheet), basic: true, onHit: true },
  ],
  hits: HW_TICKS,
  attacks: CW_ATTACKS,
  presses: 2,
  charges: 2,
  period: (_rank, ctx, cd) => formCycle(ctx, cd),
};
jayce.abilities.E.analytic = {
  damage: (rank, ctx, w) => [{ source: 'E · Thundering Blow', magic: inForm(ctx, w, 'hammer') * heDamage(rank, ctx.sheet, ctx.target.maxHealth) }],
  presses: 2,
  charges: 2,
  period: (_rank, ctx, cd) => formCycle(ctx, cd),
  cc: 1,
  immobilize: 1,
};
jayce.abilities.R.analytic = { damage: () => ({}), hits: 0 };
