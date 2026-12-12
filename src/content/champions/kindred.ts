/**
 * Kindred — numbers from CommunityDragon game data (reference/kits/Kindred.json and
 * kindredwolf.bin.json, 16.24), mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, totalCritDamage, type AnalyticContext } from '../../engine/types';
import { add, fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Kindred';
/** Hunter's Vigor stacks (full at fight start) and when they were last counted. */
const vigorState = simState(() => ({ stacks: 100, at: 0 }));

const Q_BASE = [40, 65, 90, 115, 140];
const Q_BONUS_AD = 0.75;
const Q_CD = 9;
const Q_CD_IN_ZONE = [4, 3.5, 3, 2.5, 2];
const Q_AS = 35;
const Q_AS_PER_MARK = 5;
const Q_AS_DURATION = 4;
const Q_DASH = 0.25;
const Q_TRAVEL = 0.15;

const W_BASE = [25, 30, 35, 40, 45];
const W_BONUS_AD = 0.2;
const W_AP = 0.2;
const W_CURRENT_HP = 0.015;
const W_CURRENT_HP_PER_MARK = 0.01;
const W_CD = [18, 17, 16, 15, 14];
const W_DURATION = 8.5;
const W_FIRST_BITE = 0.5; // dash to the zone (500 units at 1400) + attack windup
const WOLF_AS = 0.558; // KindredWolf base attack speed (game data)
const WOLF_AS_RATIO = 0.25; // of Kindred's bonus attack speed

const E_BASE = [80, 110, 140, 170, 200];
const E_BONUS_AD = 1;
const E_MISSING_HP = 0.05;
const E_MISSING_HP_PER_MARK = 0.005;
const E_CRIT_MOD = 0.5;
const E_CD = [14, 12.5, 11, 9.5, 8];
const E_CAST = 0.25;
const E_TRAVEL = 0.2;
const E_DURATION = 4;
const E_ATTACKS = 2; // the cast applies the first of 3 stacks: the 2nd attack after it makes Wolf pounce (wiki)
const E_POUNCE = 0.5; // Wolf's pounce: 0.485 s windup + missile

const R_CD = [160, 140, 120];

const marks = (sim: SimApi) => Math.max(0, sim.opt<number>(ID, 'marks'));

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_BONUS_AD * bonus(sheet, 'ad');
const wFlat = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + W_BONUS_AD * bonus(sheet, 'ad') + W_AP * sheet.total.ap;
const wPct = (m: number) => W_CURRENT_HP + W_CURRENT_HP_PER_MARK * m;
/** Wolf's attacks per second: base 0.558 scaled by 25% of Kindred's bonus attack speed. */
export const wolfAttackSpeed = (sheet: StatSheet) => WOLF_AS * (1 + (WOLF_AS_RATIO * Math.max(0, sheet.total.attackSpeed)) / 100);
const eFlat = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_BONUS_AD * bonus(sheet, 'ad');
const ePct = (m: number) => E_MISSING_HP + E_MISSING_HP_PER_MARK * m;
/** Pounce damage × (1 + 50% × crit chance × (crit damage − 1)), game data. It can't crit itself. */
const eCritFactor = (sheet: StatSheet) =>
  1 + E_CRIT_MOD * (Math.min(100, sheet.total.critChance) / 100) * (totalCritDamage(sheet) - 1);

const st = simState(() => ({ zoneUntil: -1, eUntil: -1, eAttacks: 0 }));

const inZone = (sim: SimApi) => sim.opt<boolean>(ID, 'stayInZone') && sim.state(st).zoneUntil > sim.t;

const marksOf = (ctx: AnalyticContext) => Math.max(0, ctx.opt<number>('marks'));
const haste = (ctx: AnalyticContext, base: number) => (base * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);
/** Wolf's bites over Wolf's Frenzy (8.5 s). */
const bites = (ctx: AnalyticContext) => Math.floor((W_DURATION - W_FIRST_BITE) * wolfAttackSpeed(ctx.sheet) + 1e-9) + 1;
/** Wolf's Frenzy uptime (Dance of Arrows' cooldown is shorter in the zone), before the window is known. */
const zoneUp = (ctx: AnalyticContext) =>
  ctx.rank('W') > 0 && ctx.opt<boolean>('stayInZone') ? Math.min(1, W_DURATION / haste(ctx, rankValue(W_CD, ctx.rank('W')))) : 0;

const effect: Effect = {
  id: ID,
  name: 'Kindred',
  kind: 'kit',
  analytic: {
    // Hunter's Vigor: a heal every 21 attacks (full at the start).
    restore: (ctx, w) => {
      const n = w.fresh ? (w.autos > 0 ? 1 + Math.floor((w.autos - 1) / 21) : 0) : w.autos / 21;
      const missing = Math.min(80, 100 - ctx.setting<number>('selfHealthPct'));
      return [{ type: 'heal', source: "W · Hunter's Vigor", amount: n * (47 + 2 * (Math.min(18, ctx.level) - 1)) * (1 + (1.25 * missing) / 100) }];
    },
    stats: (ctx, w) => {
      const up = ctx.rank('Q') > 0 ? uptime(w.castsBySlot.Q ?? 0, w, Q_AS_DURATION) : 0;
      return up > 0 ? [add('attackSpeed', up * (Q_AS + Q_AS_PER_MARK * marksOf(ctx)))] : [];
    },
  },
  options: [
    {
      id: 'marks',
      label: 'Marks of the Kindred collected',
      type: 'number',
      default: 4,
      min: 0,
      max: 30,
      step: 1,
      affects: ['damage'],
      help: 'Each Mark: +5% Q attack speed, +1% W current health damage, +0.5% E missing health damage.',
    },
    {
      id: 'stayInZone',
      label: 'Lamb stays inside Wolf’s Frenzy (Q cooldown 4–2 s)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
  ],
  notes: [
    'Wolf bites the target for the whole 8.5 s of Wolf’s Frenzy.',
    'Dance of Arrows fires one arrow at the target (the other two go to other enemies).',
  ],
  hooks: {
    onAttack(sim, h) {
      if (h.basic) {
        const v = sim.state(vigorState);
        if (sim.setting('movement') === 'moving') {
          const ms = sim.sheet.total.moveSpeed * (1 + sim.sheet.total.moveSpeedPct / 100);
          v.stacks += (Math.max(0, sim.t - v.at) * ms) / 27;
        }
        v.at = sim.t;
        if (v.stacks >= 100) {
          v.stacks = 0;
          const missing = Math.min(80, 100 - sim.setting<number>('selfHealthPct'));
          heal(sim, 'Kindred', 'W', "W · Hunter's Vigor", (47 + 2 * (Math.min(18, sim.level) - 1)) * (1 + (1.25 * missing) / 100));
        } else v.stacks += 5;
      }
      const s = sim.state(st);
      if (!h.basic || s.eUntil < sim.t) return;
      s.eAttacks++;
      s.eUntil = sim.t + E_DURATION;
      if (s.eAttacks < E_ATTACKS) return;
      s.eAttacks = 0;
      s.eUntil = -1;
      const rank = sim.rank('E');
      sim.schedule(E_POUNCE, () => {
        if (!sim.target.targetable) return;
        const missing = Math.max(0, sim.target.maxHp - sim.target.hp);
        const raw = (eFlat(rank, sim.sheet) + ePct(marks(sim)) * missing) * eCritFactor(sim.sheet);
        sim.deal(hit(ID, 'E', 'E · Mounting Dread', 'physical', raw));
      });
    },
  },
};

export const kindred: ChampionKit = {
  key: 'Kindred',
  effect,
  passive: {
    name: 'Mark of the Kindred',
    icon: kitIcon('Kindred', 'P'),
    describe() {
      return ['Hunted Marks permanently empower Dance of Arrows, Wolf’s Frenzy and Mounting Dread (see options).'];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['W', 'E', 'AA', 'Q', 'AA', 'AA', 'Q', 'AA'],
  defaultPriority: ['W', 'E', 'Q', 'AA'],
  abilities: {
    // "Lamb dashes, gains 35% (+5% per Mark) attack speed for 4 s and fires at up to 3 enemies for 40–140
    // (+75% bonus AD) physical damage. Resets the attack timer. Inside Wolf's Frenzy, the cooldown is 4–2 s."
    Q: {
      slot: 'Q',
      name: 'Dance of Arrows',
      icon: kitIcon('Kindred', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank, _sheet, sim) => (sim && inZone(sim) ? rankValue(Q_CD_IN_ZONE, rank) : Q_CD),
      lockout: () => Q_DASH,
      analytic: {
        damage: (rank, ctx) => ({ physical: qDamage(rank, ctx.sheet) }),
        dash: 1,
        resets: 1,
        // 2–4 s cooldown inside Wolf's Frenzy.
        period: (rank, ctx, cd) => {
          const up = zoneUp(ctx);
          const inZone = haste(ctx, rankValue(Q_CD_IN_ZONE, rank));
          return 1 / (up / inZone + (1 - up) / cd);
        },
      },
      cast(sim, rank) {
        sim.dash();
        sim.setBuff('kindred.qAS', [add('attackSpeed', Q_AS + Q_AS_PER_MARK * marks(sim))], Q_AS_DURATION);
        sim.schedule(Q_DASH, () => sim.resetAttack());
        sim.schedule(Q_DASH + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Dance of Arrows', 'physical', qDamage(rank, sim.sheet)));
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(qDamage(rank, sheet))}; +35% (+5% per Mark) attack speed for 4 s`,
          `Cooldown ${Q_CD} s, ${rankValue(Q_CD_IN_ZONE, rank)} s inside Wolf’s Frenzy`,
        ];
      },
    },
    // "Wolf claims an area for 8.5 s, attacking for 25–45 (+20% bonus AD) (+20% AP) (+1.5% (+1% per Mark)
    // current health) magic damage; his attack rate scales with 25% of Kindred's bonus attack speed.
    // Casting it sets Dance of Arrows' cooldown to its reduced value."
    W: {
      slot: 'W',
      name: "Wolf's Frenzy",
      icon: kitIcon('Kindred', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: bites(ctx) * (wFlat(rank, ctx.sheet) + wPct(marksOf(ctx)) * ctx.targetHp * ctx.target.maxHealth) }),
        hits: (_rank, ctx) => bites(ctx),
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const until = sim.t + W_DURATION;
        s.zoneUntil = until;
        if (sim.opt<boolean>(ID, 'stayInZone') && sim.rank('Q') > 0)
          sim.setCooldownRemaining('Q', Math.min(sim.cooldownRemaining('Q'), rankValue(Q_CD_IN_ZONE, sim.rank('Q'))));
        const bite = () => {
          if (sim.t > until + 1e-9) return;
          if (sim.target.targetable) {
            const raw = wFlat(rank, sim.sheet) + wPct(marks(sim)) * Math.max(0, sim.target.hp);
            sim.deal(hit(ID, 'W', "W · Wolf's Frenzy", 'magic', raw));
          }
          sim.schedule(1 / wolfAttackSpeed(sim.sheet), bite, 'dot');
        };
        sim.schedule(W_FIRST_BITE, bite, 'dot');
      },
      describe(rank, sheet) {
        return [
          `Per bite: ${fmt(wFlat(rank, sheet))} magic + ${fmt(W_CURRENT_HP * 100, 1)}% (+1% per Mark) of current health`,
          `Wolf attacks ${fmt(wolfAttackSpeed(sheet), 2)} times per second for 8.5 s`,
        ];
      },
    },
    // "Lamb's shot slows and marks the target for 4 s. Her third attack on it makes Wolf pounce for 80–200
    // (+100% bonus AD) (+5% (+0.5% per Mark) missing health) physical damage, increased by up to 50% with
    // crit chance." The pounce comes from basic attacks, so the cast alone deals no damage.
    E: {
      slot: 'E',
      name: 'Mounting Dread',
      icon: kitIcon('Kindred', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: {
        // Wolf pounces after the 2nd attack.
        damage: (rank, ctx) => ({ physical: (eFlat(rank, ctx.sheet) + ePct(marksOf(ctx)) * Math.max(0, 1 - ctx.targetHp) * ctx.target.maxHealth) * eCritFactor(ctx.sheet) }),
        cc: 1,
      },
      cast(sim) {
        sim.schedule(E_CAST + E_TRAVEL, () => {
          if (!sim.target.targetable) return;
          const s = sim.state(st);
          s.eUntil = sim.t + E_DURATION;
          s.eAttacks = 0;
          sim.applyCC('slow', 1.5);
        });
      },
      describe(rank, sheet) {
        return [
          `Pounce on the 3rd attack: ${fmt(eFlat(rank, sheet) * eCritFactor(sheet))} physical + ${fmt(E_MISSING_HP * 100, 1)}% (+0.5% per Mark) missing health`,
        ];
      },
    },
    // "Lamb blesses the ground for 4 s: nothing inside can drop below 10% health." No damage.
    R: {
      slot: 'R',
      name: "Lamb's Respite",
      icon: kitIcon('Kindred', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0.25,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank) => [
          { type: 'heal', amount: [225, 300, 375][rank - 1] },
          { type: 'heal', amount: [225, 300, 375][rank - 1], ally: true },
        ],
      },
      cast(sim, rank) {
        sim.schedule(4, () => {
          heal(sim, 'Kindred', 'R', "R · Lamb's Respite", [225, 300, 375][rank - 1]);
          heal(sim, 'Kindred', 'R', "R · Lamb's Respite", [225, 300, 375][rank - 1], { ally: true });
        });
      },
      describe(rank) {
        return [`Units in the zone can’t fall below 10% max health for 4 s, then heal ${[225, 300, 375][rank - 1]}`];
      },
    },
  },
};
