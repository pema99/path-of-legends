/**
 * Kled — values from CommunityDragon kled.bin.json (reference/kits/Kled.json, 16.24), mechanics
 * from the League Wiki (Template:Data_Kled/*).
 *
 * Two states: mounted on Skaarl (Bear Trap on a Rope, Jousting, Chaaaaaaaarge!!!; Skaarl's
 * health is an extra pool in eHP) and dismounted (Pocket Pistol replaces Q, Jousting and the
 * ultimate are unusable, attacks deal 85–100% to champions). The fight starts in the chosen
 * state; dismounted Kled earns Courage from attacks and pistol pellets and remounts at 100.
 * Dismounting mid-fight (Skaarl's health running out) isn't simulated.
 */
import { critFactor } from '../../engine/analytic';
import { champions } from '../../data';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevelGrowth, fmt, rankValue } from '../util';
import { formIcon, hit, kitIcon, shield } from './shared';

const ID = 'kit:Kled';

// Passive
const SKAARL_HP: [number, number] = [400, 1400]; // on the stat growth curve
const COURAGE_PER_ATTACK = 15; // CourageVsChamps
const COURAGE_PER_PELLET = 5;
const DISMOUNTED_ATTACK = [0.85, 0.9, 0.95, 1]; // vs champions, levels 1/6/11/16
// Q: Bear Trap on a Rope
const Q_BASE = [30, 55, 80, 105, 130];
const Q_BONUS_AD = 0.6;
const Q_CD = [11, 10, 9, 8, 7];
const Q_CAST = 0.25;
const Q_TRAVEL = 0.25;
const Q_TETHER = 1.75;
const Q_YANK_MULT = 2;
// Q: Pocket Pistol
const PISTOL_BASE = [35, 50, 65, 80, 95];
const PISTOL_BONUS_AD = 0.65;
const PISTOL_EXTRA_PELLET = 0.2;
const PISTOL_CD = 3;
const PISTOL_AMMO = 2;
const PISTOL_RECHARGE = [18, 16, 14, 12, 10];
// W: Violent Tendencies
const W_CD = [13, 12, 11, 10, 9];
const W_AS = 150;
const W_ATTACKS = 4;
const W_DURATION = 4;
const W_FLAT = [20, 30, 40, 50, 60];
const W_PCT = [0.045, 0.05, 0.055, 0.06, 0.065];
const W_REFUND = 1.5; // per attack on a champion while on cooldown
const W_BUFF = 'kled.w';
// E: Jousting
const E_BASE = [35, 60, 85, 110, 135];
const E_BONUS_AD = 0.55;
const E_CD = [13, 12, 11, 10, 9];
const E_WINDOW = 3;
const E_DASH = 0.5; // 550 units at 600 + move speed, through the target
const E_HIT = 0.3;
const E2_DASH = 0.4;
const E2_HIT = 0.25;
// R: Chaaaaaaaarge!!!
const R_PCT = [0.04, 0.06, 0.08];
const R_PCT_PER_BONUS_AD = 0.0003; // +3% per 100 bonus AD
const R_RAMP_STEP = 0.16; // +8% damage per 0.16 s of charge, up to 4 s (+200%)
const R_RAMP_PER_STEP = 0.08;
const R_RAMP_MAX = 4;
const R_CD = [140, 125, 110];
const R_DASH = 0.3; // Skaarl's final dash into the target
const R_SHIELD_INIT = [40, 60, 80];
const R_SHIELD_STEP = [20, 30, 40]; // per 0.25 s of charge, up to 2 s
const R_SHIELD_STEPS = 8;

const bonusAd = (s: StatSheet) => bonus(s, 'ad');
/** Fraction of the attack cycle before the hit lands (as the simulator computes it). */
const windup = () => {
  const { attackCastTime, attackTotalTime } = champions.Kled.stats;
  return attackCastTime && attackTotalTime ? attackCastTime / attackTotalTime : 0.25;
};
export const skaarlHealth = (level: number) => byLevelGrowth(SKAARL_HP[0], SKAARL_HP[1], level);
const dismountedMult = (level: number) => DISMOUNTED_ATTACK[[6, 11, 16].filter((l) => level >= l).length];

const bearTrap = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_BONUS_AD * bonusAd(s);
const pistol = (rank: number, s: StatSheet, pellets: number) =>
  (rankValue(PISTOL_BASE, rank) + PISTOL_BONUS_AD * bonusAd(s)) * (1 + PISTOL_EXTRA_PELLET * (pellets - 1));
const wPct = (rank: number, s: StatSheet) =>
  rankValue(W_PCT, rank) + 0.0002 * bonusAd(s) + 0.00004 * bonus(s, 'health');
const wDamage = (rank: number, s: StatSheet, maxHp: number) => rankValue(W_FLAT, rank) + wPct(rank, s) * maxHp;
const joust = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_BONUS_AD * bonusAd(s);
const rRamp = (charge: number) =>
  1 + R_RAMP_PER_STEP * Math.floor(Math.min(R_RAMP_MAX, Math.max(0, charge)) / R_RAMP_STEP + 1e-9);
/** Chaaaaaaaarge!!! damage as a fraction of the target's max health. */
export const rPct = (rank: number, s: StatSheet, charge: number) =>
  (rankValue(R_PCT, rank) + R_PCT_PER_BONUS_AD * bonusAd(s)) * rRamp(charge);
export const rShield = (rank: number, s: StatSheet, charge: number) => {
  const steps = Math.min(R_SHIELD_STEPS, Math.floor(Math.max(0, charge) / 0.25 + 1e-9));
  return rankValue(R_SHIELD_INIT, rank) + 0.6 * bonusAd(s) + steps * (rankValue(R_SHIELD_STEP, rank) + 0.3 * bonusAd(s));
};

const kledState = simState((sim) => ({
  mounted: sim.opt<string>(ID, 'startForm') !== 'dismounted',
  courage: 0,
  /** Bear Trap's ready time while dismounted (restored on remount). */
  bearTrapReadyAt: 0,
  charges: PISTOL_AMMO,
  /** When the next pistol charge comes back (Infinity when full). */
  rechargeAt: Infinity,
  wLeft: 0,
  wId: 0,
}));
type KledState = ReturnType<typeof kledState.init>;

const basicHaste = (s: StatSheet) => 100 / (100 + s.total.abilityHaste + s.total.basicAbilityHaste);

function refreshAmmo(sim: SimApi, st: KledState) {
  while (st.charges < PISTOL_AMMO && sim.t + 1e-9 >= st.rechargeAt) {
    st.charges++;
    st.rechargeAt = st.charges < PISTOL_AMMO ? st.rechargeAt + rankValue(PISTOL_RECHARGE, sim.rank('Q')) * basicHaste(sim.sheet) : Infinity;
  }
}

function gainCourage(sim: SimApi, st: KledState, n: number) {
  if (st.mounted) return;
  st.courage = Math.min(100, st.courage + n);
  if (st.courage < 100) return;
  // Remount: Q is Bear Trap again, with its own cooldown.
  st.mounted = true;
  st.courage = 0;
  sim.setCooldownRemaining('Q', st.bearTrapReadyAt - sim.t);
}

/** Violent Tendencies ends (4 attacks or 4 s): its cooldown starts now. */
function endW(sim: SimApi, st: KledState) {
  st.wLeft = 0;
  sim.clearBuff(W_BUFF);
  sim.setCooldown('W', rankValue(W_CD, sim.rank('W')));
}

const mounted = (ctx: AnalyticContext) => ctx.opt<string>('startForm') !== 'dismounted';
const pelletsOf = (ctx: AnalyticContext) => Math.min(5, Math.max(1, Math.round(ctx.opt<number>('pellets'))));
/**
 * Violent Tendencies: off cooldown, an attack starts 4 fast attacks (+150%), the 4th dealing bonus
 * damage; its cooldown drops 1.5 s per attack meanwhile.
 */
function violent(ctx: AnalyticContext, w: AnalyticWindow) {
  const r = ctx.rank('W');
  if (r <= 0 || !(w.autos > 0)) return { procs: 0, fast: 0 };
  const aps = w.autos / w.duration;
  const cd = (rankValue(W_CD, r) * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);
  const burst = (W_ATTACKS - 1) / (aps * (1 + W_AS / 100));
  const cycle = cd / (1 + W_REFUND * aps) + burst;
  const n = w.fresh ? Math.floor(Math.max(0, w.autos) / W_ATTACKS) : w.duration / cycle;
  return { procs: Math.min(n, w.autos / W_ATTACKS), fast: w.fresh ? 1 : Math.min(1, burst / cycle) };
}

const effect: Effect = {
  id: ID,
  name: 'Kled',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'W · Violent Tendencies', physical: violent(ctx, w).procs * wDamage(Math.max(1, ctx.rank('W')), ctx.sheet, ctx.target.maxHealth) }],
    autoAttack: (ctx) => ctx.sheet.total.ad * critFactor(ctx.sheet) * (mounted(ctx) ? 1 : dismountedMult(ctx.level)),
    stats: (ctx, w) => {
      const k = violent(ctx, w).fast;
      return k > 0 ? [{ stat: 'attackSpeed', op: 'add', value: W_AS * k, kind: 'buff', source: 'Violent Tendencies' }] : [];
    },
  },
  options: [
    {
      id: 'startForm',
      label: 'Starting state',
      type: 'select',
      default: 'mounted',
      choices: [
        { value: 'mounted', label: 'Mounted on Skaarl' },
        { value: 'dismounted', label: 'Dismounted (no Courage)' },
      ],
      affects: ['damage', 'ehp'],
      help: 'Dismounted: Pocket Pistol replaces Q, no Jousting or ultimate, weaker attacks; remounts at 100 Courage.',
    },
    {
      id: 'qYank',
      label: 'Bear Trap tether holds (yank for double damage)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
    {
      id: 'rCharge',
      label: 'Chaaaaaaaarge!!! charge time before hitting (s)',
      type: 'number',
      default: 2,
      min: 0,
      max: R_RAMP_MAX,
      step: 0.5,
      affects: ['damage', 'ehp'],
      help: 'Damage rises 8% per 0.16 s (up to 3× at 4 s); the shield grows for 2 s.',
    },
    {
      id: 'pellets',
      label: 'Pocket Pistol pellets that hit',
      type: 'number',
      default: 3,
      min: 1,
      max: 5,
      step: 1,
      affects: ['damage'],
      help: 'The first pellet deals full damage, each other one 20%.',
    },
    {
      id: 'skaarlEhp',
      label: "Skaarl's health in eHP (mounted)",
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
    {
      id: 'rShieldEhp',
      label: 'Chaaaaaaaarge!!! shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'The ultimate\'s charge happens before the fight; only the final dash takes time.',
    'Courage: +15 per attack and +5 per pistol pellet on the champion.',
    'Jousting can be recast right after the first dash (in game, 0.5 s after it ends).',
  ],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return;
      const st = sim.state(kledState);
      if (!st.mounted) h.basic.multiplier *= dismountedMult(sim.level);
      // Violent Tendencies: off cooldown, the next attack starts 4 fast attacks; the 4th hits harder.
      const wRank = sim.rank('W');
      if (st.wLeft > 0) {
        if (--st.wLeft === 0) {
          h.addOnHit(hit(ID, 'W', 'W · Violent Tendencies', 'physical', wDamage(wRank, sim.sheet, sim.target.maxHp), ['proc']));
          endW(sim, st);
        }
      } else if (wRank > 0 && sim.cooldownRemaining('W') <= 0) {
        st.wLeft = W_ATTACKS - 1; // this attack is the first of the four
        const before = attacksPerSecond(sim.sheet);
        sim.setBuff(W_BUFF, [{ stat: 'attackSpeed', op: 'add', value: W_AS, kind: 'buff', source: 'Violent Tendencies' }], W_DURATION);
        // The attack timer was set when this attack started, at the old speed: rescale it.
        sim.resetAttack();
        sim.blockAttacks(Math.max(0, 1 / attacksPerSecond(sim.sheet) - windup() / before));
        sim.setCooldownRemaining('W', Infinity);
        const id = ++st.wId;
        sim.schedule(W_DURATION, () => {
          if (st.wId === id && st.wLeft > 0) endW(sim, st);
        }, 'dot');
      } else if (wRank > 0) {
        sim.setCooldownRemaining('W', sim.cooldownRemaining('W') - W_REFUND);
      }
      gainCourage(sim, st, COURAGE_PER_ATTACK);
    },
  },
  defense(ctx) {
    const mounted = ctx.opt<string>('startForm') !== 'dismounted';
    const skaarl = mounted && ctx.opt<boolean>('skaarlEhp') ? skaarlHealth(ctx.sheet.level) : 0;
    const rRank = ctx.rank('R');
    const shield = mounted && rRank > 0 && ctx.opt<boolean>('rShieldEhp') ? rShield(rRank, ctx.sheet, ctx.opt<number>('rCharge')) : 0;
    if (!skaarl && !shield) return undefined;
    return {
      shield: skaarl + shield,
      describe: () => [
        ...(skaarl ? [`Skaarl: ${fmt(skaarl)} health (plus all bonus health)`] : []),
        ...(shield ? [`Chaaaaaaaarge!!! shield: ${fmt(shield)}`] : []),
      ],
    };
  },
};

const mountedOnly = (sim: SimApi) => sim.state(kledState).mounted;
const icon = (slot: 'Q' | 'W' | 'E' | 'R') => kitIcon('Kled', slot);

export const kled: ChampionKit = {
  key: 'Kled',
  effect,
  passive: {
    name: 'Skaarl, the Cowardly Lizard',
    icon: kitIcon('Kled', 'P'),
    describe(_sheet, level) {
      return [
        `Skaarl takes damage first: ${fmt(skaarlHealth(level))} health plus all bonus health.`,
        `Dismounted: attacks deal ${fmt(dismountedMult(level) * 100)}% to champions; remounts at 100 Courage.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  // Charge in, joust, Violent Tendencies attacks, Bear Trap (yank), joust back.
  defaultCombo: ['R', 'E', 'AA', 'AA', 'Q', 'AA', 'AA', 'E', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'AA'],
  abilities: {
    // Bear Trap on a Rope: "deals 30–130 (+60% bonus AD) physical damage and tethers the first
    // champion hit. If the tether holds for 1.75 s, yanks them for 60–260 (+120% bonus AD)."
    // Pocket Pistol (dismounted): "fires 5 pellets: 35–95 (+65% bonus AD) physical damage, each
    // further pellet on the same target 20%. 2 charges (18–10 s), 3 s between shots."
    Q: {
      slot: 'Q',
      name: 'Bear Trap on a Rope / Pocket Pistol',
      icon: icon('Q'),
      forms: [
        { name: 'Bear Trap on a Rope', icon: icon('Q') },
        { name: 'Pocket Pistol', icon: formIcon('Kled', 'Kled_Q2') },
      ],
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank, _s, sim) => (sim && !mountedOnly(sim) ? PISTOL_CD : rankValue(Q_CD, rank)),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) =>
          mounted(ctx)
            ? [
                { source: 'Q · Bear Trap on a Rope', physical: bearTrap(rank, ctx.sheet) },
                { source: 'Q · Bear Trap yank', physical: ctx.opt<boolean>('qYank') ? Q_YANK_MULT * bearTrap(rank, ctx.sheet) : 0 },
              ]
            : [{ source: 'Q · Pocket Pistol', physical: pistol(rank, ctx.sheet, pelletsOf(ctx)), aoe: true }],
        hits: 2,
        cc: 1,
      },
      cast(sim, rank) {
        const st = sim.state(kledState);
        if (st.mounted) {
          sim.schedule(Q_CAST + Q_TRAVEL, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'Q', 'Q · Bear Trap on a Rope', 'physical', bearTrap(rank, sim.sheet)));
            if (!sim.opt<boolean>(ID, 'qYank')) return;
            sim.schedule(Q_TETHER, () => {
              if (!sim.target.targetable) return;
              // The yank uses Kled's current AD.
              sim.deal(hit(ID, 'Q', 'Q · Bear Trap yank', 'physical', Q_YANK_MULT * bearTrap(rank, sim.sheet)));
              sim.applyCC('slow', 2.5);
            });
          });
          return;
        }
        // ENGINE-GAP: no ammo system; charges are tracked here and the slot's cooldown set to
        // the wait until the next shot.
        refreshAmmo(sim, st);
        if (st.charges === PISTOL_AMMO) st.rechargeAt = sim.t + rankValue(PISTOL_RECHARGE, rank) * basicHaste(sim.sheet);
        st.charges = Math.max(0, st.charges - 1);
        if (st.charges === 0) sim.setCooldownRemaining('Q', Math.max(st.rechargeAt - sim.t, (PISTOL_CD * basicHaste(sim.sheet))));
        const pellets = Math.min(5, Math.max(1, Math.round(sim.opt<number>(ID, 'pellets'))));
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Pocket Pistol', 'physical', pistol(rank, sim.sheet, pellets), ['ability', 'aoe']));
          gainCourage(sim, st, COURAGE_PER_PELLET * pellets);
        });
      },
      describe(rank, sheet) {
        return [
          `Bear Trap: ${fmt(bearTrap(rank, sheet))} physical + yank ${fmt(Q_YANK_MULT * bearTrap(rank, sheet))}`,
          `Pocket Pistol: ${fmt(pistol(rank, sheet, 1))} physical (${fmt(pistol(rank, sheet, 5))} if all 5 pellets hit)`,
        ];
      },
    },
    // Violent Tendencies (innate): "periodically, Kled's next attack grants 150% bonus attack
    // speed for 4 attacks or 4 s. The 4th attack deals 20–60 (+4.5–6.5% (+2% per 100 bonus AD)
    // (+0.4% per 100 bonus health) of the target's max health) bonus physical damage." Cooldown
    // starts when it ends; attacks on champions reduce it by 1.5 s.
    W: {
      slot: 'W',
      name: 'Violent Tendencies',
      icon: icon('W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0, period: () => Infinity },
      canCast: () => false, // triggered by basic attacks (see onAttack)
      cast() {},
      describe(rank, sheet, target) {
        return [
          `+${W_AS}% attack speed for ${W_ATTACKS} attacks; the 4th deals ${fmt(rankValue(W_FLAT, rank))} + ${fmt(wPct(rank, sheet) * 100, 2)}% max HP = ${fmt(wDamage(rank, sheet, target.maxHealth))} physical`,
        ];
      },
    },
    // Jousting: "dashes, dealing 35–135 (+55% bonus AD) physical damage. Recast within 3 s to
    // dash back through the target, dealing the same damage." Mounted only.
    E: {
      slot: 'E',
      name: 'Jousting',
      icon: icon('E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_DASH,
      analytic: {
        damage: (rank, ctx) => ({ physical: mounted(ctx) ? 2 * joust(rank, ctx.sheet) : 0 }),
        hits: 2,
        dash: 2,
        lockout: () => E_DASH + E2_DASH,
      },
      canCast: mountedOnly,
      cast(sim, rank) {
        sim.dash();
        sim.schedule(E_HIT, () => {
          if (sim.target.targetable) sim.deal(hit(ID, 'E', 'E · Jousting', 'physical', joust(rank, sim.sheet)));
        });
      },
      recast: {
        window: E_WINDOW,
        lockout: () => E2_DASH,
        canRecast: mountedOnly,
        cast(sim, rank) {
          sim.dash();
          sim.schedule(E2_HIT, () => {
            if (sim.target.targetable) sim.deal(hit(ID, 'E', 'E · Jousting (recast)', 'physical', joust(rank, sim.sheet)));
          });
        },
      },
      describe(rank, sheet) {
        return [`${fmt(joust(rank, sheet))} physical per dash (two dashes)`];
      },
    },
    // Chaaaaaaaarge!!!: "Kled charges; Skaarl rams the first enemy champion for 4–8% (+3% per 100
    // bonus AD) of its max health magic damage, increased by up to 200% with charge time (4 s).
    // Shield up to 200–400 (+300% bonus AD)." Mounted only.
    R: {
      slot: 'R',
      name: 'Chaaaaaaaarge!!!',
      icon: icon('R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_DASH,
      analytic: {
        damage: (rank, ctx) => ({ magic: mounted(ctx) ? rPct(rank, ctx.sheet, ctx.opt<number>('rCharge')) * ctx.target.maxHealth : 0 }),
        cc: 1,
        dash: 1,
        restore: (rank, ctx) =>
          mounted(ctx) ? [{ type: 'shield', amount: rShield(rank, ctx.sheet, ctx.opt<number>('rCharge')), inEhp: ctx.opt<boolean>('rShieldEhp') }] : [],
      },
      canCast: mountedOnly,
      cast(sim, rank) {
        sim.dash();
        const charge = sim.opt<number>(ID, 'rCharge');
        shield(sim, 'Kled', 'R', 'R · Chaaaaaaaarge!!!', rShield(rank, sim.sheet, charge), { inEhp: sim.opt<boolean>(ID, 'rShieldEhp') });
        sim.schedule(R_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Chaaaaaaaarge!!!', 'magic', rPct(rank, sim.sheet, charge) * sim.target.maxHp));
          sim.applyCC('knockup', 0.25); // short knockback
        });
      },
      describe(rank, sheet, target) {
        const lo = rPct(rank, sheet, 0);
        const hi = rPct(rank, sheet, R_RAMP_MAX);
        return [
          `${fmt(lo * 100, 1)}–${fmt(hi * 100, 1)}% max HP (${fmt(lo * target.maxHealth)}–${fmt(hi * target.maxHealth)}) magic by charge time`,
          `Shield up to ${fmt(rShield(rank, sheet, 2))}`,
        ];
      },
    },
  },
};
