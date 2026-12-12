/**
 * Rengar — numbers from CommunityDragon game data (reference/kits/Rengar.json, 16.24), mechanics
 * from the League Wiki (Template:Data_Rengar/*).
 */
import { uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type AbilitySlot, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Rengar';
const FEROCITY_MAX = 4;
const BASICS: AbilitySlot[] = ['Q', 'W', 'E'];

// Savagery. Game data: the AD ratios are of total AD (the wiki says bonus AD for empowered Q).
const Q_BASE = [20, 55, 90, 125, 160];
const Q_AD = 0.05;
const Q_EMP_AD = 0.2;
const Q_CD = [6, 5.5, 5, 4.5, 4]; // ammo recharge (1 charge); Data Dragon lists the 0.25 s static cooldown
const Q_AS = 40; // next two attacks within 3 s
const Q_AS_ATTACKS = 2;
const Q_AS_DURATION = 3;
const Q_EMP_AS_DURATION = 5;
const Q_BUFF = 'rengar.qAS';
const Q_EMP_BUFF = 'rengar.qEmpAS';

// Battle Roar
const W_BASE = [50, 80, 110, 140, 170];
const W_AP = 0.8;
const W_CD = [16, 14.5, 13, 11.5, 10]; // ammo recharge

// Bola Strike
const E_BASE = [55, 100, 145, 190, 235];
const E_BONUS_AD = 0.8;
const E_CD = 10; // ammo recharge
const E_CAST = 0.25;
const E_CC = 1.75;

// Thrill of the Hunt
const R_CD = [100, 90, 80];
const R_DURATION = [12, 16, 20];
const R_SHRED = [15, 20, 25];
const R_SHRED_DURATION = 4;
const R_SHRED_DEBUFF = 'rengar.rShred';

/** Empowered Savagery bonus: 35 at level 1, +15 per level to 140 at 8, 150 at 9, +10 per level to 240. */
export const empQBase = (level: number) => (level <= 8 ? 20 + 15 * level : 150 + 10 * (level - 9));
const empQAS = (level: number) => 50 + 3 * (Math.min(18, level) - 1);
/** Empowered Battle Roar: 50–220 by level (game data; the wiki lists 50–240). */
const empWBase = (level: number) => 40 + 10 * Math.min(18, level);
/** Empowered Bola Strike: 50–305 by level (game data; the wiki lists 50–335). */
const empEBase = (level: number) => 35 + 15 * Math.min(18, level);

const qBonus = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AD * sheet.total.ad;
const qEmpBonus = (sheet: StatSheet) => empQBase(sheet.level) + Q_EMP_AD * sheet.total.ad;
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + W_AP * sheet.total.ap;
const wEmpDamage = (sheet: StatSheet) => empWBase(sheet.level) + W_AP * sheet.total.ap;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_BONUS_AD * bonus(sheet, 'ad');
const eEmpDamage = (sheet: StatSheet) => empEBase(sheet.level) + E_BONUS_AD * bonus(sheet, 'ad');

/**
 * Ferocity and the pending empowered attacks. `saved`: each basic ability's real cooldown end
 * while at max Ferocity (the empowered cast is an extra cast: it ignores and keeps cooldowns).
 * `mid`: the run starts mid-combat (analytical DPS): no opening leap, no starting Ferocity.
 */
const st = simState((sim) => {
  const mid = sim.t > 0;
  return {
    mid,
    fero: mid ? 0 : Math.min(FEROCITY_MAX, Math.max(0, Math.round(sim.opt<number>(ID, 'startFerocity')))),
    saved: { Q: sim.t, W: sim.t, E: sim.t } as Record<string, number>,
    q: 'none' as 'none' | 'normal' | 'emp',
    qCastAt: -1,
    qAttacks: 0,
    rUntil: -1,
    rCastAt: -1,
  };
});

function gainFerocity(sim: SimApi) {
  const s = sim.state(st);
  if (s.fero >= FEROCITY_MAX) return;
  if (++s.fero < FEROCITY_MAX) return;
  // At max Ferocity the next basic ability is an extra, empowered cast: available now.
  for (const slot of BASICS) {
    s.saved[slot] = sim.t + sim.cooldownRemaining(slot);
    sim.setCooldownRemaining(slot, 0);
  }
}

/** Call at the start of a basic ability cast: whether it is empowered (consumes Ferocity). */
function empowered(sim: SimApi) {
  const s = sim.state(st);
  if (s.fero < FEROCITY_MAX) return false;
  s.fero = 0;
  for (const slot of BASICS) sim.setCooldownRemaining(slot, s.saved[slot] - sim.t);
  return true;
}

/** Thrill of the Hunt's leap attack: 100% AD bonus physical damage and an armor reduction. */
function rStrike(sim: SimApi) {
  sim.target.setDebuff(R_SHRED_DEBUFF, R_SHRED_DURATION);
}

/**
 * Empowered casts (an extra cast at 4 Ferocity) per slot. In a combo, Ferocity is followed along
 * the timeline (casts and leaps); in a rotation, every 4 casts give Savagery an extra empowered cast.
 */
function empoweredCasts(ctx: AnalyticContext, w: AnalyticWindow) {
  if (!w.castTimes) {
    const n = BASICS.reduce((a, s) => a + (w.castsBySlot[s] ?? 0), 0) + (w.castsBySlot.R ?? 0);
    return { Q: n / FEROCITY_MAX, W: 0, E: 0, normal: { Q: 1, W: 1, E: 1 } };
  }
  const ev: { t: number; s: 'AA' | AbilitySlot }[] = (w.autoTimes ?? []).map((t) => ({ t, s: 'AA' as const }));
  for (const s of ['R', ...BASICS] as AbilitySlot[]) for (const t of w.castTimes[s] ?? []) ev.push({ t, s });
  ev.sort((a, b) => a.t - b.t);
  let fero = Math.min(FEROCITY_MAX, Math.max(0, Math.round(ctx.opt<number>('startFerocity'))));
  let leap = ctx.opt<boolean>('leapOpener');
  const emp = { Q: 0, W: 0, E: 0 };
  const all = { Q: 0, W: 0, E: 0 };
  for (const e of ev) {
    if (e.s === 'R') leap = true;
    else if (e.s === 'AA') {
      if (leap) fero = Math.min(FEROCITY_MAX, fero + 1);
      leap = false;
    } else {
      const s = e.s as 'Q' | 'W' | 'E';
      all[s]++;
      if (fero >= FEROCITY_MAX) {
        fero = 0;
        emp[s]++;
      } else fero++;
    }
  }
  const share = (s: 'Q' | 'W' | 'E') => emp[s] / Math.max(1, all[s]);
  return { Q: share('Q'), W: share('W'), E: share('E'), normal: { Q: 1 - share('Q'), W: 1 - share('W'), E: 1 - share('E') } };
}
/** Empowered casts per cast of the slot (extra casts in a rotation, a share of the casts in a combo). */
const empPer = (ctx: AnalyticContext, w: AnalyticWindow, s: 'Q' | 'W' | 'E') => {
  const e = empoweredCasts(ctx, w);
  return { emp: w.castTimes ? e[s] : e[s] / Math.max(1e-9, w.castsBySlot[s] ?? 0), normal: e.normal[s] };
};

const effect: Effect = {
  id: ID,
  name: 'Rengar',
  kind: 'kit',
  analytic: {
    stats: (ctx, w) => {
      const mods = [];
      const r = ctx.rank('Q');
      if (r > 0) {
        const aps = Math.max(0.1, w.autos / Math.max(1e-9, w.duration));
        const q = w.castsBySlot.Q ?? 0;
        const e = empPer(ctx, w, 'Q');
        const up = uptime(q * e.normal, w, Math.min(Q_AS_DURATION, Q_AS_ATTACKS / aps));
        if (up > 0) mods.push({ stat: 'attackSpeed' as const, op: 'add' as const, value: Q_AS * up, kind: 'buff' as const, source: 'Savagery' });
        const upE = uptime(q * e.emp, w, Q_EMP_AS_DURATION);
        if (upE > 0) mods.push({ stat: 'attackSpeed' as const, op: 'add' as const, value: empQAS(ctx.level) * upE, kind: 'buff' as const, source: 'Savagery (empowered)' });
      }
      return mods;
    },
    shred: (ctx, type, w) => (type === 'physical' && ctx.rank('R') > 0 ? { flat: rankValue(R_SHRED, ctx.rank('R')) * uptime(w.castsBySlot.R ?? 0, w, R_SHRED_DURATION) } : undefined),
  },
  options: [
    {
      id: 'trophies',
      label: 'Bonetooth Necklace trophies',
      type: 'number',
      default: 3,
      min: 0,
      max: 6,
      step: 1,
      affects: ['damage'],
      help: 'Bonus AD +n² % (n trophies): 1 per unique champion takedown (max 5), the 6th from the Kha’Zix event.',
    },
    {
      id: 'leapOpener',
      label: 'The fight opens with a leap from brush',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'The leap generates 1 Ferocity (Thrill of the Hunt also leaps).',
    },
    {
      id: 'startFerocity',
      label: 'Ferocity at fight start',
      type: 'number',
      default: 0,
      min: 0,
      max: FEROCITY_MAX,
      step: 1,
      affects: ['damage'],
      help: 'Ferocity starts decaying after 10 s out of combat, so a fight can start with stacks built beforehand.',
    },
  ],
  notes: [
    'Thrill of the Hunt’s 2 s camouflage delay is skipped (cast before the fight): the next attack leaps.',
    'Savagery with no attack after it still deals its bonus damage (as if the attack landed).',
    // ENGINE-GAP: analytical DPS runs each ability alone, so it never reaches max Ferocity.
  ],
  modifiers(ctx) {
    const n = Math.min(6, Math.max(0, Math.round(ctx.opt<number>('trophies'))));
    if (!n) return [];
    return [{ stat: 'ad', op: 'mulBonus', value: 1 + (n * n) / 100, kind: 'kit', source: 'Bonetooth Necklace' }];
  },
  hooks: {
    init(sim) {
      sim.state(st); // created at the run's start time
    },
    onAttack(sim, h) {
      const s = sim.state(st);
      // Unseen Predator leap: from brush (the opening attack) or during Thrill of the Hunt.
      const rLeap = s.rUntil >= sim.t;
      if (rLeap || (h.isFirstAttack && !s.mid && sim.opt<boolean>(ID, 'leapOpener'))) {
        sim.dash();
        gainFerocity(sim);
      }
      if (rLeap && h.basic) {
        s.rUntil = -1;
        h.basic.flat += sim.sheet.total.ad;
        h.basic.source = 'R · Thrill of the Hunt';
        rStrike(sim);
      }
      if (s.q !== 'none' && h.basic) {
        const emp = s.q === 'emp';
        s.q = 'none';
        sim.restartCooldown('Q'); // cooldown starts after the empowered attack (wiki: post-effect)
        h.basic.flat += emp ? qEmpBonus(sim.sheet) : qBonus(sim.rank('Q'), sim.sheet);
        h.basic.source = emp ? 'Q · Savagery (empowered)' : 'Q · Savagery';
        if (emp)
          sim.setBuff(
            Q_EMP_BUFF,
            [{ stat: 'attackSpeed', op: 'add', value: empQAS(sim.level), kind: 'buff', source: 'Savagery (empowered)' }],
            Q_EMP_AS_DURATION,
          );
      }
      if (s.qAttacks > 0 && --s.qAttacks === 0) sim.clearBuff(Q_BUFF);
    },
    resistReduction(sim, type) {
      if (type !== 'physical' || !sim.target.hasDebuff(R_SHRED_DEBUFF)) return undefined;
      return { flat: rankValue(R_SHRED, sim.rank('R')) };
    },
  },
};

export const rengar: ChampionKit = {
  key: 'Rengar',
  effect,
  passive: {
    name: 'Unseen Predator',
    icon: kitIcon('Rengar', 'P'),
    describe() {
      return [
        'Basic ability casts and leaps generate Ferocity; at 4 the next basic ability is an empowered extra cast (ignores its cooldown).',
        'Bonetooth Necklace: bonus AD +n² % for n trophies.',
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // Thrill of the Hunt leap, Savagery, Bola, Roar (4 Ferocity), empowered Savagery.
  defaultCombo: ['R', 'AA', 'Q', 'AA', 'E', 'W', 'Q', 'AA'],
  defaultPriority: ['R', 'Q', 'AA', 'E', 'W'],
  abilities: {
    // "Rengar's next attack within 3 s deals 20–160 (+5% AD) bonus physical damage; +40% attack
    // speed for the next two attacks. Resets the attack timer. Ferocity: 35–240 (+20% AD) and
    // 50–101% attack speed for 5 s." 1 charge, 6–4 s recharge.
    Q: {
      slot: 'Q',
      name: 'Savagery',
      icon: kitIcon('Rengar', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx, w) => {
          const e = empPer(ctx, w, 'Q');
          return [
            { source: 'Q · Savagery', physical: e.normal * qBonus(rank, ctx.sheet), basic: true },
            { source: 'Q · Savagery (empowered)', physical: e.emp * qEmpBonus(ctx.sheet), basic: true },
          ];
        },
        // Empowered casts ignore the cooldown.
        charges: 2,
        resets: 0.5,
      },
      cast(sim, rank) {
        const emp = empowered(sim);
        const s = sim.state(st);
        const castAt = sim.t;
        s.q = emp ? 'emp' : 'normal';
        s.qCastAt = castAt;
        s.qAttacks = Q_AS_ATTACKS;
        sim.setBuff(Q_BUFF, [{ stat: 'attackSpeed', op: 'add', value: Q_AS, kind: 'buff', source: 'Savagery' }], Q_AS_DURATION);
        sim.resetAttack();
        // No attack within one attack period (combo without AA, analytical mode): count the bonus anyway.
        sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
          if (s.q === 'none' || s.qCastAt !== castAt) return;
          s.q = 'none';
          sim.restartCooldown('Q');
          if (!sim.target.targetable) return;
          const raw = emp ? qEmpBonus(sim.sheet) : qBonus(rank, sim.sheet);
          sim.deal(hit(ID, 'Q', emp ? 'Q · Savagery (empowered)' : 'Q · Savagery', 'physical', raw, ['basic']));
        });
        if (!emp) gainFerocity(sim);
      },
      describe(rank, sheet) {
        return [
          `Next attack: +${fmt(qBonus(rank, sheet))} physical, +40% attack speed for 2 attacks; resets the attack timer`,
          `Empowered: +${fmt(qEmpBonus(sheet))} physical, +${fmt(empQAS(sheet.level))}% attack speed for 5 s`,
        ];
      },
    },
    // "Rengar roars, dealing 50–170 (+80% AP) magic damage to nearby enemies. Ferocity: 50–220
    // (+80% AP) and cleanses crowd control." 1 charge, 16–10 s recharge.
    W: {
      slot: 'W',
      name: 'Battle Roar',
      icon: kitIcon('Rengar', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx, w) => {
          const e = empPer(ctx, w, 'W');
          return [
            { source: 'W · Battle Roar', magic: e.normal * wDamage(rank, ctx.sheet), aoe: true },
            { source: 'W · Battle Roar (empowered)', magic: e.emp * wEmpDamage(ctx.sheet), aoe: true },
          ];
        },
        charges: 2,
      },
      cast(sim, rank) {
        const emp = empowered(sim);
        if (sim.target.targetable) {
          const raw = emp ? wEmpDamage(sim.sheet) : wDamage(rank, sim.sheet);
          sim.deal(hit(ID, 'W', emp ? 'W · Battle Roar (empowered)' : 'W · Battle Roar', 'magic', raw, ['ability', 'aoe']));
        }
        if (!emp) gainFerocity(sim);
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))} (empowered ${fmt(wEmpDamage(sheet))})`];
      },
    },
    // "Rengar throws a bola dealing 55–235 (+80% bonus AD) physical damage to the first enemy hit,
    // slowing it. Ferocity: 50–305 (+80% bonus AD) and roots for 1.75 s." 1 charge, 10 s recharge.
    E: {
      slot: 'E',
      name: 'Bola Strike',
      icon: kitIcon('Rengar', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx, w) => {
          const e = empPer(ctx, w, 'E');
          return [
            { source: 'E · Bola Strike', physical: e.normal * eDamage(rank, ctx.sheet) },
            { source: 'E · Bola Strike (empowered)', physical: e.emp * eEmpDamage(ctx.sheet) },
          ];
        },
        charges: 2,
        cc: 1,
      },
      cast(sim, rank) {
        const emp = empowered(sim);
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          const raw = emp ? eEmpDamage(sim.sheet) : eDamage(rank, sim.sheet);
          sim.deal(hit(ID, 'E', emp ? 'E · Bola Strike (empowered)' : 'E · Bola Strike', 'physical', raw));
          sim.applyCC(emp ? 'root' : 'slow', E_CC);
        });
        if (!emp) gainFerocity(sim);
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDamage(rank, sheet))} (empowered ${fmt(eEmpDamage(sheet))}, roots)`];
      },
    },
    // "Rengar camouflages for 12/16/20 s; his next attack leaps to the target, dealing 100% AD
    // bonus physical damage and reducing its armor by 15/20/25 for 4 s."
    R: {
      slot: 'R',
      name: 'Thrill of the Hunt',
      icon: kitIcon('Rengar', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: {
        // The leap attack: bonus damage equal to AD.
        damage: (_rank, ctx) => [{ source: 'R · Thrill of the Hunt', physical: ctx.sheet.total.ad, basic: true }],
        dash: 1,
        resets: 1,
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const castAt = sim.t;
        s.rCastAt = castAt;
        s.rUntil = sim.t + rankValue(R_DURATION, rank);
        sim.resetAttack();
        // No attack follows (combo without AA, analytical mode): count the leap's bonus anyway.
        sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
          if (s.rUntil < sim.t || s.rCastAt !== castAt) return;
          s.rUntil = -1;
          if (!sim.target.targetable) return;
          sim.dash();
          gainFerocity(sim);
          sim.deal(hit(ID, 'R', 'R · Thrill of the Hunt', 'physical', sim.sheet.total.ad, ['basic']));
          rStrike(sim);
        });
      },
      describe(rank, sheet) {
        return [`Leap attack: +${fmt(sheet.total.ad)} physical (100% AD), −${rankValue(R_SHRED, rank)} armor for 4 s`];
      },
    },
  },
};
