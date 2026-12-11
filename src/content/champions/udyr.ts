/**
 * Udyr — numbers from CommunityDragon game data (reference/kits/Udyr.json, 16.24), mechanics
 * from the League Wiki (Template:Data_Udyr/*).
 *
 * Udyr has no ultimate: Q/W/E/R are four basic abilities with 6 ranks, rankable from level 1
 * (rank n at level 2n − 1, so `ranks.ultLevels` = 1/3/5/7/9/11). Each cast enters a Stance that
 * empowers his attacks; switching Stances drops the previous Stance's empowered attacks. Casting
 * a Stance again (the recast) Awakens it, on a cooldown shared by all four (Awakened Spirit:
 * 50/40/30/20 s at levels 1/6/11/16, unaffected by ability haste, reduced by ultimate haste).
 *
 * R levels like a basic ability (RankRules.ultIsBasic): any order, basic-ability haste.
 * ENGINE-GAP: Analytical mode ignores recast conditions, so every Q/R use there counts as
 * Awakened (the shared Awakened Spirit cooldown is only respected in the simulation).
 */
import { bonus, simState, type AbilityDef, type AbilitySlot, type ChampionKit, type Effect, type SimApi, type StatSheet } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { heal, hit, kitIcon, shield } from './shared';

const ID = 'kit:Udyr';
const SLOTS: AbilitySlot[] = ['Q', 'W', 'E', 'R'];
const CD = 6; // every ability: 6 s, on-cast; Awakening refreshes it
const STANCE_ATTACKS = 2;

// Passive: Bridge Between
const GCD = 1.5; // global cooldown after a Stance cast (affected by ability haste)
const GCD_AWAKEN = 0.5; // game data GlobalCDEmpowered
const AWAKEN_DELAY = 0.25; // the Awaken can be cast 0.25 s after entering the Stance
const AWAKEN_WINDOW = 5;
const AWAKEN_CD = [50, 40, 30, 20]; // levels 1/6/11/16
const MONK_AS = 30;
const MONK_DURATION = 4;
const MONK_REFUND = 0.05; // of Awakened Spirit's total cooldown, per empowered attack
const MONK_BUFF = 'udyr.monk';

// Q: Wilding Claw
const Q_AS = [20, 32, 44, 56, 68, 80];
const Q_DURATION = 4;
const Q_HP = [0.03, 0.04, 0.05, 0.06, 0.07, 0.08]; // of target max health, per empowered attack
const Q_HP_BONUS_AD = 0.00035; // 3.5% per 100 bonus AD
const Q2_HP_BONUS_AD = 0.0005; // awakened total: 5% per 100 bonus AD
const Q2_HP_BONUS_HP = 0.00001; // awakened: 0.1% per 100 bonus health
const Q_ONHIT = [6, 12, 18, 24, 30, 36];
const Q_ONHIT_BONUS_HP = [0.01, 0.012, 0.014, 0.016, 0.018, 0.02];
const Q_LIGHTNING_AP = 0.00006; // 0.6% per 100 AP, per strike
const Q_LIGHTNING_STRIKES = 6;
const Q_LIGHTNING_INTERVAL = 0.2;
const Q_BUFF = 'udyr.q';
const Q2_BUFF = 'udyr.q2';

// W: Iron Mantle
const W_SHIELD = [45, 65, 85, 105, 125, 145];
const W_SHIELD_HP = [0.02, 0.023, 0.026, 0.029, 0.032, 0.035];

// E: Blazing Stampede
const E_ICD = [6, 5.6, 5.2, 4.8, 4.4, 4];
const E_STUN = 0.75;
const E_ICD_DEBUFF = 'udyr.eStun';

// R: Wingborne Storm. Game data StormDamage 20–100 (+35% AP) is per second; ticks every 0.5 s.
const R_STORM = [20, 36, 52, 68, 84, 100];
const R_TICKS = 8;
const R_TICK = 0.5;
const R_CAST = 0.1;

const awakenCooldown = (level: number) => AWAKEN_CD[[6, 11, 16].filter((l) => level >= l).length];
const bonusAd = (s: StatSheet) => bonus(s, 'ad');

export const qStanceRatio = (rank: number, s: StatSheet, awakened: boolean) =>
  awakened
    ? rankValue(Q_HP, rank) + byLevel(0.02, 0.04, s.level) + Q2_HP_BONUS_AD * bonusAd(s) + Q2_HP_BONUS_HP * bonus(s, 'health')
    : rankValue(Q_HP, rank) + Q_HP_BONUS_AD * bonusAd(s);
const qOnHit = (rank: number, s: StatSheet) =>
  rankValue(Q_ONHIT, rank) + 0.2 * bonusAd(s) + rankValue(Q_ONHIT_BONUS_HP, rank) * bonus(s, 'health');
export const lightningRatio = (s: StatSheet) => byLevel(0.015, 0.03, s.level) + Q_LIGHTNING_AP * s.total.ap;

const wShield = (rank: number, s: StatSheet) =>
  rankValue(W_SHIELD, rank) + rankValue(W_SHIELD_HP, rank) * s.total.health + 0.4 * s.total.ap + 0.5 * bonusAd(s);
const wAwakenShield = (rank: number, s: StatSheet) =>
  byLevel(20, 150, s.level) + rankValue(W_SHIELD, rank) + 0.65 * s.total.ap + 0.08 * s.total.health + bonusAd(s);

const rTick = (rank: number, s: StatSheet) => (rankValue(R_STORM, rank) + 0.35 * s.total.ap) * R_TICK;
const rPulse = (s: StatSheet) => byLevel(10, 40, s.level) + 0.35 * s.total.ap;
/** Awakened storm: (8–14% + 3.5% per 100 AP) of max health over its 8 ticks. */
export const stormRatio = (s: StatSheet) => byLevel(0.08, 0.14, s.level) + 0.00035 * s.total.ap;

/** How long Mantle Stance's Awakened bonus lasts (the shield's duration). */
const W_DURATION_STANCE = 4;

const udyrState = simState(() => ({
  stance: null as AbilitySlot | null,
  stanceAt: -1,
  stanceAttacks: 0,
  /** Q Awakened at this time (its stance attacks gain extra damage for 4 s). */
  qAwakenAt: -Infinity,
  /** W Awakened at this time (its stance attacks heal and life steal double). */
  wAwakenAt: -Infinity,
  qOnHitUntil: -1,
  lightning: 0,
  lightningUntil: -1,
  awakenReadyAt: 0,
  awakenTotal: 0,
  stormId: 0,
  monk: 0,
}));
type UdyrState = ReturnType<typeof udyrState.init>;

/** Global cooldown: the other abilities can't be cast for a moment (ability haste applies). */
function globalCooldown(sim: SimApi, slot: AbilitySlot, base: number) {
  const gcd = (base * 100) / (100 + sim.sheet.total.abilityHaste);
  for (const s of SLOTS) if (s !== slot) sim.setCooldownRemaining(s, Math.max(sim.cooldownRemaining(s), gcd));
}

function enterStance(sim: SimApi, slot: AbilitySlot) {
  const st = sim.state(udyrState);
  st.stance = slot;
  st.stanceAt = sim.t;
  st.stanceAttacks = STANCE_ATTACKS;
  globalCooldown(sim, slot, GCD);
}

/** Awaken (recast): available while still in that Stance and Awakened Spirit is ready. */
function awaken(slot: AbilitySlot, apply: (sim: SimApi, rank: number, st: UdyrState) => void): AbilityDef['recast'] {
  return {
    window: AWAKEN_WINDOW,
    // The Awaken can't come before 0.25 s into the Stance: wait for it.
    lockout: (_rank, _sheet, sim) => (sim ? Math.max(0, sim.state(udyrState).stanceAt + AWAKEN_DELAY - sim.t) : 0),
    canRecast: (sim) => {
      const st = sim.state(udyrState);
      const which = sim.opt<string>(ID, 'awakenStance');
      return (which === 'any' || which === slot) && st.stance === slot && sim.t + 1e-9 >= st.awakenReadyAt;
    },
    cast(sim, rank) {
      const st = sim.state(udyrState);
      const total = (awakenCooldown(sim.level) * 100) / (100 + sim.sheet.total.ultimateHaste);
      st.awakenTotal = total;
      st.awakenReadyAt = sim.t + total;
      sim.setCooldown(slot, CD); // recasting refreshes the ability's cooldown
      globalCooldown(sim, slot, GCD_AWAKEN);
      sim.schedule(Math.max(0, st.stanceAt + AWAKEN_DELAY - sim.t), () => apply(sim, rank, st));
    },
  };
}

function startStorm(sim: SimApi, rank: number, awakened: boolean) {
  const st = sim.state(udyrState);
  const id = ++st.stormId; // a new storm ends the previous blizzard
  for (let i = 1; i <= R_TICKS; i++)
    sim.schedule(
      i * R_TICK,
      () => {
        if (st.stormId !== id || !sim.target.targetable) return;
        sim.deal(hit(ID, 'R', awakened ? 'R · Awakened storm' : 'R · Blizzard', 'magic', rTick(rank, sim.sheet), ['ability', 'aoe', 'dot']));
        if (awakened)
          sim.deal(hit(ID, 'R', 'R · Awakened storm (% health)', 'magic', (stormRatio(sim.sheet) / R_TICKS) * sim.target.maxHp, ['ability', 'aoe', 'dot']));
      },
      'dot',
    );
}

const effect: Effect = {
  id: ID,
  name: 'Udyr',
  kind: 'kit',
  options: [
    {
      id: 'awakenStance',
      label: 'Stance to Awaken',
      type: 'select',
      default: 'R',
      choices: [
        { value: 'R', label: 'Wingborne Storm (R)' },
        { value: 'Q', label: 'Wilding Claw (Q)' },
        { value: 'W', label: 'Iron Mantle (W)' },
        { value: 'E', label: 'Blazing Stampede (E)' },
        { value: 'any', label: 'Whichever is recast first' },
      ],
      affects: ['damage'],
      help: 'Awakened Spirit is shared by all four Stances; only this one is recast in combos and the rotation.',
    },
    {
      id: 'lightningStrikes',
      label: 'Awakened Wilding Claw lightning strikes on the target per attack',
      type: 'number',
      default: Q_LIGHTNING_STRIKES,
      min: 0,
      max: Q_LIGHTNING_STRIKES,
      step: 1,
      affects: ['damage'],
      help: 'Each empowered attack strikes 6 times; with other enemies nearby the strikes split between them.',
    },
    {
      id: 'wShield',
      label: 'Iron Mantle shield in eHP',
      type: 'select',
      default: 'stance',
      choices: [
        { value: 'off', label: 'Not counted' },
        { value: 'stance', label: 'Stance shield' },
        { value: 'awakened', label: 'Stance and Awakened shield' },
      ],
      affects: ['ehp'],
    },
  ],
  notes: [
    'Awakened Spirit starts each fight ready.',
    'Stance empowered attacks don’t expire while the Stance lasts.',
  ],
  hooks: {
    onCast(sim, slot) {
      // Monk Training: the next two attacks within 4 s gain 30% attack speed.
      if (!SLOTS.includes(slot as AbilitySlot)) return;
      const st = sim.state(udyrState);
      st.monk = 2;
      sim.setBuff(MONK_BUFF, [{ stat: 'attackSpeed', op: 'add', value: MONK_AS, kind: 'buff', source: 'Monk Training' }], MONK_DURATION);
    },
    onAttack(sim, h) {
      if (!h.basic) return;
      const st = sim.state(udyrState);
      const t = sim.t;
      const maxHp = sim.target.maxHp;
      // Wilding Claw: bonus physical damage on-hit for 4 s.
      if (t <= st.qOnHitUntil) h.addOnHit(hit(ID, 'Q', 'Q · Wilding Claw on-hit', 'physical', qOnHit(sim.rank('Q'), sim.sheet), ['onHit']));
      // Awakened Wilding Claw: the next two attacks (any Stance) call 6 lightning strikes over 1 s.
      if (st.lightning > 0 && t <= st.lightningUntil) {
        st.lightning--;
        const strikes = Math.round(Math.min(Q_LIGHTNING_STRIKES, Math.max(0, sim.opt<number>(ID, 'lightningStrikes'))));
        for (let i = 0; i < strikes; i++)
          sim.schedule(i * Q_LIGHTNING_INTERVAL, () => {
            if (sim.target.targetable)
              sim.deal(hit(ID, 'Q', 'Q · Lightning', 'magic', lightningRatio(sim.sheet) * sim.target.maxHp, ['ability']));
          });
      }
      if (st.stance === 'Q' && st.stanceAttacks > 0) {
        st.stanceAttacks--;
        const awakened = t <= st.qAwakenAt + Q_DURATION;
        h.addOnHit(hit(ID, 'Q', 'Q · Claw attack', 'physical', qStanceRatio(sim.rank('Q'), sim.sheet, awakened) * maxHp, ['onHit']));
      } else if (st.stance === 'W' && st.stanceAttacks > 0) {
        st.stanceAttacks--;
        const mult = t <= st.wAwakenAt + W_DURATION_STANCE ? 2 : 1;
        // Life steal on this attack only (it lands right after the on-attack hooks).
        const ls = [15, 16, 17, 18, 19, 20][Math.max(0, sim.rank('W') - 1)] * mult;
        sim.setBuff('udyr.mantleLifeSteal', [{ stat: 'lifeSteal', op: 'add', value: ls, kind: 'buff', source: 'Iron Mantle' }], 0.01);
        heal(sim, 'Udyr', 'W', 'W · Iron Mantle attack', mult * (0.012 * sim.sheet.total.health + 0.08 * sim.sheet.total.ap));
      } else if (st.stance === 'R' && st.stanceAttacks > 0) {
        st.stanceAttacks--;
        h.addOnHit(hit(ID, 'R', 'R · Storm attack', 'magic', rPulse(sim.sheet), ['ability', 'aoe']));
      } else if (st.stance === 'E' && !sim.target.hasDebuff(E_ICD_DEBUFF)) {
        // Stampede: the attack pounces on the target and stuns it (per-target cooldown).
        sim.dash();
        sim.applyCC('stun', E_STUN);
        sim.target.setDebuff(E_ICD_DEBUFF, rankValue(E_ICD, sim.rank('E')));
      }
      // Monk Training: each empowered attack refunds 5% of Awakened Spirit's total cooldown.
      if (st.monk > 0) {
        st.monk--;
        if (st.awakenReadyAt - t >= 1) st.awakenReadyAt -= MONK_REFUND * st.awakenTotal;
        if (st.monk === 0) sim.clearBuff(MONK_BUFF);
      }
    },
  },
  defense(ctx) {
    const mode = ctx.opt<string>('wShield');
    const rank = ctx.rank('W');
    if (mode === 'off' || rank <= 0) return undefined;
    const stance = wShield(rank, ctx.sheet);
    const awakened = mode === 'awakened' ? wAwakenShield(rank, ctx.sheet) : 0;
    return {
      shield: stance + awakened,
      describe: () => [`Iron Mantle shield: ${fmt(stance)}` + (awakened ? ` + Awakened ${fmt(awakened)}` : '')],
    };
  },
};

export const udyr: ChampionKit = {
  key: 'Udyr',
  ranks: { ultIsBasic: true },
  effect,
  passive: {
    name: 'Bridge Between',
    icon: kitIcon('Udyr', 'P'),
    describe(_sheet, level) {
      return [
        `Recast a Stance to Awaken it: ${awakenCooldown(level)} s shared cooldown (ultimate haste only)`,
        'After each cast, the next two attacks gain 30% attack speed and refund 5% of that cooldown',
      ];
    },
  },
  defaultMaxOrder: ['R', 'Q', 'E', 'W'],
  defaultCombo: ['E', 'AA', 'R', 'R', 'AA', 'AA', 'Q', 'AA', 'AA'],
  // Mantle Stance fills the gaps: its shield and healing, and the passive's attack speed after any Stance.
  defaultPriority: ['R', 'Q', 'E', 'AA', 'W'],
  abilities: {
    // "Next two attacks deal 3–8% (+3.5% per 100 bonus AD) of max health bonus physical; gain
    // 20–80% AS and 6–36 (+20% bonus AD) (+1–2% bonus health) physical on-hit for 4 s.
    // Awaken: +20–70% AS; the two attacks deal an extra 2–4% (+1.5% per 100 bonus AD) (+0.1% per
    // 100 bonus health) of max health; the next two attacks strike with lightning 6 times for
    // 1.5–3% (+0.6% per 100 AP) max health magic each."
    Q: {
      slot: 'Q',
      name: 'Wilding Claw',
      icon: kitIcon('Udyr', 'Q'),
      maxRank: 6,
      targetsEnemy: false, // its damage comes with the attacks
      cooldown: () => CD,
      lockout: () => 0,
      cast(sim, rank) {
        enterStance(sim, 'Q');
        sim.state(udyrState).qOnHitUntil = sim.t + Q_DURATION;
        sim.setBuff(Q_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(Q_AS, rank), kind: 'buff', source: 'Wilding Claw' }], Q_DURATION);
      },
      recast: awaken('Q', (sim, _rank, st) => {
        st.qAwakenAt = sim.t;
        st.lightning = 2;
        st.lightningUntil = sim.t + Q_DURATION;
        sim.setBuff(Q2_BUFF, [{ stat: 'attackSpeed', op: 'add', value: byLevel(20, 70, sim.level), kind: 'buff', source: 'Wilding Claw (Awakened)' }], Q_DURATION);
      }),
      describe(rank, sheet, target) {
        const r = qStanceRatio(rank, sheet, false);
        const r2 = qStanceRatio(rank, sheet, true);
        return [
          `2 attacks: +${fmt(r * 100, 1)}% max health physical (${fmt(r * target.maxHealth)}); ${fmt(rankValue(Q_AS, rank))}% AS and ${fmt(qOnHit(rank, sheet))} on-hit for 4 s`,
          `Awakened: ${fmt(r2 * 100, 1)}% per attack, +${fmt(byLevel(20, 70, sheet.level))}% AS; lightning 6 × ${fmt(lightningRatio(sheet) * 100, 2)}% max health magic on 2 attacks`,
        ];
      },
    },
    // "Shield 45–145 (+2–3.5% max health) (+40% AP) (+50% bonus AD) for 4 s; the next two attacks
    // heal. Awaken: +20–150 (+45–145) (+8% max health) (+65% AP) (+100% bonus AD) shield."
    W: {
      slot: 'W',
      name: 'Iron Mantle',
      icon: kitIcon('Udyr', 'W'),
      maxRank: 6,
      targetsEnemy: false,
      cooldown: () => CD,
      lockout: () => 0,
      cast: (sim, rank) => {
        enterStance(sim, 'W');
        shield(sim, 'Udyr', 'W', 'W · Iron Mantle', wShield(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'wShield') });
      },
      recast: awaken('W', (sim, rank, st) => {
        st.wAwakenAt = sim.t;
        const amount = wAwakenShield(rank, sim.sheet);
        shield(sim, 'Udyr', 'W', 'W · Iron Mantle (Awakened)', amount);
        heal(sim, 'Udyr', 'W', 'W · Iron Mantle (Awakened)', 0.5 * amount);
      }),
      describe(rank, sheet) {
        return [`Shield: ${fmt(wShield(rank, sheet))}; Awakened: +${fmt(wAwakenShield(rank, sheet))}`];
      },
    },
    // "Attacks pounce on the target and stun for 0.75 s (per target every 6–4 s); movement speed.
    // Awaken: crowd-control immunity."
    E: {
      slot: 'E',
      name: 'Blazing Stampede',
      icon: kitIcon('Udyr', 'E'),
      maxRank: 6,
      targetsEnemy: false, // the stun comes with the attack
      cooldown: () => CD,
      lockout: () => 0,
      cast: (sim) => enterStance(sim, 'E'),
      recast: awaken('E', () => {}),
      describe(rank) {
        return [`Next attack on each target stuns for 0.75 s (every ${fmt(rankValue(E_ICD, rank), 1)} s per target)`];
      },
    },
    // "Blizzard for 4 s: 10–50 (+17.5% AP) magic every 0.5 s; the next two attacks deal 10–40
    // (+35% AP) magic around the target. Awaken: ends the blizzard; a storm for 4 s deals the same
    // plus (8–14% + 3.5% per 100 AP) of max health over the duration."
    R: {
      slot: 'R',
      name: 'Wingborne Storm',
      icon: kitIcon('Udyr', 'R'),
      maxRank: 6,
      targetsEnemy: true,
      cooldown: () => CD,
      lockout: () => R_CAST,
      cast(sim, rank) {
        enterStance(sim, 'R');
        startStorm(sim, rank, false);
      },
      recast: awaken('R', (sim, rank) => startStorm(sim, rank, true)),
      describe(rank, sheet, target) {
        const tick = rTick(rank, sheet);
        const pct = stormRatio(sheet);
        return [
          `Blizzard: 8 × ${fmt(tick)} = ${fmt(8 * tick)} magic; 2 attacks +${fmt(rPulse(sheet))} magic`,
          `Awakened storm: + ${fmt(pct * 100, 1)}% max health (${fmt(pct * target.maxHealth)}) over 4 s`,
        ];
      },
    },
  },
};
