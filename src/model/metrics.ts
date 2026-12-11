import { nearbyTotal, restoreTotals, type SimResult } from '../engine/sim';
import { STAT_LABELS } from '../engine/stats';
import { attacksPerSecond, STAT_KEYS, type StatKey } from '../engine/types';
import type { Evaluation, Want } from './evaluate';
import { compile, ExprError, isMonotone, parse, variablesOf } from './metricExpr';

/**
 * A metric is an expression over the metric variables: `combo`, `dps * ehp`,
 * `pow(combo, 0.6) * pow(ehp, 0.4)`, `sehp + 2 * allyHps`...
 */
export type MetricId = string;

interface MetricVar {
  id: string;
  label: string;
  short: string;
  digits: number;
  want: Want;
  get(e: Evaluation): number;
  /** Read from simulations (combo or DPS rotation): item hooks and actives matter. */
  sim: boolean;
  /** Read from eHP: defensive effects matter. */
  defense: boolean;
  /** Includes healing / shielding (life steal and omnivamp matter). */
  heal: boolean;
  /** Read from the combo, where faster casts aren't always better (see exactStats). */
  comboTiming: boolean;
  /** A stat-sheet value: the stats it reads (they become relevant for pruning). */
  stats?: StatKey[];
}

/** Heal / shield totals of a result, computed once per result (only metrics that read them pay). */
const totalsCache = new WeakMap<SimResult, ReturnType<typeof restoreTotals>>();
const totalsOf = (r: SimResult) => {
  let t = totalsCache.get(r);
  if (!t) totalsCache.set(r, (t = restoreTotals(r.breakdown)));
  return t;
};
/** Healing and shielding per second in the DPS rotation. */
const perSecond = (e: Evaluation) => {
  if (!e.dps) return { self: 0, ally: 0, sustain: 0 };
  const t = totalsOf(e.dps);
  const d = e.dps.duration || 1;
  return { self: (t.selfHeal + t.selfShield) / d, ally: (t.allyHeal + t.allyShield) / d, sustain: t.sustain / d };
};

export const METRIC_VARS: MetricVar[] = [
  { id: 'combo', label: 'Combo damage', short: 'Combo', digits: 0, want: { combo: true }, get: (e) => e.combo?.total ?? 0, sim: true, defense: false, heal: false, comboTiming: true },
  { id: 'dps', label: 'DPS', short: 'DPS', digits: 1, want: { dps: true }, get: (e) => e.dps?.dps ?? 0, sim: true, defense: false, heal: false, comboTiming: false },
  {
    id: 'teamCombo',
    label: 'Combo damage with nearby enemies',
    short: 'Team combo',
    digits: 0,
    want: { combo: true },
    get: (e) => (e.combo ? e.combo.total + nearbyTotal(e.combo.breakdown) : 0),
    sim: true,
    defense: false,
    heal: false,
    comboTiming: true,
  },
  {
    id: 'teamDps',
    label: 'DPS with nearby enemies',
    short: 'Team DPS',
    digits: 1,
    want: { dps: true },
    get: (e) => (e.dps ? e.dps.dps + nearbyTotal(e.dps.breakdown) / (e.dps.duration || 1) : 0),
    sim: true,
    defense: false,
    heal: false,
    comboTiming: false,
  },
  {
    // The DPS rotation from full mana until the next ability can't be paid for (180 s at most).
    id: 'oomDamage',
    label: 'Damage until out of mana',
    short: 'Until OOM',
    digits: 0,
    want: { oom: true },
    get: (e) => e.oom?.total ?? 0,
    sim: true,
    defense: false,
    heal: false,
    comboTiming: true,
  },
  {
    id: 'oomTime',
    label: 'Seconds until out of mana',
    short: 'OOM time',
    digits: 1,
    want: { oom: true },
    get: (e) => e.oom?.duration ?? 0,
    sim: true,
    defense: false,
    heal: false,
    comboTiming: true,
  },
  { id: 'ehp', label: 'eHP', short: 'eHP', digits: 0, want: { ehp: true }, get: (e) => e.ehp?.ehp ?? 0, sim: false, defense: true, heal: false, comboTiming: false },
  {
    // eHP with the health pool raised by your own healing and shielding over the fight length
    // (rotation rate × seconds): each restored point of health is worth eHP / pool.
    id: 'sehp',
    label: 'eHP+ (with sustain)',
    short: 'eHP+',
    digits: 0,
    want: { ehp: true, dps: true },
    get: (e) => {
      const h = e.ehp;
      if (!h) return 0;
      const pool = h.health * h.poolMultiplier + h.shield;
      return pool > 0 ? (h.ehp * (pool + perSecond(e).sustain * e.fightLength)) / pool : h.ehp;
    },
    sim: true,
    defense: true,
    heal: true,
    comboTiming: false,
  },
  { id: 'hps', label: 'Healing & shielding / s', short: 'HPS', digits: 1, want: { dps: true }, get: (e) => perSecond(e).self + perSecond(e).ally, sim: true, defense: false, heal: true, comboTiming: false },
  { id: 'selfHps', label: 'Self healing & shielding / s', short: 'Self HPS', digits: 1, want: { dps: true }, get: (e) => perSecond(e).self, sim: true, defense: false, heal: true, comboTiming: false },
  { id: 'allyHps', label: 'Ally healing & shielding / s', short: 'Ally HPS', digits: 1, want: { dps: true }, get: (e) => perSecond(e).ally, sim: true, defense: false, heal: true, comboTiming: false },
  {
    id: 'comboHeal',
    label: 'Healing & shielding in the combo',
    short: 'Combo heal',
    digits: 0,
    want: { combo: true },
    get: (e) => {
      if (!e.combo) return 0;
      const t = totalsOf(e.combo);
      return t.selfHeal + t.selfShield + t.allyHeal + t.allyShield;
    },
    sim: true,
    defense: false,
    heal: true,
    comboTiming: true,
  },
];
/**
 * Final movement speed: flat × (1 + bonus %), then the game's soft caps (above 415 and 490,
 * below 220).
 */
export function moveSpeedOf(flat: number, pct: number) {
  const raw = flat * (1 + pct / 100);
  if (raw > 490) return raw * 0.5 + 230;
  if (raw > 415) return raw * 0.8 + 83;
  if (raw < 220) return raw * 0.5 + 110;
  return raw;
}

const statVar = (id: string, label: string, digits: number, stats: StatKey[], get: MetricVar['get']): MetricVar => ({
  id, label, short: id, digits, want: {}, get, sim: false, defense: false, heal: false, comboTiming: false, stats,
});
/** Every stat on the sheet by its key (`ap`, `armor`, `mr`...), plus attack and move speed. */
const STAT_VARS: MetricVar[] = [
  ...STAT_KEYS.filter((k) => k !== 'attackSpeedCap' && k !== 'adaptiveForce').map((k) => statVar(k, STAT_LABELS[k], 1, [k], (e) => e.sheet.total[k])),
  statVar('aps', 'Attacks per second', 3, ['attackSpeed', 'attackSpeedCap'], (e) => attacksPerSecond(e.sheet)),
  statVar('ms', 'Movement speed', 0, ['moveSpeed', 'moveSpeedPct'], (e) => moveSpeedOf(e.sheet.total.moveSpeed, e.sheet.total.moveSpeedPct)),
];
METRIC_VARS.push(...STAT_VARS);
export const STAT_VAR_IDS = STAT_VARS.map((v) => v.id);

const VARS = new Map(METRIC_VARS.map((v) => [v.id, v]));
export const METRIC_VAR_IDS = METRIC_VARS.map((v) => v.id);
export const metricVar = (id: string) => VARS.get(id);

/** The values shown for every build (tiles, result columns). */
export const BASE_METRICS = ['combo', 'dps', 'ehp', 'sehp', 'hps'] as const;

/** Named metrics offered in the picker. */
export const PRESETS: { id: MetricId; label: string; short: string }[] = [
  { id: 'combo', label: 'Combo damage', short: 'Combo' },
  { id: 'dps', label: 'DPS', short: 'DPS' },
  { id: 'ehp', label: 'eHP', short: 'eHP' },
  { id: 'combo * ehp', label: 'Combo × eHP', short: 'Combo × eHP' },
  { id: 'dps * ehp', label: 'DPS × eHP', short: 'DPS × eHP' },
  { id: 'sehp', label: 'eHP+ (with sustain)', short: 'eHP+' },
  { id: 'hps', label: 'Healing & shielding / s', short: 'HPS' },
  { id: 'allyHps', label: 'Ally healing & shielding / s', short: 'Ally HPS' },
  { id: 'allyHps * ehp', label: 'Ally HPS × eHP', short: 'Ally HPS × eHP' },
  { id: 'oomDamage', label: 'Damage until out of mana', short: 'Until OOM' },
];

/** Metric ids from before metrics were expressions. */
export const LEGACY_METRICS: Record<string, MetricId> = { dpsEhp: 'dps * ehp', comboEhp: 'combo * ehp' };

export interface MetricDef {
  id: MetricId;
  label: string;
  short: string;
  want: Want;
  get(e: Evaluation): number;
  digits: number;
  /**
   * Which effect behaviors can influence the metric: sim hooks (damage), defense (eHP), both, or
   * neither (stats only: just the stat sheet).
   */
  kind: 'damage' | 'ehp' | 'both' | 'stats';
  /**
   * Stats the metric depends on, for dominance pruning. Must include every stat that
   * any modeled effect reads when computing this metric.
   */
  relevantStats: StatKey[];
  /**
   * Stats that must be *equal* (not just ≥) for one item to dominate another, because
   * more of them isn't always better. In a combo, faster cooldowns/attacks shorten the
   * combo and give time-based effects (immolate ticks) less time.
   */
  exactStats: StatKey[];
  /** Never decreases as any variable grows: dominance pruning stays exact. */
  monotone: boolean;
  vars: string[];
  /** Why the expression can't be used (the metric then reads 0). */
  error?: string;
}

/**
 * Stats any modeled effect can read, for every metric. Kits and items read far more than the
 * obvious ones (Malphite's armor, Rammus's MR, mana conversions, move speed for Dead Man's Plate
 * and Energized, AP/AD in shields), so pruning compares all of them except stats nothing reads.
 * A narrower list would make dominance pruning drop builds that can win.
 */
const IRRELEVANT: StatKey[] = ['healthRegen', 'lifeSteal', 'omnivamp', 'tenacity', 'goldPer10'];
const RELEVANT_STATS: StatKey[] = STAT_KEYS.filter((s) => !IRRELEVANT.includes(s));
const COMBO_EXACT: StatKey[] = ['abilityHaste', 'basicAbilityHaste', 'ultimateHaste', 'itemHaste', 'attackSpeed'];

/** `dps * ehp` → `DPS × eHP`. */
export const prettyMetric = (expr: string) =>
  expr
    .replace(/\s*\*\s*/g, ' × ')
    .replace(/\b[A-Za-z_]\w*\b/g, (w) => VARS.get(w)?.short ?? w)
    .replace(/\s+/g, ' ')
    .trim();

const cache = new Map<string, MetricDef>();

/** The compiled metric for an expression (cached). */
export function metricDef(id: MetricId): MetricDef {
  const key = LEGACY_METRICS[id] ?? id;
  let def = cache.get(key);
  if (def) return def;
  const preset = PRESETS.find((p) => p.id === key);
  try {
    const tree = parse(key, METRIC_VAR_IDS);
    // Variables compile to their own getters: `combo` is exactly the combo getter, `dps * ehp`
    // one multiplication. Only custom expressions get the finite-value guard.
    const fn = compile<Evaluation>(tree, (name) => VARS.get(name)!.get);
    const vars = [...variablesOf(tree)].map((v) => VARS.get(v)!);
    const want: Want = {};
    for (const v of vars) Object.assign(want, v.want);
    const sim = vars.some((v) => v.sim);
    const defense = vars.some((v) => v.defense);
    const single = vars.length === 1 && key.trim() === vars[0].id ? vars[0] : undefined;
    def = {
      id: key,
      label: preset?.label ?? single?.label ?? prettyMetric(key),
      short: preset?.short ?? single?.short ?? prettyMetric(key),
      want,
      get: preset
        ? fn
        : (e) => {
            const r = fn(e);
            return Number.isFinite(r) ? r : 0;
          },
      digits: single?.digits ?? (preset ? 0 : 1),
      kind: sim && defense ? 'both' : defense ? 'ehp' : sim ? 'damage' : 'stats',
      relevantStats: [
        ...new Set<StatKey>([
          ...RELEVANT_STATS,
          ...(vars.some((v) => v.heal) ? (['lifeSteal', 'omnivamp'] as StatKey[]) : []),
          ...vars.flatMap((v) => v.stats ?? []),
        ]),
      ],
      exactStats: vars.some((v) => v.comboTiming) ? COMBO_EXACT : [],
      monotone: isMonotone(tree),
      vars: vars.map((v) => v.id),
    };
  } catch (err) {
    def = {
      id: key,
      label: key,
      short: key,
      want: {},
      get: () => 0,
      digits: 0,
      kind: 'damage',
      relevantStats: RELEVANT_STATS,
      exactStats: [],
      monotone: false,
      vars: [],
      error: err instanceof ExprError ? err.message : String(err),
    };
  }
  cache.set(key, def);
  return def;
}

/** Metric value, optionally per 1000 gold. */
export function metricValue(e: Evaluation, id: MetricId, perGold: boolean) {
  const v = metricDef(id).get(e);
  return perGold ? (e.cost > 0 ? (v / e.cost) * 1000 : 0) : v;
}

/** The base values of a build (shown next to whatever was ranked). */
/** Result variables (not stats): stored with each result for its context columns. */
export const RESULT_VAR_IDS = METRIC_VAR_IDS.filter((v) => !STAT_VAR_IDS.includes(v));
export const baseMetrics = (e: Evaluation): Record<string, number> => Object.fromEntries(RESULT_VAR_IDS.map((id) => [id, metricDef(id).get(e)]));

export const ALL_METRICS_WANT: Want = { combo: true, dps: true, ehp: true };
