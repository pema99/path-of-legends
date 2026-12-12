/**
 * Jinx — values from CommunityDragon jinx.bin.json (reference/kits/Jinx.json), mechanics from
 * the League Wiki (Template:Data_Jinx/*).
 */
import { critFactor, stacksOf } from '../../engine/analytic';
import { ATTACK_SPEED_CAP, bonus, simState, type ChampionKit, type Effect, type Modifier, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Jinx';
const REVD_UP = 'jinx.revdUp'; // Pow-Pow attack-speed buff

// Q
const Q_MINIGUN_AS = [30, 55, 80, 105, 130]; // MinigunAttackSpeedMax (bonus AS %, at 3 stacks)
const Q_REVD_DURATION = 2.5;
const Q_REVD_STACKS = 3;
const Q_ROCKET_AD = 1.1; // RocketTAD
const Q_ROCKET_AS_PENALTY = 0.1; // RocketASPDPenalty: −10% of bonus attack speed
// W
const W_BASE = [10, 60, 110, 160, 210];
const W_AD = 1.4;
const W_CD = [8, 7, 6, 5, 4];
// E
const E_BASE = [90, 140, 190, 240, 290];
const E_CD = [24, 20.5, 17, 13.5, 10];
const E_ARM_DELAY = 0.4 + 0.5; // chompers land after 0.4 s and arm after 0.5 s
// R
const R_MAX = [200, 350, 500]; // MaxDamage; minimum is 10% (BaseDamage 20/35/50)
const R_BONUS_AD = 1.2;
const R_MISSING = [0.25, 0.3, 0.35];
const R_CD = [85, 65, 45];
const R_CAST = 0.6;
const R_FULL_DISTANCE = 1500;
// Passive
const P_AS_PER_STACK = 0.25; // 25% total attack speed per stack
const P_AS_CAP = 90; // attack-speed cap while Get Excited! is active (wiki)

/**
 * Rev'd up: the first stack grants half of the maximum, each further stack a quarter
 * (wiki: "first stack full, later stacks 50% effectiveness"; 3 stacks = MinigunAttackSpeedMax).
 */
export const revdUpAttackSpeed = (rank: number, stacks: number) => {
  if (stacks <= 0) return 0;
  const max = rankValue(Q_MINIGUN_AS, rank);
  return max / 2 + (max / 4) * (Math.min(stacks, Q_REVD_STACKS) - 1);
};

/** Zap! cast time: 0.6 s, down to 0.4 s at 250% bonus attack speed (0.08 s per 100%). */
export const zapCastTime = (sheet?: StatSheet) =>
  sheet ? Math.max(0.4, 0.6 - 0.0008 * Math.max(0, sheet.total.attackSpeed)) : 0.6;

/** Fraction of R's base damage reached after `distance` units: 10% → 100% at 1500 units. */
export const rocketScale = (distance: number) => 0.1 + 0.9 * Math.min(1, Math.max(0, distance) / R_FULL_DISTANCE);

/** R missile travel time: 1700 units/s, 2200 after 1350 units. */
const rocketTravel = (distance: number) => (distance <= 1350 ? distance / 1700 : 1350 / 1700 + (distance - 1350) / 2200);

const rocketBase = (rank: number, sheet: StatSheet, distance: number) =>
  rocketScale(distance) * (rankValue(R_MAX, rank) + R_BONUS_AD * bonus(sheet, 'ad'));

const revd = simState(() => ({ stacks: 0, until: -1 }));

const usingRockets = (opt: (id: string) => unknown) => opt('weapon') === 'rockets';

const rockets = (ctx: AnalyticContext) => usingRockets((id) => ctx.opt(id));
const rMissing = (ctx: AnalyticContext, w: AnalyticWindow) => {
  const t = w.castTimes?.R?.[0];
  return Math.max(0, 1 - (t !== undefined ? ctx.targetHpAt(t + R_CAST) : ctx.targetHp));
};

const effect: Effect = {
  id: ID,
  name: 'Jinx',
  kind: 'kit',
  analytic: {
    // Fishbones: rockets deal 110%; Pow-Pow: attacks build Rev'd up attack speed (3 stacks, 2.5 s).
    autoAttack: (ctx) => ctx.sheet.total.ad * critFactor(ctx.sheet) * (ctx.rank('Q') > 0 && rockets(ctx) ? Q_ROCKET_AD : 1),
    stats: (ctx, w) => {
      const r = ctx.rank('Q');
      if (r <= 0 || rockets(ctx)) return [];
      const n = stacksOf(w.autos, w, Q_REVD_DURATION, Q_REVD_STACKS);
      return n > 0 ? [{ stat: 'attackSpeed', op: 'add', value: revdUpAttackSpeed(r, Math.max(1, n)) * Math.min(1, n), kind: 'buff', source: "Rev'd up" }] : [];
    },
  },
  options: [
    {
      id: 'weapon',
      label: 'Switcheroo! weapon',
      type: 'select',
      default: 'minigun',
      choices: [
        { value: 'minigun', label: 'Pow-Pow (minigun)' },
        { value: 'rockets', label: 'Fishbones (rockets)' },
      ],
      affects: ['damage'],
      help: 'Pow-Pow ramps attack speed over 3 attacks; Fishbones attacks deal 110% AD but lose 10% of bonus attack speed.',
    },
    {
      id: 'rDistance',
      label: 'Super Mega Death Rocket travel distance',
      type: 'number',
      default: R_FULL_DISTANCE,
      min: 0,
      max: 3000,
      step: 100,
      affects: ['damage'],
      help: 'Base damage grows from 10% to 100% over the first 1500 units; the missing-health part is unaffected.',
    },
    {
      id: 'excited',
      label: 'Get Excited! stacks (after takedowns)',
      type: 'number',
      default: 0,
      min: 0,
      max: 5,
      step: 1,
      affects: ['damage'],
      help: 'Each stack: +25% total attack speed. Kept for the whole fight.',
    },
  ],
  notes: [
    'Fishbones splash and Zap!/Flame Chompers! travel times are ignored (single target, no travel delay).',
    'Get Excited! stacks last the whole fight.',
  ],
  modifiers(ctx) {
    const mods: Modifier[] = [];
    // Fishbones: loses 10% of bonus attack speed (once Switcheroo! is learned).
    if (ctx.rank('Q') > 0 && usingRockets((id) => ctx.opt(id)))
      mods.push({ stat: 'attackSpeed', op: 'mul', value: 1 - Q_ROCKET_AS_PENALTY, stage: 3, kind: 'kit', source: 'Fishbones' });
    const n = Number(ctx.opt<number>('excited')) || 0;
    if (n > 0) {
      // "+25% total attack speed" per stack: added as the bonus AS that multiplies the current
      // attacks per second by (1 + 0.25n). Late stage, so it sees every other AS source.
      mods.push({
        stat: 'attackSpeed',
        op: 'add',
        stage: 4,
        kind: 'kit',
        source: 'Get Excited!',
        value: (s) => (P_AS_PER_STACK * n * 100 * (s.baseAttackSpeed + s.attackSpeedRatio * (s.total.attackSpeed / 100))) / s.attackSpeedRatio,
      });
      // Wiki: the attack-speed cap is raised to 90 attacks/s while Get Excited! is active.
      mods.push({ stat: 'attackSpeedCap', op: 'add', value: P_AS_CAP - ATTACK_SPEED_CAP, kind: 'kit', source: 'Get Excited!' });
    }
    return mods;
  },
  hooks: {
    onAttack(sim, h) {
      const rank = sim.rank('Q');
      if (rank <= 0) return;
      if (usingRockets((id) => sim.opt(ID, id))) {
        if (h.basic) {
          h.basic.multiplier *= Q_ROCKET_AD;
          h.basic.source = 'Fishbones';
        }
        return;
      }
      // Pow-Pow: each attack adds a Rev'd up stack (up to 3) and refreshes all of them.
      const st = sim.state(revd);
      st.stacks = st.until >= sim.t ? Math.min(Q_REVD_STACKS, st.stacks + 1) : 1;
      st.until = sim.t + Q_REVD_DURATION;
      const as = revdUpAttackSpeed(rank, st.stacks);
      sim.setBuff(REVD_UP, [{ stat: 'attackSpeed', op: 'add', value: as, source: "Rev'd up" }], Q_REVD_DURATION);
    },
  },
};

export const jinx: ChampionKit = {
  key: 'Jinx',
  effect,
  passive: {
    name: 'Get Excited!',
    icon: kitIcon('Jinx', 'P'),
    describe() {
      return ['After a takedown: 175% decaying move speed and +25% total attack speed per stack (up to 5) for 6 s.'];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['W', 'E', 'AA', 'AA', 'AA', 'R'],
  defaultPriority: ['R', 'W', 'E', 'AA'],
  abilities: {
    // Switcheroo!: toggle. Pow-Pow attacks grant Rev'd up (bonus AS, 3 stacks, 2.5 s);
    // Fishbones attacks deal 110% AD in an area and lose 10% of bonus attack speed.
    Q: {
      slot: 'Q',
      name: 'Switcheroo!',
      icon: kitIcon('Jinx', 'Q'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => 0.9,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false, // the weapon is an option
      cast() {},
      describe(rank, sheet) {
        return [
          `Pow-Pow: +${fmt(revdUpAttackSpeed(rank, 1))}% / +${fmt(revdUpAttackSpeed(rank, 2), 1)}% / +${fmt(revdUpAttackSpeed(rank, 3))}% bonus attack speed at 1/2/3 stacks`,
          `Fishbones: ${fmt(Q_ROCKET_AD * sheet.total.ad)} physical per attack (110% AD), −10% bonus attack speed`,
        ];
      },
    },
    // Zap!: after a 0.6–0.4 s cast (shorter with bonus AS), deals 10/60/110/160/210 (+140% AD)
    // physical damage to the first enemy hit and slows it.
    W: {
      slot: 'W',
      name: 'Zap!',
      icon: kitIcon('Jinx', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: (_rank, sheet) => zapCastTime(sheet),
      analytic: { damage: (rank, ctx) => ({ physical: rankValue(W_BASE, rank) + W_AD * ctx.sheet.total.ad }), cc: 1 },
      cast(sim, rank) {
        sim.schedule(zapCastTime(sim.sheet), () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Zap!', 'physical', rankValue(W_BASE, rank) + W_AD * sim.sheet.total.ad));
          sim.applyCC('slow', 2);
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(rankValue(W_BASE, rank) + W_AD * sheet.total.ad)}`,
          `Cast time: ${fmt(zapCastTime(sheet), 2)} s`,
        ];
      },
    },
    // Flame Chompers!: three chompers that arm after landing; an enemy champion stepping on one
    // is rooted for 1.5 s and they explode for 90/140/190/240/290 (+100% AP) magic damage.
    E: {
      slot: 'E',
      name: 'Flame Chompers!',
      icon: kitIcon('Jinx', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0.25,
      analytic: { damage: (rank, ctx) => ({ magic: rankValue(E_BASE, rank) + ctx.sheet.total.ap }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(0.25 + E_ARM_DELAY, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Flame Chompers!', 'magic', rankValue(E_BASE, rank) + sim.sheet.total.ap, ['ability', 'aoe']));
          sim.applyCC('root', 1.5);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rankValue(E_BASE, rank) + sheet.total.ap)}`, 'Roots for 1.5 s.'];
      },
    },
    // Super Mega Death Rocket!: 20/35/50 (+12% bonus AD) growing to 200/350/500 (+120% bonus AD)
    // over 1500 units of travel, plus 25/30/35% of the target's missing health (not scaled).
    R: {
      slot: 'R',
      name: 'Super Mega Death Rocket!',
      icon: kitIcon('Jinx', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx, w) => {
          const d = Number(ctx.opt<number>('rDistance'));
          return { physical: rocketBase(rank, ctx.sheet, d) + rankValue(R_MISSING, rank) * rMissing(ctx, w) * ctx.target.maxHealth };
        },
        aoe: true,
      },
      cast(sim, rank) {
        const distance = Number(sim.opt<number>(ID, 'rDistance'));
        sim.schedule(R_CAST + rocketTravel(distance), () => {
          if (!sim.target.targetable) return;
          const missing = Math.max(0, sim.target.maxHp - sim.target.hp);
          const raw = rocketBase(rank, sim.sheet, distance) + rankValue(R_MISSING, rank) * missing;
          sim.deal(hit(ID, 'R', 'R · Super Mega Death Rocket!', 'physical', raw, ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        const pct = rankValue(R_MISSING, rank) * 100;
        return [
          `Physical damage: ${fmt(rocketBase(rank, sheet, 0))} – ${fmt(rocketBase(rank, sheet, R_FULL_DISTANCE))} (by distance) + ${fmt(pct)}% of missing health`,
        ];
      },
    },
  },
};
