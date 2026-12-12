/**
 * Hwei — values from CommunityDragon game data (reference/kits/Hwei.json, 16.24), mechanics
 * from the League Wiki (Template:Data_Hwei/*).
 *
 * Model
 * - Each subject (Q Disaster, W Serenity, E Torment) opens a mood with three spells; pressing
 *   Q/W/E then casts one of them and puts the subject on cooldown. Here a slot is the subject
 *   plus one spell chosen by an option (Q: Devastating Fire / Severing Bolt / Molten Fissure,
 *   W: Fleeting Current / Pool of Reflection / Stirring Lights, E: Grim Visage / Gaze of the
 *   Abyss / Crushing Maw). The mood key press itself is free and has no cast time.
 * - Signature of the Visionary: the first damaging ability hit marks the target for 4 s; a hit
 *   from a different cast consumes it for a delayed explosion. Tracked per cast instance.
 * - Only Stirring Lights affects damage among the W spells; Pool of Reflection's shield counts
 *   for eHP when it is the chosen W.
 */
import { byLevel, fmt, rankValue } from '../util';
import { isImmobilize, simState, type ChampionKit, type DamageInstance, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Hwei';

// Signature of the Visionary
const MARK_DURATION = 4;
const SIGNATURE_DELAY = 0.85;
// Subject: Disaster
const Q_CD = [10, 9, 8, 7, 6];
const QQ_BASE = [50, 80, 110, 140, 170];
const QQ_HP = [0.03, 0.04, 0.05, 0.06, 0.07];
const QW_BASE = [60, 85, 110, 135, 160];
const QW_MULT = [2, 2.375, 2.75, 3.125, 3.5]; // total multiplier at 100% missing health
const QE_BASE = [20, 35, 50, 65, 80];
const QE_DPS = [20, 35, 50, 65, 80];
const QE_LAVA = 2.5;
const LAVA_TICK = 0.25;
// Subject: Serenity
const W_CD = [18, 17.5, 17, 16.5, 16];
const WE_DAMAGE = [20, 30, 40, 50, 60];
const WE_CHARGES = 3;
const WE_DURATION = 9;
const WW_SHIELD = [100, 140, 180, 220, 260]; // maximum; starts at half
// Subject: Torment. Game data cooldown 13–11 s (Data Dragon and the wiki: 12–10 s).
const E_CD = [12, 11.5, 11, 10.5, 10]; // Data Dragon + wiki
const E_BASE = [70, 110, 150, 190, 230];
const EQ_FEAR = [1, 1.125, 1.25, 1.375, 1.5];
const EW_ROOT = [1.2, 1.4, 1.6, 1.8, 2];
// Spiraling Despair
const R_CD = [120, 100, 80];
const R_BASE = [200, 325, 450];
const R_DPS = [10, 20, 30];
const R_DURATION = 3;

type QSpell = 'QQ' | 'QW' | 'QE';
type WSpell = 'WQ' | 'WW' | 'WE';
type ESpell = 'EQ' | 'EW' | 'EE';

const NAMES: Record<QSpell | WSpell | ESpell, string> = {
  QQ: 'Devastating Fire',
  QW: 'Severing Bolt',
  QE: 'Molten Fissure',
  WQ: 'Fleeting Current',
  WW: 'Pool of Reflection',
  WE: 'Stirring Lights',
  EQ: 'Grim Visage',
  EW: 'Gaze of the Abyss',
  EE: 'Crushing Maw',
};

const ap = (s: StatSheet) => s.total.ap;
export const signatureDamage = (s: StatSheet) => byLevel(40, 285, s.level) + 0.35 * ap(s);
export const qqDamage = (rank: number, s: StatSheet, targetMaxHp: number) =>
  rankValue(QQ_BASE, rank) + 0.8 * ap(s) + rankValue(QQ_HP, rank) * targetMaxHp;
/** Severing Bolt; `missing` = target's missing health fraction when the bonus applies, else 0. */
export const qwDamage = (rank: number, s: StatSheet, missing: number) =>
  (rankValue(QW_BASE, rank) + 0.3 * ap(s)) * (1 + (rankValue(QW_MULT, rank) - 1) * missing);
export const qeDamage = (rank: number, s: StatSheet) => rankValue(QE_BASE, rank) + 0.3 * ap(s);
export const qeLavaDps = (rank: number, s: StatSheet) => rankValue(QE_DPS, rank) + 0.24 * ap(s);
export const weDamage = (rank: number, s: StatSheet) => rankValue(WE_DAMAGE, rank) + 0.15 * ap(s);
export const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + 0.65 * ap(s);
export const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + 0.8 * ap(s);
export const rDps = (rank: number, s: StatSheet) => rankValue(R_DPS, rank) + 0.05 * ap(s);

const hweiState = simState(() => ({
  castId: 0,
  /** Cast instance that placed the current Signature mark, and when it expires. */
  markCast: -1,
  markUntil: -1,
  /** The cast that consumed a mark can't place a new one. */
  consumedCast: -1,
  lightsLeft: 0,
  lightsUntil: -1,
  lightsRank: 1,
  /** Last cast that used a Stirring Lights charge (one charge per cast). */
  lightsCast: -1,
  immobileUntil: -1,
}));

const newCast = (sim: SimApi) => ++sim.state(hweiState).castId;

/**
 * Damage from a Hwei ability hit: Stirring Lights and the Signature mark react to it.
 * `sign` = false for persistent-area ticks (lava, the R aura after its first tick): they neither
 * place nor consume marks, or two overlapping zones would detonate each other every tick.
 */
function abilityHit(sim: SimApi, cast: number, inst: DamageInstance, sign = true) {
  if (!sim.target.targetable) return;
  sim.deal(inst);
  const st = sim.state(hweiState);
  if (st.lightsLeft > 0 && sim.t <= st.lightsUntil && st.lightsCast !== cast) {
    st.lightsCast = cast;
    st.lightsLeft--;
    sim.deal(hit(ID, 'W', 'W · Stirring Lights', 'magic', weDamage(st.lightsRank, sim.sheet), ['ability', 'proc']));
  }
  if (!sign) return;
  if (sim.t <= st.markUntil) {
    if (st.markCast === cast) return;
    st.markUntil = -1;
    st.consumedCast = cast;
    sim.schedule(SIGNATURE_DELAY, () => {
      if (sim.target.targetable)
        sim.deal(hit(ID, 'P', 'Passive · Signature', 'magic', signatureDamage(sim.sheet), ['ability', 'aoe']));
    });
  } else if (st.consumedCast !== cast) {
    st.markCast = cast;
    st.markUntil = sim.t + MARK_DURATION;
  }
}

const optQ = (ctx: AnalyticContext) => ctx.opt<QSpell>('qSpell');
const optW = (ctx: AnalyticContext) => ctx.opt<WSpell>('wSpell');
const optE = (ctx: AnalyticContext) => ctx.opt<ESpell>('eSpell');
/** Damaging casts (Q, E, R): a Signature for every second one landing within 4 s of the first. */
const signatures = (w: AnalyticWindow) => {
  const casts = (w.castsBySlot.Q ?? 0) + (w.castsBySlot.E ?? 0) + (w.castsBySlot.R ?? 0);
  if (w.fresh) return Math.floor(casts / 2);
  const gap = w.duration / Math.max(1e-9, casts);
  return gap <= MARK_DURATION ? casts / 2 : 0;
};
/** Stirring Lights: 3 charges for 9 s, spent by attacks and ability casts. */
const lights = (ctx: AnalyticContext, w: AnalyticWindow) => {
  if (optW(ctx) !== 'WE' || ctx.rank('W') <= 0) return 0;
  const per = (w.autos + (w.castsBySlot.Q ?? 0) + (w.castsBySlot.E ?? 0) + (w.castsBySlot.R ?? 0)) * Math.min(1, WE_DURATION / Math.max(1e-9, w.duration));
  return (w.castsBySlot.W ?? 0) * Math.min(WE_CHARGES, w.fresh ? per : per / Math.max(1e-9, w.castsBySlot.W ?? 0));
};

const effect: Effect = {
  id: ID,
  name: 'Hwei',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [
      { source: 'Passive · Signature', magic: signatures(w) * signatureDamage(ctx.sheet), aoe: true },
      { source: 'W · Stirring Lights', magic: lights(ctx, w) * weDamage(Math.max(1, ctx.rank('W')), ctx.sheet) },
    ],
  },
  options: [
    {
      id: 'qSpell',
      label: 'Q (Disaster) spell',
      type: 'select',
      default: 'QQ',
      choices: (['QQ', 'QW', 'QE'] as const).map((v) => ({ value: v, label: `${v}: ${NAMES[v]}` })),
      affects: ['damage'],
    },
    {
      id: 'wSpell',
      label: 'W (Serenity) spell',
      type: 'select',
      default: 'WE',
      choices: (['WE', 'WW', 'WQ'] as const).map((v) => ({ value: v, label: `${v}: ${NAMES[v]}` })),
      affects: ['damage', 'ehp'],
      help: 'Stirring Lights adds damage to the next 3 hits; Pool of Reflection counts as a shield in eHP.',
    },
    {
      id: 'eSpell',
      label: 'E (Torment) spell',
      type: 'select',
      default: 'EQ',
      choices: (['EQ', 'EW', 'EE'] as const).map((v) => ({ value: v, label: `${v}: ${NAMES[v]}` })),
      affects: ['damage'],
      help: 'Same damage; Grim Visage fears, Gaze of the Abyss roots (later), Crushing Maw slows.',
    },
    {
      id: 'qwIsolated',
      label: 'Severing Bolt hits only its target (missing-health bonus)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'The bonus applies when it hits a single enemy or immobilized enemies. Off: only while the target is immobilized.',
    },
    {
      id: 'lavaTime',
      label: 'Seconds the target stays in Molten Fissure’s lava',
      type: 'number',
      default: 1,
      min: 0,
      max: QE_LAVA,
      step: 0.25,
      affects: ['damage'],
    },
    {
      id: 'poolShield',
      label: 'Pool of Reflection shield in eHP',
      type: 'select',
      default: 'full',
      choices: [
        { value: 'initial', label: 'Initial shield (half)' },
        { value: 'full', label: 'Full shield (standing in the pool)' },
      ],
      affects: ['ehp'],
      help: 'Only when Pool of Reflection is the chosen W spell.',
    },
  ],
  notes: [
    'Stirring Lights empowers at most one hit per ability cast.',
    'Molten Fissure: the target is hit by one shockwave and stands in one fissure.',
  ],
  hooks: {
    onAttack(sim, h) {
      const st = sim.state(hweiState);
      if (st.lightsLeft > 0 && sim.t <= st.lightsUntil) {
        st.lightsLeft--;
        h.addOnHit(hit(ID, 'W', 'W · Stirring Lights', 'magic', weDamage(st.lightsRank, sim.sheet), ['onHit']));
      }
    },
    onCC(sim, kind, duration) {
      if (!isImmobilize(kind)) return;
      const st = sim.state(hweiState);
      st.immobileUntil = Math.max(st.immobileUntil, sim.t + duration);
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (rank <= 0 || ctx.opt<string>('wSpell') !== 'WW') return undefined;
    const ap = ctx.sheet.total.ap;
    const full = rankValue(WW_SHIELD, rank) + 0.6 * ap;
    const shield = ctx.opt<string>('poolShield') === 'initial' ? full / 2 : full;
    return { shield, describe: () => [`Pool of Reflection: ${fmt(shield)} shield`] };
  },
};

const qSpell = (sim?: SimApi) => (sim ? sim.opt<QSpell>(ID, 'qSpell') : 'QQ');
const wSpell = (sim?: SimApi) => (sim ? sim.opt<WSpell>(ID, 'wSpell') : 'WE');
const eSpell = (sim?: SimApi) => (sim ? sim.opt<ESpell>(ID, 'eSpell') : 'EQ');

const Q_CAST: Record<QSpell, number> = { QQ: 0.25, QW: 0.5, QE: 0.35 };
// Game data cast times (the wiki lists Stirring Lights as instant).
const W_CAST: Record<WSpell, number> = { WQ: 0.25, WW: 0.3, WE: 0.25 };
const E_CAST: Record<ESpell, number> = { EQ: 0.25, EW: 0.25, EE: 0.35 };

function castQ(sim: SimApi, rank: number) {
  const cast = newCast(sim);
  switch (qSpell(sim)) {
    // QQ: "fireball that explodes on the first enemy: 50–170 (+80% AP) (+3–7% max health) magic."
    case 'QQ':
      sim.schedule(Q_CAST.QQ + 0.2, () =>
        abilityHit(sim, cast, hit(ID, 'Q', 'Q · Devastating Fire', 'magic', qqDamage(rank, sim.sheet, sim.target.maxHp), ['ability', 'aoe'])),
      );
      break;
    // QW: "bolt strikes after 1 s: 60–160 (+30% AP), up to 200–350% vs a lone or immobilized
    // enemy based on missing health."
    case 'QW':
      sim.schedule(1, () => {
        const st = sim.state(hweiState);
        const bonus = sim.opt<boolean>(ID, 'qwIsolated') || sim.t <= st.immobileUntil;
        const missing = bonus ? Math.max(0, 1 - sim.target.hp / sim.target.maxHp) : 0;
        abilityHit(sim, cast, hit(ID, 'Q', 'Q · Severing Bolt', 'magic', qwDamage(rank, sim.sheet, missing), ['ability', 'aoe']));
      });
      break;
    // QE: "path erupts after 0.6 s; shockwaves 20–80 (+30% AP); lava 50–200 (+60% AP) over 2.5 s."
    case 'QE': {
      const hitAt = 1.0; // the eruption reaches the target ~0.4 s after it starts
      sim.schedule(hitAt, () => {
        abilityHit(sim, cast, hit(ID, 'Q', 'Q · Molten Fissure', 'magic', qeDamage(rank, sim.sheet), ['ability', 'aoe']));
        sim.applyCC('slow', LAVA_TICK);
      });
      const ticks = Math.round(Math.min(QE_LAVA, sim.opt<number>(ID, 'lavaTime')) / LAVA_TICK);
      for (let i = 1; i <= ticks; i++)
        sim.schedule(hitAt + i * LAVA_TICK, () =>
          abilityHit(sim, cast, hit(ID, 'Q', 'Q · Molten Fissure (lava)', 'magic', qeLavaDps(rank, sim.sheet) * LAVA_TICK, ['ability', 'aoe', 'dot']), false),
        );
      break;
    }
  }
}

function castE(sim: SimApi, rank: number) {
  const cast = newCast(sim);
  const spell = eSpell(sim);
  // All three: 70–230 (+65% AP) magic. EQ: fear 1–1.5 s. EW: root 1.2–2 s once the eye launches
  // (~0.65 s setup + 0.3 s delay). EE: jaws snap 0.6 s after the cast starts, slow 40–70%.
  const delay = spell === 'EQ' ? E_CAST.EQ + 0.4 : spell === 'EW' ? 1.35 : 0.6;
  sim.schedule(delay, () => {
    if (!sim.target.targetable) return;
    abilityHit(sim, cast, hit(ID, 'E', `E · ${NAMES[spell]}`, 'magic', eDamage(rank, sim.sheet), spell === 'EE' ? ['ability', 'aoe'] : ['ability']));
    if (spell === 'EQ') sim.applyCC('fear', rankValue(EQ_FEAR, rank));
    else if (spell === 'EW') sim.applyCC('root', rankValue(EW_ROOT, rank));
    else sim.applyCC('slow', 1.25);
  });
}

function castR(sim: SimApi, rank: number) {
  const cast = newCast(sim);
  // "Collides with the first champion: an aura grows over 3 s, dealing 10–30 (+5% AP) magic per
  // second (every 0.25 s), then explodes for 200–450 (+80% AP)."
  const hitAt = 0.25 + 0.4;
  const ticks = R_DURATION / LAVA_TICK;
  for (let i = 1; i <= ticks; i++)
    sim.schedule(
      hitAt + i * LAVA_TICK,
      () => {
        abilityHit(sim, cast, hit(ID, 'R', 'R · Spiraling Despair (aura)', 'magic', rDps(rank, sim.sheet) * LAVA_TICK, ['ability', 'aoe', 'dot']), i === 1);
        sim.applyCC('slow', LAVA_TICK);
      },
      'dot',
    );
  sim.schedule(hitAt + R_DURATION, () =>
    abilityHit(sim, cast, hit(ID, 'R', 'R · Spiraling Despair', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe'])),
  );
}

const forms = (slot: 'Q' | 'W' | 'E', spells: string[]) => spells.map((s) => ({ name: NAMES[s as QSpell], icon: kitIcon('Hwei', slot) }));

export const hwei: ChampionKit = {
  key: 'Hwei',
  effect,
  passive: {
    name: 'Signature of the Visionary',
    icon: kitIcon('Hwei', 'P'),
    describe(sheet) {
      return [
        `Second ability hit (another cast) on a marked target: ${fmt(signatureDamage(sheet))} magic after ${SIGNATURE_DELAY} s`,
        `= ${fmt(byLevel(40, 285, sheet.level))} (level) + ${fmt(0.35 * sheet.total.ap)} (35% AP)`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['W', 'E', 'Q', 'R', 'AA'],
  defaultPriority: ['R', 'W', 'Q', 'E', 'AA'],
  abilities: {
    Q: {
      slot: 'Q',
      name: 'Subject: Disaster',
      icon: kitIcon('Hwei', 'Q'),
      forms: forms('Q', ['QQ', 'QW', 'QE']),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: (_rank, _sheet, sim) => Q_CAST[qSpell(sim)],
      analytic: {
        damage: (rank, ctx) => {
          const s = ctx.sheet;
          switch (optQ(ctx)) {
            case 'QW': {
              const missing = ctx.opt<boolean>('qwIsolated') ? Math.max(0, 1 - ctx.targetHp) : 0;
              return [{ source: 'Q · Severing Bolt', magic: qwDamage(rank, s, missing) }];
            }
            case 'QE': {
              const ticks = Math.round(Math.min(QE_LAVA, ctx.opt<number>('lavaTime')) / LAVA_TICK);
              return [
                { source: 'Q · Molten Fissure', magic: qeDamage(rank, s) },
                { source: 'Q · Molten Fissure (lava)', magic: ticks * qeLavaDps(rank, s) * LAVA_TICK },
              ];
            }
            default:
              return [{ source: 'Q · Devastating Fire', magic: qqDamage(rank, s, ctx.target.maxHealth) }];
          }
        },
        aoe: true,
        lockout: (_rank, ctx) => Q_CAST[optQ(ctx)],
      },
      cast: castQ,
      describe(rank, sheet, target) {
        return [
          `QQ: ${fmt(qqDamage(rank, sheet, target.maxHealth))} magic · QE: ${fmt(qeDamage(rank, sheet))} + ${fmt(qeLavaDps(rank, sheet))}/s lava`,
          `QW: ${fmt(qwDamage(rank, sheet, 0))} magic, up to ${fmt(qwDamage(rank, sheet, 1))} on a lone target near death`,
        ];
      },
    },
    W: {
      slot: 'W',
      name: 'Subject: Serenity',
      icon: kitIcon('Hwei', 'W'),
      forms: forms('W', ['WE', 'WW', 'WQ']),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: (_rank, _sheet, sim) => W_CAST[wSpell(sim)],
      analytic: {
        damage: () => ({}),
        hits: 0,
        lockout: (_rank, ctx) => W_CAST[optW(ctx)],
        restore: (rank, ctx) => {
          if (optW(ctx) !== 'WW') return [];
          const amount = rankValue(WW_SHIELD, rank) + 0.6 * ctx.sheet.total.ap;
          return [{ type: 'shield', amount, inEhp: true }, { type: 'shield', amount, ally: true }];
        },
      },
      // Stirring Lights for damage, Pool of Reflection for its shields; Fleeting Current is movement.
      canCast: (sim) => wSpell(sim) !== 'WQ',
      cast(sim, rank) {
        newCast(sim);
        if (wSpell(sim) === 'WW') {
          const amount = rankValue(WW_SHIELD, rank) + 0.6 * sim.sheet.total.ap;
          shield(sim, 'Hwei', 'W', 'W · Pool of Reflection', amount, { inEhp: true });
          shield(sim, 'Hwei', 'W', 'W · Pool of Reflection', amount, { ally: true });
        }
        if (wSpell(sim) !== 'WE') return;
        const st = sim.state(hweiState);
        st.lightsLeft = WE_CHARGES;
        st.lightsUntil = sim.t + WE_DURATION;
        st.lightsRank = rank;
      },
      describe(rank, sheet) {
        return [
          `WE: next ${WE_CHARGES} attacks or ability hits deal +${fmt(weDamage(rank, sheet))} magic`,
          `WW: ${fmt((rankValue(WW_SHIELD, rank) + 0.6 * sheet.total.ap) / 2)}–${fmt(rankValue(WW_SHIELD, rank) + 0.6 * sheet.total.ap)} shield`,
        ];
      },
    },
    E: {
      slot: 'E',
      name: 'Subject: Torment',
      icon: kitIcon('Hwei', 'E'),
      forms: forms('E', ['EQ', 'EW', 'EE']),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: (_rank, _sheet, sim) => E_CAST[eSpell(sim)],
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }),
        cc: 1,
        immobilize: 1,
        lockout: (_rank, ctx) => E_CAST[optE(ctx)],
      },
      cast: castE,
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(eDamage(rank, sheet))}`,
          `EQ fear ${fmt(rankValue(EQ_FEAR, rank), 2)} s · EW root ${fmt(rankValue(EW_ROOT, rank), 1)} s · EE slow`,
        ];
      },
    },
    R: {
      slot: 'R',
      name: 'Spiraling Despair',
      icon: kitIcon('Hwei', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0.25,
      analytic: {
        damage: (rank, ctx) => [
          { source: 'R · Spiraling Despair (aura)', magic: rDps(rank, ctx.sheet) * R_DURATION },
          { source: 'R · Spiraling Despair', magic: rDamage(rank, ctx.sheet) },
        ],
        aoe: true,
        hits: R_DURATION / LAVA_TICK + 1,
        cc: 1,
      },
      cast: castR,
      describe(rank, sheet) {
        const aura = rDps(rank, sheet) * R_DURATION;
        return [`Aura: ${fmt(aura)} magic over 3 s, then ${fmt(rDamage(rank, sheet))} magic explosion (${fmt(aura + rDamage(rank, sheet))} total)`];
      },
    },
  },
};
