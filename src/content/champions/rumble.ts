/**
 * Rumble — numbers from CommunityDragon game data (reference/kits/Rumble.json, 16.24), mechanics
 * from the League Wiki (Template:Data_Rumble/*).
 */
import { stacksOf } from '../../engine/analytic';
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, byLevelGrowth, fmt, rankValue } from '../util';
import { dot, hit, kitIcon, shield } from './shared';

const ID = 'kit:Rumble';

// Junkyard Titan
const HEAT_PER_CAST = 20; // Q, W and E each generate 20 Heat
const DANGER_ZONE = 50;
const OVERHEAT = 150; // max Heat (game data OverheatingHeat; Rumble's resource bar is 150)
const OVERHEAT_DURATION = 4;
const HEAT_DECAY = 10; // per second, after 4 s without a basic ability
const HEAT_DECAY_AFTER = 4;
const DZ_MULT = 1.5;
const OVERHEAT_AS_BUFF = 'rumble.overheat';
const OVERHEAT_PCT = 0.04; // of the target's max health

// Flamespitter: 3 s, a tick every 0.25 s; each tick deals 1/12 of the total. A target in the
// cone takes a tick on application, then every 0.25 s while scorched (0.6 s after the last
// hit): 15 ticks at most (the wiki's maximum = total × 15/12).
const Q_BASE = [50, 75, 100, 125, 150];
const Q_AP = 1.05;
const Q_PCT = [0.06, 0.065, 0.07, 0.075, 0.08];
const Q_CD = [10, 9, 8, 7, 6];
const Q_TICKS = 12;
const Q_TICK = 0.25;
const Q_LINGER_TICKS = 3;

// Scrap Shield
const W_SHIELD = [25, 55, 85, 115, 145];
const W_AP = 0.3;
const W_HP = 0.04;
const W_CD = 6;

// Electro Harpoon: 2 charges, 6 s recharge, 0.5 s between casts.
const E_BASE = [55, 80, 105, 130, 155];
const E_AP = 0.5;
const E_SHRED = [0.1, 0.12, 0.14, 0.16, 0.18];
// Danger Zone: +50% per stack, 15–27% (wiki). Game data EnhancedMagicPen (20–36%) is the total after
// two normal stacks, not the Danger Zone value.
const E_SHRED_DZ = E_SHRED.map((x) => 1.5 * x);
const E_SHRED_KEY = 'rumble.eShred';
const E_SHRED_MAX = 2;
const E_SHRED_DURATION = 4;
const E_RECHARGE = 6;
const E_STATIC = 0.5;
const E_CHARGES = 2;
const E_CAST = 0.25;

// The Equalizer: fields burn every 0.25 s; Burning lasts 1 s after leaving, at most 20 ticks.
const R_TICK_BASE = [30, 50, 70];
const R_TICK_AP = 0.12;
const R_CD = [130, 105, 80];
const R_TICK = 0.25;
const R_MAX_TICKS = 20;
const R_LINGER = 1;

/** Overheat bonus attack speed, 30–100% on the stat growth curve (game data mScaleByStatProgressionMultiplier). */
export const overheatAS = (level: number) => byLevelGrowth(30, 100, level);
/** Overheat on-hit: 5–40 (linear) + 25% AP + 4% of the target's max health. */
const overheatFlat = (sheet: StatSheet) => byLevel(5, 40, sheet.level) + 0.25 * sheet.total.ap;

/** Flamespitter's full damage over 3 s (12 ticks) before Danger Zone. */
export const qTotal = (rank: number, sheet: StatSheet, maxHp: number) =>
  rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap + rankValue(Q_PCT, rank) * maxHp;
const wShield = (rank: number, sheet: StatSheet) => rankValue(W_SHIELD, rank) + W_AP * sheet.total.ap + W_HP * sheet.total.health;
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap;
const rTick = (rank: number, sheet: StatSheet) => rankValue(R_TICK_BASE, rank) + R_TICK_AP * sheet.total.ap;

/**
 * Heat (decayed lazily), Overheat end time, Electro Harpoon charges and whether the last
 * harpoon was empowered (all shred stacks follow it, wiki). ENGINE-GAP: no ammo system; as
 * Amumu Q, a run that starts mid-combat (analytical DPS) starts with one harpoon charge.
 */
const st = simState((sim) => ({
  heat: Math.min(OVERHEAT - 1, Math.max(0, sim.opt<number>(ID, 'startHeat'))),
  heatAt: sim.t,
  lastCastAt: sim.t,
  overheatUntil: -1,
  charges: sim.t > 0 ? 1 : E_CHARGES,
  rechargeAt: Infinity,
  shredEmpowered: false,
}));
type St = ReturnType<typeof st.init>;

function heatNow(sim: SimApi, s: St) {
  const decayFrom = Math.max(s.heatAt, s.lastCastAt + HEAT_DECAY_AFTER);
  if (sim.t > decayFrom) s.heat = Math.max(0, s.heat - HEAT_DECAY * (sim.t - decayFrom));
  s.heatAt = sim.t;
  return s.heat;
}

const overheated = (sim: SimApi) => sim.t < sim.state(st).overheatUntil - 1e-9;

/** A basic ability is cast: returns whether it is in Danger Zone, then adds its Heat. */
function castHeat(sim: SimApi) {
  const s = sim.state(st);
  const heat = heatNow(sim, s);
  const dz = heat >= DANGER_ZONE;
  s.heat = heat + HEAT_PER_CAST;
  s.lastCastAt = sim.t;
  if (s.heat >= OVERHEAT) {
    s.overheatUntil = sim.t + OVERHEAT_DURATION;
    s.heat = 0;
    // Heat decays to 0 over the Overheat; no decay delay afterwards.
    s.heatAt = s.overheatUntil;
    s.lastCastAt = -Infinity;
    sim.setBuff(
      OVERHEAT_AS_BUFF,
      [{ stat: 'attackSpeed', op: 'add', value: overheatAS(sim.level), kind: 'buff', source: 'Overheated' }],
      OVERHEAT_DURATION,
    );
  }
  return dz;
}

const hasteFactor = (sim: SimApi) => 100 / (100 + sim.sheet.total.abilityHaste + sim.sheet.total.basicAbilityHaste);

function updateCharges(sim: SimApi) {
  const s = sim.state(st);
  while (s.charges < E_CHARGES && s.rechargeAt <= sim.t + 1e-9) {
    s.charges++;
    s.rechargeAt = s.charges < E_CHARGES ? s.rechargeAt + E_RECHARGE * hasteFactor(sim) : Infinity;
  }
  return s;
}

const canCastBasic = (sim: SimApi) => !overheated(sim);

/**
 * Heat: in a combo it is followed along the timeline (20 per basic ability, Danger Zone from 50,
 * Overheated for 4 s at 150). In a rotation a cycle is 8 casts from 0 Heat: 3 below Danger
 * Zone, 5 in it, then 4 s Overheated.
 */
function heat(ctx: AnalyticContext, w: AnalyticWindow) {
  const basics = ['Q', 'W', 'E'] as const;
  if (!w.castTimes) {
    const c = basics.reduce((a, s) => a + (w.castsBySlot[s] ?? 0), 0);
    const cycle = c > 0 ? 8 / c + OVERHEAT_DURATION / 2 : Infinity;
    return { dz: { Q: 5 / 8, W: 5 / 8, E: 5 / 8 }, overheated: c > 0 ? OVERHEAT_DURATION / cycle : 0 };
  }
  const ev: { t: number; s: 'Q' | 'W' | 'E' }[] = [];
  for (const s of basics) for (const t of w.castTimes[s] ?? []) ev.push({ t, s });
  ev.sort((a, b) => a.t - b.t);
  let h = Math.min(OVERHEAT - 1, Math.max(0, ctx.opt<number>('startHeat')));
  let last = 0;
  let over = 0;
  const dz = { Q: 0, W: 0, E: 0 };
  const n = { Q: 0, W: 0, E: 0 };
  for (const e of ev) {
    if (e.t > last + HEAT_DECAY_AFTER) h = Math.max(0, h - HEAT_DECAY * (e.t - last - HEAT_DECAY_AFTER));
    last = e.t;
    n[e.s]++;
    if (h >= DANGER_ZONE) dz[e.s]++;
    h += HEAT_PER_CAST;
    if (h >= OVERHEAT) {
      over += Math.min(OVERHEAT_DURATION, w.duration - e.t);
      h = 0;
    }
  }
  const f = (s: 'Q' | 'W' | 'E') => dz[s] / Math.max(1, n[s]);
  return { dz: { Q: f('Q'), W: f('W'), E: f('E') }, overheated: w.duration > 0 ? over / w.duration : 0 };
}
const qTicks = (ctx: AnalyticContext) => {
  const inCone = Math.round(Math.min(3, Math.max(0, ctx.opt<number>('qSeconds'))) / Q_TICK);
  return inCone > 0 ? inCone + Q_LINGER_TICKS : 0;
};
const rTicks = (ctx: AnalyticContext) => {
  const stay = Math.min(4.5, Math.max(0, ctx.opt<number>('rSeconds')));
  return stay > 0 ? Math.min(R_MAX_TICKS, Math.round((stay + R_LINGER) / R_TICK)) : 0;
};

const effect: Effect = {
  id: ID,
  name: 'Rumble',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [
      { source: 'Passive · Overheated', magic: heat(ctx, w).overheated * w.autos * (overheatFlat(ctx.sheet) + OVERHEAT_PCT * ctx.target.maxHealth), onHit: true },
    ],
    stats: (ctx, w) => {
      const up = heat(ctx, w).overheated;
      return up > 0 ? [{ stat: 'attackSpeed', op: 'add', value: up * overheatAS(ctx.level), kind: 'buff', source: 'Overheated' }] : [];
    },
    shred: (ctx, type, w) => {
      const r = ctx.rank('E');
      if (type !== 'magic' || r <= 0) return undefined;
      const dz = heat(ctx, w).dz.E;
      const per = (1 - dz) * rankValue(E_SHRED, r) + dz * rankValue(E_SHRED_DZ, r);
      // In a combo, most of the damage (Flamespitter, The Equalizer) burns after the first harpoon.
      const es = w.castTimes?.E;
      if (es?.length) {
        const from = es[0] + E_CAST;
        let sum = 0;
        let stacks = 0;
        es.forEach((t, i) => {
          const a = t + E_CAST;
          stacks = i > 0 && a - es[i - 1] - E_CAST <= E_SHRED_DURATION ? Math.min(E_SHRED_MAX, stacks + 1) : 1;
          sum += stacks * Math.max(0, Math.min(w.duration, a + E_SHRED_DURATION, (es[i + 1] ?? Infinity) + E_CAST) - a);
        });
        const span = Math.max(1e-9, w.duration - from);
        return { pct: per * Math.min(E_SHRED_MAX, sum / span) };
      }
      return { pct: per * stacksOf(w.castsBySlot.E ?? 0, w, E_SHRED_DURATION, E_SHRED_MAX) };
    },
  },
  options: [
    {
      id: 'startHeat',
      label: 'Heat at fight start (50+ = Danger Zone)',
      type: 'number',
      default: DANGER_ZONE,
      min: 0,
      max: OVERHEAT - 10,
      step: 10,
      affects: ['damage', 'ehp'],
      help: 'Rumble players usually enter fights in Danger Zone. Basic abilities cast at 50+ Heat are 50% stronger.',
    },
    {
      id: 'qSeconds',
      label: 'Seconds the target stays in Flamespitter (of 3)',
      type: 'number',
      default: 3,
      min: 0,
      max: 3,
      step: 0.25,
      affects: ['damage'],
    },
    {
      id: 'rSeconds',
      label: 'Seconds the target stands in The Equalizer (of 4.5)',
      type: 'number',
      default: 2,
      min: 0,
      max: 4.5,
      step: 0.25,
      affects: ['damage'],
      help: 'The target keeps burning 1 s after leaving the fire (up to 5 s in all).',
    },
    {
      id: 'wShield',
      label: 'Scrap Shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Heat comes only from Rumble’s basic abilities, 20 each; Overheat starts at 150 Heat.',
    'Scrap Shield in eHP is empowered when the fight starts in Danger Zone.',
  ],
  hooks: {
    init(sim) {
      sim.state(st); // created at the run's start time
    },
    onAttack(sim, h) {
      if (!overheated(sim)) return;
      const raw = overheatFlat(sim.sheet) + OVERHEAT_PCT * sim.target.maxHp;
      h.addOnHit(hit(ID, 'P', 'Passive · Overheated', 'magic', raw, ['onHit']));
    },
    resistReduction(sim, type) {
      if (type !== 'magic') return undefined;
      const stacks = sim.target.getStacks(E_SHRED_KEY);
      if (!stacks) return undefined;
      const rank = sim.rank('E');
      const per = rankValue(sim.state(st).shredEmpowered ? E_SHRED_DZ : E_SHRED, rank);
      return { pct: stacks * per };
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('wShield') || rank <= 0) return undefined;
    const dz = ctx.opt<number>('startHeat') >= DANGER_ZONE;
    const shield = wShield(rank, ctx.sheet) * (dz ? DZ_MULT : 1);
    return { shield, describe: () => [`Scrap Shield${dz ? ' (Danger Zone)' : ''}: ${fmt(shield)}`] };
  },
};

export const rumble: ChampionKit = {
  key: 'Rumble',
  effect,
  passive: {
    name: 'Junkyard Titan',
    icon: kitIcon('Rumble', 'P'),
    describe(sheet, level) {
      return [
        'Basic abilities generate 20 Heat; at 50+ Heat (Danger Zone) they are 50% stronger.',
        `At 150 Heat: Overheated for 4 s (no abilities), +${fmt(overheatAS(level), 1)}% attack speed and ` +
          `${fmt(overheatFlat(sheet))} + 4% max health magic damage on-hit.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['R', 'Q', 'E', 'AA', 'W', 'E', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Rumble generates 20 Heat and torches enemies in a cone for 3 s, dealing 50–150 (+105% AP)
    // (+6–8% max health) magic damage over the duration (each 0.25 s tick 1/12 of it). Danger
    // Zone: 50% more damage."
    Q: {
      slot: 'Q',
      name: 'Flamespitter',
      icon: kitIcon('Rumble', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx, w) => {
          const dz = heat(ctx, w).dz.Q;
          const raw = (qTicks(ctx) * qTotal(rank, ctx.sheet, ctx.target.maxHealth)) / Q_TICKS;
          return [
            { source: 'Q · Flamespitter', magic: (1 - dz) * raw, aoe: true },
            { source: 'Q · Flamespitter (Danger Zone)', magic: dz * DZ_MULT * raw, aoe: true },
          ];
        },
        hits: (_rank, ctx) => qTicks(ctx),
      },
      canCast: canCastBasic,
      cast(sim, rank) {
        const dz = castHeat(sim);
        const inCone = Math.round(Math.min(3, Math.max(0, sim.opt<number>(ID, 'qSeconds'))) / Q_TICK);
        const ticks = inCone > 0 ? inCone + Q_LINGER_TICKS : 0;
        if (!ticks || !sim.target.targetable) return;
        const per = (qTotal(rank, sim.sheet, sim.target.maxHp) / Q_TICKS) * (dz ? DZ_MULT : 1);
        const source = dz ? 'Q · Flamespitter (Danger Zone)' : 'Q · Flamespitter';
        dot(sim, { ...hit(ID, 'Q', source, 'magic', per), tags: ['ability', 'aoe', 'dot'] }, ticks, Q_TICK, 0);
      },
      describe(rank, sheet, target) {
        const t = qTotal(rank, sheet, target.maxHealth);
        return [
          `Magic damage over 3 s: ${fmt(t)} (up to ${fmt((t * 15) / 12)} with the lingering scorch)`,
          `Danger Zone: ${fmt(t * DZ_MULT)} (up to ${fmt((t * DZ_MULT * 15) / 12)})`,
        ];
      },
    },
    // "Rumble generates 20 Heat and gains a 25–145 (+30% AP) (+4% max health) shield for 1.5 s.
    // Danger Zone: 50% stronger." Cast for its Heat; the shield counts in eHP.
    W: {
      slot: 'W',
      name: 'Scrap Shield',
      icon: kitIcon('Rumble', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [{ type: 'shield', amount: wShield(rank, ctx.sheet), inEhp: ctx.opt<boolean>('wShield') }],
      },
      canCast: canCastBasic,
      cast(sim, rank) {
        shield(sim, 'Rumble', 'W', 'W · Scrap Shield', wShield(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'wShield') });
        castHeat(sim);
      },
      describe(rank, sheet) {
        const s = wShield(rank, sheet);
        return [`Shield: ${fmt(s)} (Danger Zone ${fmt(s * DZ_MULT)}) for 1.5 s`];
      },
    },
    // "Rumble generates 20 Heat and fires a harpoon dealing 55–155 (+50% AP) magic damage and
    // reducing magic resistance by 10–18% for 4 s, stacking twice. 2 charges (6 s recharge).
    // Danger Zone: 50% more damage, enhanced reduction."
    E: {
      slot: 'E',
      name: 'Electro Harpoon',
      icon: kitIcon('Rumble', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      // Base: the charge recharge time (the long-run cast rate). The cast sets the real cooldown.
      cooldown: () => E_RECHARGE,
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx, w) => {
          const dz = heat(ctx, w).dz.E;
          return [
            { source: 'E · Electro Harpoon', magic: (1 - dz) * eDamage(rank, ctx.sheet) },
            { source: 'E · Electro Harpoon (Danger Zone)', magic: dz * DZ_MULT * eDamage(rank, ctx.sheet) },
          ];
        },
        charges: E_CHARGES,
        cc: 1,
      },
      canCast: (sim) => canCastBasic(sim) && updateCharges(sim).charges > 0,
      cast(sim, rank) {
        // ENGINE-GAP: no ammo system; charges are tracked here (as Amumu Q).
        const s = updateCharges(sim);
        s.charges = Math.max(0, s.charges - 1);
        if (s.rechargeAt === Infinity) s.rechargeAt = sim.t + E_RECHARGE * hasteFactor(sim);
        if (s.charges > 0) sim.setCooldown('E', E_STATIC);
        else sim.setCooldownRemaining('E', Math.max(E_STATIC * hasteFactor(sim), s.rechargeAt - sim.t));
        const dz = castHeat(sim);
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', dz ? 'E · Electro Harpoon (Danger Zone)' : 'E · Electro Harpoon', 'magic', eDamage(rank, sim.sheet) * (dz ? DZ_MULT : 1)));
          sim.target.addStacks(E_SHRED_KEY, 1, E_SHRED_MAX, E_SHRED_DURATION);
          s.shredEmpowered = dz;
          sim.applyCC('slow', 2);
        });
      },
      describe(rank, sheet) {
        const d = eDamage(rank, sheet);
        return [
          `Magic damage: ${fmt(d)} (Danger Zone ${fmt(d * DZ_MULT)}); 2 charges, ${E_RECHARGE} s recharge`,
          `Magic resist −${fmt(rankValue(E_SHRED, rank) * 100)}% per harpoon (Danger Zone −${fmt(rankValue(E_SHRED_DZ, rank) * 100)}%), 2 stacks`,
        ];
      },
    },
    // "Rumble fires rockets that leave a burning trail for 4.5 s: 30–70 (+12% AP) magic damage
    // every 0.25 s; Burning lingers 1 s after leaving, up to 5 s (20 ticks)."
    R: {
      slot: 'R',
      name: 'The Equalizer',
      icon: kitIcon('Rumble', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => ({ magic: rTicks(ctx) * rTick(rank, ctx.sheet) }),
        aoe: true,
        hits: (_rank, ctx) => rTicks(ctx),
      },
      cast(sim, rank) {
        const stay = Math.min(4.5, Math.max(0, sim.opt<number>(ID, 'rSeconds')));
        const ticks = stay > 0 ? Math.min(R_MAX_TICKS, Math.round((stay + R_LINGER) / R_TICK)) : 0;
        if (!ticks || !sim.target.targetable) return;
        dot(sim, { ...hit(ID, 'R', 'R · The Equalizer', 'magic', rTick(rank, sim.sheet)), tags: ['ability', 'aoe', 'dot'] }, ticks, R_TICK);
      },
      describe(rank, sheet) {
        const t = rTick(rank, sheet);
        return [`Magic damage: ${fmt(t)} per 0.25 s (${fmt(4 * t)}/s), up to ${fmt(R_MAX_TICKS * t)} over 5 s`];
      },
    },
  },
};
