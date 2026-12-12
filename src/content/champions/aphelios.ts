/**
 * Aphelios — values from CommunityDragon game data (reference/kits/Aphelios.json, 16.24),
 * mechanics from the League Wiki (Template:Data_Aphelios/*).
 *
 * Model
 * - Weapons: a main-hand and an off-hand weapon (options; default the game-start pair Calibrum /
 *   Severum). The main hand decides the basic attack's effect, the Q ability and R's bonus
 *   effect; the off-hand weapon is what Onslaught, Duskwave and Sentry fire, so its effect
 *   (Gravitum slow, Calibrum mark, Crescendum chakrams) is applied by those hits.
 * - W (Phase) swaps the two. Each weapon keeps its own Q cooldown (saved as absolute ready times
 *   on swap, as Jayce's forms do). In the rotation, Phase is only used when the main-hand Q is on
 *   cooldown and the off-hand one is ready (how Aphelios players weave both abilities).
 * - Moonlight (ammo) is optional: off, the chosen pair stays for the whole fight (the useful
 *   view for comparing builds per pair; an emptied Crescendum still drops its chakrams); on,
 *   each weapon has 50 Moonlight (1 per attack, 10 per Q) and an empty main hand is replaced by
 *   the next weapon of the queue (fixed order).
 * - Skill points: Aphelios ranks stats instead of abilities. In game the Q/W/E rank-up hotkeys
 *   are +AD / +attack speed / +lethality, so the Q/W/E ranks here (1–6) are those stat points;
 *   the weapon abilities scale with champion level (game data `levelBreakpoints` at levels
 *   1/3/5/7/9/11/13), and R ranks up by itself at 6/11/16.
 */
import { critFactor } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, totalCritDamage, type AnalyticContext, type AnalyticWindow, type AnalyticPart } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon } from './shared';

const ID = 'kit:Aphelios';

export type Weapon = 'calibrum' | 'severum' | 'gravitum' | 'infernum' | 'crescendum';
/** Game-start queue order (Calibrum main, Severum off-hand, then the reserve). */
const ORDER: Weapon[] = ['calibrum', 'severum', 'gravitum', 'infernum', 'crescendum'];
const NAMES: Record<Weapon, string> = {
  calibrum: 'Calibrum',
  severum: 'Severum',
  gravitum: 'Gravitum',
  infernum: 'Infernum',
  crescendum: 'Crescendum',
};
const Q_NAMES: Record<Weapon, string> = {
  calibrum: 'Moonshot',
  severum: 'Onslaught',
  gravitum: 'Binding Eclipse',
  infernum: 'Duskwave',
  crescendum: 'Sentry',
};

// Weapon Master: per skill point (ApheliosP ADPerRank / ASPerRank / "APPerRank" = lethality)
const AD_PER_POINT = 4;
const AS_PER_POINT = 9; // percent
const LETHALITY_PER_POINT = 4.5;

const MOONLIGHT = 50;
const Q_MOONLIGHT = 10;
const ASSEMBLY = 1; // new weapon assembles over 1 s (no Phase)
const ASSEMBLY_Q_CD = 1.5;

const MARK = 'aphelios.calibrumMark';
const MARK_DURATION = 4.5;
const GRAV = 'aphelios.gravitum';
const GRAV_DURATION = 2.5;
const INFERNUM_MULT = 1.1; // InfernumDamageMultiplier
const CHAKRAM_DURATION = 5;
const CHAKRAM_MAX = 20;
const ONSLAUGHT_DURATION = 1.75;
const ONSLAUGHT_ON_HIT = 0.25; // on-hit effectiveness
const SENTRY_ARM = 0.35;
const R_ATTACK_DELAY = 0.3;

const R_BASE = [125, 175, 225];
const R_CD = [120, 110, 100];
const R_CALIBRUM_MARK = [50, 80, 110];
const R_INFERNUM = [50, 100, 150];
const R_CRESCENDUM_CHAKRAMS = 6; // 5 bonus + 1 for the target
const R_GRAVITUM_ROOT = 1.35;
const R_CRIT_MOD = 0.3; // CritDamageMod

/** Index of the level breakpoint (levels 1/3/5/7/9/11/13 → 0..6). */
export const tier = (level: number) => Math.min(6, Math.floor((Math.max(1, level) - 1) / 2));
const bAd = (s: StatSheet) => bonus(s, 'ad');

// Moonshot: "80–170 (+42–60% bonus AD) (+100% AP) physical damage to the first enemy hit."
export const moonshotDamage = (s: StatSheet) => 80 + 15 * tier(s.level) + (0.42 + 0.03 * tier(s.level)) * bAd(s) + s.total.ap;
// Binding Eclipse: "50–140 (+32–50% bonus AD) (+70% AP) magic damage and root for 1 s."
export const eclipseDamage = (s: StatSheet) => 50 + 15 * tier(s.level) + (0.32 + 0.03 * tier(s.level)) * bAd(s) + 0.7 * s.total.ap;
// Duskwave: "20–110 (+15–21% bonus AD) (+70% AP) physical damage, then an off-hand attack (100% AD)."
export const duskwaveDamage = (s: StatSheet) => 20 + 15 * tier(s.level) + (0.15 + 0.01 * tier(s.level)) * bAd(s) + 0.7 * s.total.ap;
// Sentry: "35–125 (+34–52% bonus AD) (+50% AP) physical damage per hit, can crit, Aphelios' attack speed."
export const sentryDamage = (s: StatSheet) => 35 + 15 * tier(s.level) + (0.34 + 0.03 * tier(s.level)) * bAd(s) + 0.5 * s.total.ap;
// Onslaught: "up to 6 (+2 per 100% bonus AS) attacks alternating Severum / off-hand, each 20–41% AD."
// Game data: TotalDamage uses 0.19 per attack for the tooltip; the per-attack value is 0.2 (+0.035).
export const onslaughtRatio = (level: number) => 0.2 + 0.035 * tier(level);
export const onslaughtHits = (s: StatSheet) => Math.floor(6 * (1 + (1 / 3) * Math.max(0, s.total.attackSpeed) / 100));

/** Calibrum mark: 15 (+15% bonus AD) bonus physical damage when consumed. */
export const markDamage = (s: StatSheet) => 15 + 0.15 * bAd(s);

/** Crescendum: each chakram adds 16% AD, 1.5% less for each further one, at least 5%. */
export function chakramBonus(n: number) {
  let total = 0;
  for (let i = 0; i < Math.min(n, CHAKRAM_MAX); i++) total += Math.max(0.05, 0.16 - 0.015 * i);
  return total;
}

const Q_CD: Record<Weapon, { base: number; perTier: number }> = {
  calibrum: { base: 10, perTier: 0.333 },
  severum: { base: 10, perTier: 0.333 },
  gravitum: { base: 12, perTier: 0.333 },
  infernum: { base: 8, perTier: 0.5 },
  crescendum: { base: 9, perTier: 0.5 },
};
const qCooldown = (w: Weapon, level: number) => Q_CD[w].base - Q_CD[w].perTier * tier(level);
// Cast times from game data (the wiki lists Moonshot 0.4 s, Binding Eclipse 0.3 s).
const Q_CAST: Record<Weapon, number> = { calibrum: 0.35, severum: 0, gravitum: 0.25, infernum: 0.4, crescendum: 0.25 };

/** Main / off-hand from the options (the off-hand falls back to the next weapon if both match). */
function startingPair(main: string, off: string): [Weapon, Weapon] {
  const m = (ORDER.includes(main as Weapon) ? main : 'calibrum') as Weapon;
  let o = (ORDER.includes(off as Weapon) ? off : 'severum') as Weapon;
  if (o === m) o = ORDER[(ORDER.indexOf(m) + 1) % ORDER.length];
  return [m, o];
}

const aphState = simState((sim) => {
  const [main, off] = startingPair(sim.opt<string>(ID, 'mainWeapon'), sim.opt<string>(ID, 'offWeapon'));
  return {
    main,
    off,
    queue: ORDER.filter((w) => w !== main && w !== off),
    ammo: { calibrum: MOONLIGHT, severum: MOONLIGHT, gravitum: MOONLIGHT, infernum: MOONLIGHT, crescendum: MOONLIGHT } as Record<Weapon, number>,
    /** Absolute time each weapon's Q is ready (the inactive ones keep ticking). */
    qReadyAt: { calibrum: 0, severum: 0, gravitum: 0, infernum: 0, crescendum: 0 } as Record<Weapon, number>,
    /** Extra damage of the current Calibrum mark (Moonlight Vigil's empowered mark). */
    markBonus: 0,
    /** Root duration of the next Binding Eclipse (1.35 s after a Gravitum Moonlight Vigil). */
    gravRoot: 1,
    chakrams: 0,
    chakramUntil: -1,
    onslaughtUntil: -1,
    assemblingUntil: -1,
  };
});
type AphState = ReturnType<typeof aphState.init>;

const chakramsNow = (sim: SimApi, st: AphState) => (sim.t <= st.chakramUntil ? st.chakrams : 0);
function gainChakrams(sim: SimApi, st: AphState, n: number) {
  st.chakrams = Math.min(CHAKRAM_MAX, chakramsNow(sim, st) + n);
  st.chakramUntil = sim.t + CHAKRAM_DURATION;
}

function mark(sim: SimApi, st: AphState, extra = 0) {
  sim.target.setStacks(MARK, 1, MARK_DURATION);
  st.markBonus = extra;
}
function applyGravitum(sim: SimApi) {
  sim.target.setStacks(GRAV, 1, GRAV_DURATION);
  sim.applyCC('slow', GRAV_DURATION);
}

/** Effect of an off-hand weapon hit fired by an ability (Onslaught, Duskwave, Sentry). */
function offhandEffect(sim: SimApi, st: AphState, w: Weapon, chakrams: boolean) {
  if (w === 'calibrum') mark(sim, st);
  else if (w === 'gravitum') applyGravitum(sim);
  else if (w === 'crescendum' && chakrams) gainChakrams(sim, st, 1);
}

/** Move to a new main / off-hand pair, keeping each weapon's own Q cooldown. */
function equip(sim: SimApi, st: AphState, main: Weapon, off: Weapon) {
  st.qReadyAt[st.main] = sim.t + sim.cooldownRemaining('Q');
  st.main = main;
  st.off = off;
  sim.setCooldownRemaining('Q', st.qReadyAt[main] - sim.t);
}

/**
 * Spend Moonlight from the main hand. Tracked: an empty weapon goes to the back of the queue.
 * Untracked: the weapon is refilled in place, but an emptied Crescendum still loses its
 * chakrams (otherwise they would stack to 20 and never expire in a long rotation).
 */
function spend(sim: SimApi, st: AphState, n: number) {
  st.ammo[st.main] -= n;
  if (st.ammo[st.main] > 0) return;
  const empty = st.main;
  if (empty === 'crescendum') st.chakrams = 0;
  if (!sim.opt<boolean>(ID, 'trackAmmo')) {
    st.ammo[empty] = MOONLIGHT;
    return;
  }
  st.queue.push(empty);
  const next = st.queue.shift()!;
  st.ammo[next] = MOONLIGHT;
  st.qReadyAt[next] = Math.max(st.qReadyAt[next], sim.t + ASSEMBLY_Q_CD);
  equip(sim, st, next, st.off);
  st.assemblingUntil = sim.t + ASSEMBLY;
}

const qReady = (sim: SimApi, st: AphState, w: Weapon) =>
  st.qReadyAt[w] <= sim.t + 1e-9 && (w !== 'gravitum' || sim.target.getStacks(GRAV) > 0);

/** The weapons in play: both when Phase swaps between them (each Q at its own cooldown), else the main hand. */
function weapons(ctx: AnalyticContext, w: AnalyticWindow): Weapon[] {
  const [main, off] = startingPair(ctx.opt<string>('mainWeapon'), ctx.opt<string>('offWeapon'));
  return w.used.has('W') ? [main, off] : [main];
}
const qHasted = (ctx: AnalyticContext, wp: Weapon) =>
  (qCooldown(wp, ctx.level) * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste);
/** Each weapon's share of Q casts (by its cast rate). */
function qShares(ctx: AnalyticContext, w: AnalyticWindow): [Weapon, number][] {
  const ws = weapons(ctx, w);
  const rates = ws.map((wp) => 1 / qHasted(ctx, wp));
  const sum = rates.reduce((a, b) => a + b, 0);
  return ws.map((wp, i) => [wp, rates[i] / sum]);
}
/** One Q of a weapon (its off hand is the other weapon in play). */
function qOf(ctx: AnalyticContext, wp: Weapon, off: Weapon): AnalyticPart[] {
  const s = ctx.sheet;
  switch (wp) {
    case 'calibrum':
      return [{ source: 'Q · Moonshot', physical: moonshotDamage(s) }, { source: 'Calibrum · mark', physical: markDamage(s), onHit: true }];
    case 'gravitum':
      return [{ source: 'Q · Binding Eclipse', magic: eclipseDamage(s) }];
    case 'infernum':
      return [
        { source: 'Q · Duskwave', physical: duskwaveDamage(s), aoe: true },
        { source: `Q · Duskwave (${NAMES[off]})`, physical: s.total.ad * critFactor(s), basic: true, onHit: true },
      ];
    case 'crescendum': {
      const n = Math.ceil(Math.max(0, ctx.opt<number>('sentryTime')) * attacksPerSecond(s) - 1e-9);
      return [{ source: `Q · Sentry (${NAMES[off]})`, physical: n * sentryDamage(s) * critFactor(s) }];
    }
    case 'severum': {
      const n = onslaughtHits(s);
      const parts: AnalyticPart[] = [{ source: 'Q · Onslaught', physical: n * onslaughtRatio(ctx.level) * s.total.ad * critFactor(s) }];
      if (off === 'calibrum') parts.push({ source: 'Calibrum · mark', physical: markDamage(s), onHit: true });
      return parts;
    }
  }
}
/** The main hand when the ultimate is cast, with its share: a combo's Phase presses swap it; a DPS rotation using Phase has each half the time. */
function rMains(ctx: AnalyticContext, w: AnalyticWindow): [Weapon, number][] {
  const [main, off] = startingPair(ctx.opt<string>('mainWeapon'), ctx.opt<string>('offWeapon'));
  if (!w.used.has('W')) return [[main, 1]];
  if (w.fresh) return [[Math.round(w.castsBySlot.W ?? 0) % 2 === 1 ? off : main, 1]];
  return [[main, 0.5], [off, 0.5]];
}
const qLockout = (wp: Weapon) => (wp === 'severum' ? ONSLAUGHT_DURATION : wp === 'infernum' ? Q_CAST.infernum + 0.25 : Q_CAST[wp]);

const effect: Effect = {
  id: ID,
  name: 'Aphelios',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      // Attacks split between the weapons in play: Infernum's are 10% stronger.
      const ws = weapons(ctx, w);
      const share = ws.filter((wp) => wp === 'infernum').length / ws.length;
      return [{ source: 'Infernum', physical: w.autos * share * (INFERNUM_MULT - 1) * ctx.sheet.total.ad * critFactor(ctx.sheet), basic: true }];
    },
  },
  options: [
    {
      id: 'mainWeapon',
      label: 'Main-hand weapon at the start',
      type: 'select',
      default: 'calibrum',
      choices: ORDER.map((w) => ({ value: w, label: `${NAMES[w]} (Q: ${Q_NAMES[w]})` })),
      affects: ['damage'],
    },
    {
      id: 'offWeapon',
      label: 'Off-hand weapon at the start',
      type: 'select',
      default: 'severum',
      choices: ORDER.map((w) => ({ value: w, label: NAMES[w] })),
      affects: ['damage'],
      help: 'Fired by Onslaught, Duskwave and Sentry; Phase (W) swaps it with the main hand. If it matches the main hand, the next weapon in the queue is used.',
    },
    {
      id: 'trackAmmo',
      label: 'Track Moonlight ammo (empty weapons rotate out)',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'Off: the chosen weapons stay all fight. On: 50 Moonlight per weapon (1 per attack, 10 per Q); an empty main hand is replaced by the next weapon of the queue.',
    },
    {
      id: 'sentryTime',
      label: 'Seconds the Sentry shoots the target',
      type: 'number',
      default: 3,
      min: 0,
      max: 4,
      step: 0.5,
      affects: ['damage'],
      help: 'The sentry shoots for up to 4 s once an enemy is in range.',
    },
  ],
  notes: [
    'Calibrum mark attacks keep the main hand’s effects (in game they fire the off-hand weapon).',
    'Sentry hits with an off-hand Crescendum don’t grant chakrams.',
  ],
  modifiers: (ctx) => [
    { stat: 'ad', op: 'add', value: AD_PER_POINT * ctx.rank('Q'), kind: 'kit', source: 'Weapon Master (AD)' },
    { stat: 'attackSpeed', op: 'add', value: AS_PER_POINT * ctx.rank('W'), kind: 'kit', source: 'Weapon Master (attack speed)' },
    { stat: 'lethality', op: 'add', value: LETHALITY_PER_POINT * ctx.rank('E'), kind: 'kit', source: 'Weapon Master (lethality)' },
  ],
  hooks: {
    onAttack(sim, h) {
      if (!h.basic) return; // ability attacks (sim.strike) apply their own weapon effects
      const st = sim.state(aphState);
      if (sim.target.getStacks(MARK) > 0) {
        h.addOnHit({ source: 'Calibrum · mark', effectId: ID, type: 'physical', raw: markDamage(sim.sheet) + st.markBonus, tags: ['onHit'], slot: 'P' });
        sim.target.clearStacks(MARK);
        st.markBonus = 0;
      }
      switch (st.main) {
        case 'gravitum':
          applyGravitum(sim);
          break;
        case 'infernum':
          h.basic.multiplier *= INFERNUM_MULT;
          break;
        case 'crescendum': {
          const n = chakramsNow(sim, st);
          if (n > 0) {
            h.basic.multiplier += chakramBonus(n); // part of the attack: affected by crits
            st.chakramUntil = sim.t + CHAKRAM_DURATION;
          }
          break;
        }
      }
      spend(sim, st, 1);
    },
  },
};

/** An attack fired by an ability: on-hit effects apply, on-attack effects don't. */
function abilityAttack(sim: SimApi, source: string, slot: string, raw: number, tags: ('basic' | 'ability')[], onHitScale = 1) {
  sim.strike({ source, effectId: ID, type: 'physical', raw, tags, slot }, { isAttack: false, onHitScale });
}

function castQ(sim: SimApi) {
  const st = sim.state(aphState);
  const w = st.main;
  const off = st.off;
  const s = sim.sheet;
  switch (w) {
    case 'calibrum':
      sim.schedule(Q_CAST.calibrum, () => {
        sim.deal(hit(ID, 'Q', 'Q · Moonshot', 'physical', moonshotDamage(sim.sheet)));
        mark(sim, st);
      });
      break;
    case 'gravitum':
      sim.schedule(Q_CAST.gravitum, () => {
        sim.deal(hit(ID, 'Q', 'Q · Binding Eclipse', 'magic', eclipseDamage(sim.sheet)));
        sim.target.clearStacks(GRAV);
        sim.applyCC('root', st.gravRoot);
        st.gravRoot = 1;
      });
      break;
    case 'infernum':
      sim.schedule(Q_CAST.infernum, () => {
        sim.deal(hit(ID, 'Q', 'Q · Duskwave', 'physical', duskwaveDamage(sim.sheet), ['ability', 'aoe']));
        sim.schedule(0.25, () => {
          abilityAttack(sim, `Q · Duskwave (${NAMES[off]})`, 'Q', sim.sheet.total.ad * sim.critMultiplier(), ['basic']);
          offhandEffect(sim, st, off, true);
        });
      });
      sim.blockAttacks(Q_CAST.infernum + 0.25);
      break;
    case 'crescendum': {
      const time = sim.opt<number>(ID, 'sentryTime');
      const aps = attacksPerSecond(s);
      const n = time > 0 ? Math.ceil(time * aps - 1e-9) : 0;
      for (let i = 0; i < n; i++)
        sim.schedule(Q_CAST.crescendum + SENTRY_ARM + i / aps, () => {
          sim.deal(hit(ID, 'Q', `Q · Sentry (${NAMES[off]})`, 'physical', sentryDamage(sim.sheet) * sim.critMultiplier()));
          offhandEffect(sim, st, off, false);
        });
      break;
    }
    case 'severum': {
      const n = onslaughtHits(s);
      st.onslaughtUntil = sim.t + ONSLAUGHT_DURATION;
      sim.blockAttacks(ONSLAUGHT_DURATION);
      // Starts with the off-hand weapon, then alternates.
      for (let i = 0; i < n; i++) {
        const weapon = i % 2 === 0 ? off : 'severum';
        sim.schedule(((i + 0.5) * ONSLAUGHT_DURATION) / n, () => {
          const raw = onslaughtRatio(sim.level) * sim.sheet.total.ad * sim.critMultiplier();
          abilityAttack(sim, 'Q · Onslaught', 'Q', raw, ['ability'], ONSLAUGHT_ON_HIT);
          if (weapon !== 'severum') offhandEffect(sim, st, weapon, true);
        });
      }
      // Cooldown starts when the onslaught ends ("post-effect").
      sim.schedule(ONSLAUGHT_DURATION, () => {
        const base = qCooldown('severum', sim.level);
        if (st.main === 'severum') sim.setCooldown('Q', base);
        else st.qReadyAt.severum = sim.t + (base * 100) / (100 + sim.sheet.total.abilityHaste + sim.sheet.total.basicAbilityHaste);
      });
      break;
    }
  }
  spend(sim, st, Q_MOONLIGHT);
}

function castR(sim: SimApi, rank: number) {
  const st = sim.state(aphState);
  const w = st.main;
  sim.schedule(0.5, () => {
    if (!sim.target.targetable) return;
    const s = sim.sheet;
    sim.deal(hit(ID, 'R', 'R · Moonlight Vigil', 'physical', rankValue(R_BASE, rank) + 0.2 * bAd(s) + s.total.ap, ['ability', 'aoe']));
    if (w === 'severum') heal(sim, 'Aphelios', 'R', 'R · Moonlight Vigil', [250, 350, 450][rank - 1]);
    if (w === 'infernum')
      sim.deal(hit(ID, 'R', 'R · Moonlight Vigil (Infernum)', 'physical', rankValue(R_INFERNUM, rank) + 0.25 * bAd(s), ['ability', 'aoe']));
    sim.schedule(R_ATTACK_DELAY, () => {
      const s2 = sim.sheet;
      // Crits deal 1 + 30% of the usual crit bonus (game data CritDamageModCalc).
      const critDamage = 1 + R_CRIT_MOD * (totalCritDamage(s2) - 1);
      const mult = w === 'infernum' ? INFERNUM_MULT : 1;
      abilityAttack(sim, `R · ${NAMES[w]} attack`, 'R', s2.total.ad * mult * sim.critMultiplier(critDamage), ['basic']);
      if (w === 'calibrum') mark(sim, st, rankValue(R_CALIBRUM_MARK, rank));
      else if (w === 'gravitum') {
        applyGravitum(sim);
        st.gravRoot = R_GRAVITUM_ROOT;
      } else if (w === 'crescendum') gainChakrams(sim, st, R_CRESCENDUM_CHAKRAMS);
    });
  });
}

const qLine = (s: StatSheet) => [
  `Moonshot ${fmt(moonshotDamage(s))} · Binding Eclipse ${fmt(eclipseDamage(s))} magic · Duskwave ${fmt(duskwaveDamage(s))} + off-hand attack`,
  `Onslaught ${onslaughtHits(s)} × ${fmt(onslaughtRatio(s.level) * s.total.ad)} · Sentry ${fmt(sentryDamage(s))} per hit`,
];

export const aphelios: ChampionKit = {
  key: 'Aphelios',
  // No ability points: Q/W/E ranks are the stat points; R ranks up by itself at 6/11/16.
  ranks: { freeUlt: true, fastBasicRanks: true },
  effect,
  passive: {
    name: 'The Hitman and the Seer',
    icon: kitIcon('Aphelios', 'P'),
    describe(sheet) {
      return [
        'Main hand: basic attack, Q and R effect. Off-hand: fired by Onslaught, Duskwave and Sentry.',
        `Calibrum mark: +${fmt(markDamage(sheet))} physical on the next attack`,
        `Crescendum: +${fmt(chakramBonus(1) * 100)}% AD with 1 chakram, +${fmt(chakramBonus(6) * 100)}% with 6, +${fmt(chakramBonus(20) * 100)}% with 20`,
      ];
    },
  },
  // Stat points: AD (Q) → attack speed (W) → lethality (E).
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['AA', 'Q', 'AA', 'W', 'Q', 'AA', 'R', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'AA'],
  abilities: {
    // Weapons of the Faithful: the main-hand weapon's ability (see the Q_* damage functions).
    Q: {
      slot: 'Q',
      name: 'Weapon ability (rank: +AD points)',
      icon: kitIcon('Aphelios', 'Q'),
      forms: ORDER.map((w) => ({ name: Q_NAMES[w], icon: kitIcon('Aphelios', 'Q') })),
      maxRank: 6,
      targetsEnemy: true,
      cooldown: (_rank, sheet, sim) => qCooldown(sim ? sim.state(aphState).main : 'calibrum', sheet?.level ?? 1),
      lockout: (_rank, _sheet, sim) => Q_CAST[sim ? sim.state(aphState).main : 'calibrum'],
      analytic: {
        damage: (_rank, ctx, w) => {
          const ws = weapons(ctx, w);
          const out: AnalyticPart[] = [];
          for (const [wp, share] of qShares(ctx, w)) {
            const off = ws.find((x) => x !== wp) ?? startingPair(ctx.opt<string>('mainWeapon'), ctx.opt<string>('offWeapon'))[1];
            for (const p of qOf(ctx, wp, off)) out.push({ ...p, physical: (p.physical ?? 0) * share, magic: (p.magic ?? 0) * share });
          }
          return out;
        },
        attacks: (_rank, ctx) => {
          const main = startingPair(ctx.opt<string>('mainWeapon'), ctx.opt<string>('offWeapon'))[0];
          return main === 'severum' ? onslaughtHits(ctx.sheet) : main === 'infernum' ? 1 : 0;
        },
        onHitScale: (_rank, ctx) => (startingPair(ctx.opt<string>('mainWeapon'), ctx.opt<string>('offWeapon'))[0] === 'severum' ? ONSLAUGHT_ON_HIT : 1),
        attackSpacing: (_rank, ctx) => ONSLAUGHT_DURATION / Math.max(1, onslaughtHits(ctx.sheet)),
        cc: 1,
        // Both weapons' Qs: the time between casts is 1 / (sum of their rates).
        period: (_rank, ctx) => {
          const [main, off] = startingPair(ctx.opt<string>('mainWeapon'), ctx.opt<string>('offWeapon'));
          return 1 / (1 / qHasted(ctx, main) + 1 / qHasted(ctx, off));
        },
        lockout: (_rank, ctx) => {
          const [main, off] = startingPair(ctx.opt<string>('mainWeapon'), ctx.opt<string>('offWeapon'));
          const a = 1 / qHasted(ctx, main);
          const b = 1 / qHasted(ctx, off);
          return (a * qLockout(main) + b * qLockout(off)) / (a + b);
        },
      },
      canCast(sim) {
        const st = sim.state(aphState);
        return sim.t >= st.onslaughtUntil && (st.main !== 'gravitum' || sim.target.getStacks(GRAV) > 0);
      },
      cast: (sim) => castQ(sim),
      describe(rank, sheet) {
        return [`Skill points: +${fmt(AD_PER_POINT * rank)} bonus AD`, ...qLine(sheet)];
      },
    },
    // Phase: "switches between main and off-hand weapon." Static 0.8 s cooldown, not an ability cast.
    W: {
      slot: 'W',
      name: 'Phase (rank: +attack speed points)',
      icon: kitIcon('Aphelios', 'W'),
      maxRank: 6,
      targetsEnemy: false,
      noHaste: true,
      isCast: false,
      cooldown: () => 0.8,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0, period: () => Infinity },
      canCast(sim) {
        const st = sim.state(aphState);
        if (sim.t < st.onslaughtUntil || sim.t < st.assemblingUntil) return false;
        return sim.cooldownRemaining('Q') > 0 && qReady(sim, st, st.off);
      },
      cast(sim) {
        const st = sim.state(aphState);
        equip(sim, st, st.off, st.main);
      },
      describe(rank) {
        return [
          `Skill points: +${fmt(AS_PER_POINT * rank)}% bonus attack speed`,
          'Swaps weapons; used when the main-hand Q is on cooldown and the off-hand Q is ready.',
        ];
      },
    },
    // Weapon Queue System: shows the next weapon; no effect.
    E: {
      slot: 'E',
      name: 'Weapon Queue (rank: +lethality points)',
      icon: kitIcon('Aphelios', 'E'),
      maxRank: 6,
      targetsEnemy: false,
      cooldown: () => 0,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank) {
        return [`Skill points: +${fmt(LETHALITY_PER_POINT * rank, 1)} lethality`];
      },
    },
    // Moonlight Vigil: "125–225 (+20% bonus AD) (+100% AP) physical damage, then after 0.3 s a
    // main-weapon attack (100% AD, on-hit, crits for reduced damage) on each target.
    // Calibrum: empowered mark +50–110. Gravitum: 99% slow, Binding Eclipse roots 1.35 s.
    // Infernum: +50–150 (+25% bonus AD) blast, 110% AD attack. Crescendum: 6 chakrams."
    R: {
      slot: 'R',
      name: 'Moonlight Vigil',
      icon: kitIcon('Aphelios', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0.5, // game data cast time (wiki: 0.6)
      canCast: (sim) => sim.t >= sim.state(aphState).onslaughtUntil,
      analytic: {
        damage: (rank, ctx, w) => {
          const s = ctx.sheet;
          const crit = 1 + Math.min(1, s.total.critChance / 100) * R_CRIT_MOD * (totalCritDamage(s) - 1);
          const parts: AnalyticPart[] = [{ source: 'R · Moonlight Vigil', physical: rankValue(R_BASE, rank) + 0.2 * bAd(s) + s.total.ap, aoe: true }];
          for (const [main, k] of rMains(ctx, w)) {
            parts.push({ source: `R · ${NAMES[main]} attack`, physical: k * s.total.ad * (main === 'infernum' ? INFERNUM_MULT : 1) * crit, basic: true, onHit: true });
            if (main === 'infernum') parts.push({ source: 'R · Moonlight Vigil (Infernum)', physical: k * (rankValue(R_INFERNUM, rank) + 0.25 * bAd(s)), aoe: true });
            if (main === 'calibrum') parts.push({ source: 'Calibrum · mark', physical: k * (markDamage(s) + rankValue(R_CALIBRUM_MARK, rank)), onHit: true });
          }
          return parts;
        },
        attacks: 1,
        restore: (rank, ctx, w) => {
          const k = rMains(ctx, w).find(([wp]) => wp === 'severum')?.[1] ?? 0;
          return k > 0 ? [{ type: 'heal', amount: k * [250, 350, 450][rank - 1] }] : [];
        },
      },
      cast: (sim, rank) => castR(sim, rank),
      describe(rank, sheet) {
        return [
          `Blast: ${fmt(rankValue(R_BASE, rank) + 0.2 * bAd(sheet) + sheet.total.ap)} physical, then a ${fmt(sheet.total.ad)} main-weapon attack`,
          `Calibrum mark +${rankValue(R_CALIBRUM_MARK, rank)} · Infernum +${fmt(rankValue(R_INFERNUM, rank) + 0.25 * bAd(sheet))} · Crescendum +6 chakrams`,
        ];
      },
    },
  },
};
