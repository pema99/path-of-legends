/**
 * Trundle — numbers from CommunityDragon game data (reference/kits/Trundle.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { attacksPerSecond, simState, type ChampionKit, type DamageTag, type Effect, type SimApi, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Trundle';

const Q_CD = 3.5;
const Q_BASE = [10, 30, 50, 70, 90];
// Game data: TotalDamage = BonusDamage + (1.15–1.55) × AD, i.e. the attack (1.0 AD) + 15–55% AD bonus.
const Q_AD = [0.15, 0.25, 0.35, 0.45, 0.55];
const Q_AD_GAIN = [20, 25, 30, 35, 40];
const Q_AD_DURATION = 5;
const Q_BUFF = 'trundle.chomp';

const W_CD = [18, 17, 16, 15, 14];
const W_AS = [30, 50, 70, 90, 110];
const W_DURATION = 8;
const W_BUFF = 'trundle.domain';

const E_CD = [21, 19.5, 18, 16.5, 15];
const E_CAST = 0.25;
const E_DURATION = 6;

const R_CD = [120, 100, 80];
const R_CAST = 0.25;
const R_HP = [0.2, 0.25, 0.3];
const R_HP_AP = 0.0002; // +2% max health per 100 AP
const R_TICKS = 4;
const R_SHRED = 0.4; // of the target's armor and MR: half on cast, 5% per drain tick
const R_SHRED_DURATION = 8; // 4 s drain + 4 s linger

const qBonus = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + rankValue(Q_AD, rank) * s.total.ad;
const rPct = (rank: number, s: StatSheet) => rankValue(R_HP, rank) + R_HP_AP * s.total.ap;

/** A pending Chomp (identified by its cast time) and the last Subjugate cast. */
const st = simState(() => ({ qPending: false, qCastAt: -1, rCastAt: -Infinity }));

/** Subjugate's armor/MR reduction at time t: 20% on cast, +5% per drain tick, gone after 8 s. */
function rShred(sim: SimApi) {
  const dt = sim.t - sim.state(st).rCastAt;
  if (dt < 0 || dt > R_SHRED_DURATION) return 0;
  const ticks = Math.min(R_TICKS, Math.floor(dt + 1e-9));
  return R_SHRED / 2 + (R_SHRED / 2 / R_TICKS) * ticks;
}

function chompLands(sim: SimApi) {
  sim.setBuff(Q_BUFF, [{ stat: 'ad', op: 'add', value: rankValue(Q_AD_GAIN, sim.rank('Q')), kind: 'buff', source: 'Chomp' }], Q_AD_DURATION);
  sim.applyCC('slow', 0.1);
}

/** Share of the window under a buff lasting `lasts` after each of `n` casts: recast in time, it stays up. */
const steadyUp = (n: number, w: AnalyticWindow, lasts: number) => (w.fresh ? uptime(n, w, lasts) : Math.min(1, (n * lasts) / Math.max(1e-9, w.duration)));
/** Subjugate's shred, averaged over the window (in a combo, from its cast on). */
function shredOf(w: AnalyticWindow) {
  const rs = w.castTimes?.R;
  if (!rs) return R_SHRED_AVG * uptime(w.castsBySlot.R ?? 0, w, R_SHRED_DURATION);
  if (!(w.duration > 0)) return 0;
  let area = 0;
  for (const t of rs) {
    const from = t + R_CAST;
    const at = (x: number) => Math.max(0, Math.min(w.duration, x) - Math.min(w.duration, from));
    // 20% at once, +5% per second for 4 s, then 40% until 8 s.
    for (let i = 0; i < R_TICKS; i++) area += (R_SHRED / 2 + (R_SHRED / 2 / R_TICKS) * i) * (at(from + i + 1) - at(from + i));
    area += R_SHRED * (at(from + R_SHRED_DURATION) - at(from + R_TICKS));
  }
  return Math.min(R_SHRED, area / w.duration);
}
/** Subjugate's shred over its 8 s: 20%, +5% per drain tick, up to 40%. */
const R_SHRED_AVG = (R_SHRED / 2 + (R_SHRED / 2 / R_TICKS) * (0 + 1 + 2 + 3) / R_TICKS + R_SHRED * (R_SHRED_DURATION - R_TICKS) / R_TICKS) / (1 + (R_SHRED_DURATION - R_TICKS) / R_TICKS);

const effect: Effect = {
  id: ID,
  name: 'Trundle',
  kind: 'kit',
  analytic: {
    stats: (ctx, w) => {
      const mods = [];
      const q = ctx.rank('Q');
      const upQ = q > 0 ? steadyUp(w.castsBySlot.Q ?? 0, w, Q_AD_DURATION) : 0;
      if (upQ > 0) mods.push({ stat: 'ad' as const, op: 'add' as const, value: upQ * rankValue(Q_AD_GAIN, q), kind: 'buff' as const, source: 'Chomp' });
      const r = ctx.rank('W');
      const upW = r > 0 ? uptime(w.castsBySlot.W ?? 0, w, W_DURATION) : 0;
      if (upW > 0) mods.push({ stat: 'attackSpeed' as const, op: 'add' as const, value: upW * rankValue(W_AS, r), kind: 'buff' as const, source: 'Frozen Domain' });
      return mods;
    },
    shred: (ctx, _type, w) => (ctx.rank('R') > 0 ? { pct: shredOf(w) } : undefined),
  },
  options: [
    {
      id: 'rStolen',
      label: 'Armor and MR stolen by Subjugate (eHP)',
      type: 'number',
      default: 0,
      min: 0,
      max: 200,
      step: 5,
      affects: ['ehp'],
      help: "Subjugate steals 40% of the target's armor and MR, e.g. 40 against a target with 100 armor.",
    },
  ],
  notes: [
    'Frozen Domain attack speed lasts its full 8 s (Trundle stays on the domain).',
    "Subjugate's stolen armor and MR in eHP is a fixed amount you set (it depends on the target).",
  ],
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(st);
      if (!s.qPending || !h.basic) return;
      s.qPending = false;
      sim.restartCooldown('Q'); // cooldown starts after the empowered attack (wiki: post-effect)
      // The attack crits as normal; the bonus doesn't.
      h.addOnHit(hit(ID, 'Q', 'Q · Chomp', 'physical', qBonus(sim.rank('Q'), sim.sheet)));
      // The AD gain applies after this hit.
      sim.schedule(0, () => chompLands(sim));
    },
    resistReduction(sim) {
      const pct = rShred(sim);
      return pct > 0 ? { pct } : undefined;
    },
  },
  defense(ctx) {
    const r = ctx.rank('R') > 0 ? Math.max(0, ctx.opt<number>('rStolen')) : 0;
    if (!r) return undefined;
    return { armor: r, mr: r, describe: () => [`Subjugate: +${fmt(r)} stolen armor and MR`] };
  },
};

export const trundle: ChampionKit = {
  key: 'Trundle',
  effect,
  passive: {
    name: "King's Tribute",
    icon: kitIcon('Trundle', 'P'),
    describe() {
      return ['Heals when a nearby enemy dies.'];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['W', 'E', 'Q', 'AA', 'R', 'AA', 'AA', 'Q', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'AA'],
  abilities: {
    // "Trundle's next basic attack within 7 s deals 10–90 (+15–55% AD) bonus physical damage and
    // briefly slows. Trundle gains 20–40 AD for 5 s and the target loses half as much. Resets the
    // basic attack timer."
    Q: {
      slot: 'Q',
      name: 'Chomp',
      icon: kitIcon('Trundle', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ physical: qBonus(rank, ctx.sheet) }),
        resets: 1,
        // Its cooldown starts after the empowered attack.
        cycleExtra: (_rank, ctx) => 0.25 / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const castAt = sim.t;
        s.qPending = true;
        s.qCastAt = castAt;
        sim.resetAttack();
        // No attack within one attack period (combo without AA): count the bonus anyway.
        sim.schedule(1 / attacksPerSecond(sim.sheet), () => {
          if (!s.qPending || s.qCastAt !== castAt) return;
          s.qPending = false;
          sim.restartCooldown('Q'); // cooldown starts after the empowered attack (wiki: post-effect)
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Chomp', 'physical', qBonus(rank, sim.sheet)));
          chompLands(sim);
        });
      },
      describe(rank, sheet) {
        return [
          `Next attack: +${fmt(qBonus(rank, sheet))} physical (${fmt(rankValue(Q_BASE, rank))} + ${fmt(rankValue(Q_AD, rank) * 100)}% AD), resets the attack timer`,
          `+${fmt(rankValue(Q_AD_GAIN, rank))} AD for 5 s`,
        ];
      },
    },
    // "Trundle turns target location into his domain for 8 s, gaining 30–110% attack speed,
    // 20–52% move speed and 25% increased healing while on it."
    W: {
      slot: 'W',
      name: 'Frozen Domain',
      icon: kitIcon('Trundle', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      cast(sim, rank) {
        sim.setBuff(W_BUFF, [{ stat: 'attackSpeed', op: 'add', value: rankValue(W_AS, rank), kind: 'buff', source: 'Frozen Domain' }], W_DURATION);
      },
      describe(rank) {
        return [`+${fmt(rankValue(W_AS, rank))}% attack speed for 8 s while on the domain`];
      },
    },
    // "Trundle creates an ice pillar for 6 s, knocking back enemies on top of it and slowing
    // nearby enemies by 34–50%." No damage.
    E: {
      slot: 'E',
      name: 'Pillar of Ice',
      icon: kitIcon('Trundle', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: () => ({}), hits: 0, cc: 1 },
      cast(sim) {
        // Usually placed behind the target to slow it (no knock-back).
        sim.schedule(E_CAST, () => {
          if (sim.target.targetable) sim.applyCC('slow', E_DURATION);
        });
      },
      describe() {
        return ['Ice pillar for 6 s: slows nearby enemies (no damage)'];
      },
    },
    // "Trundle drains 20/25/30% (+2% per 100 AP) of the target's max health as magic damage:
    // half on cast, the rest over 4 s. He reduces the target's armor and MR by 40% (half on cast,
    // the rest over the drain) and gains that much; the reduction lingers 4 s after the drain."
    R: {
      slot: 'R',
      name: 'Subjugate',
      icon: kitIcon('Trundle', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: rPct(rank, ctx.sheet) * ctx.target.maxHealth }),
        hits: 1 + R_TICKS,
        restore: (rank, ctx) => [{ type: 'heal', amount: rPct(rank, ctx.sheet) * ctx.target.maxHealth }],
      },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          // Max health is snapshotted when the cast completes.
          const total = rPct(rank, sim.sheet) * sim.target.maxHp;
          sim.state(st).rCastAt = sim.t;
          // Trundle heals for the same amount: the drain's % of max health, before the target's MR
          // (wiki leveling: "Total Healing: 20–30% (+2% per 100 AP) of the target's maximum health").
          const drain = (raw: number, tags?: DamageTag[]) => {
            sim.deal(hit(ID, 'R', 'R · Subjugate', 'magic', raw, tags));
            heal(sim, 'Trundle', 'R', 'R · Subjugate', raw);
          };
          drain(total / 2);
          for (let i = 1; i <= R_TICKS; i++)
            sim.schedule(i, () => {
              if (sim.target.targetable) drain(total / 2 / R_TICKS, ['ability', 'dot']);
            }, 'dot');
        });
      },
      describe(rank, sheet, target) {
        const p = rPct(rank, sheet);
        return [
          `Magic damage: ${fmt(p * 100, 2)}% max health (${fmt(p * target.maxHealth)}), half on cast, half over 4 s; heals as much`,
          `Steals 40% armor and MR (20% on cast, the rest over 4 s) for 8 s`,
        ];
      },
    },
  },
};
