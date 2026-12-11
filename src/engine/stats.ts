import {
  emptyStats,
  type Modifier,
  type SourceKind,
  type StatBlock,
  type StatKey,
  type StatSheet,
} from './types';

/** Champion base stats as [base, perLevel]. */
export interface ChampionStats {
  hp: [number, number];
  mp: [number, number];
  armor: [number, number];
  mr: [number, number];
  hp5: [number, number];
  mp5: [number, number];
  ad: [number, number];
  as: [number, number];
  asRatio: number;
  range: number;
  ms: number;
  attackCastTime: number | null;
  /** Windup fraction = 0.3 + this, when cast/total times are missing (most champions on the wiki). */
  attackDelayOffset?: number | null;
  /** How much the windup shrinks with attack speed (1 / missing = in proportion; Senna 0.6). */
  windupModifier?: number | null;
  /** Basic attack projectile speed (ranged champions). */
  missileSpeed?: number | null;
  attackTotalTime: number | null;
}

/** Riot's per-level growth curve (wiki: Champion statistic#Growth statistic). */
export const growthFactor = (level: number) => (level - 1) * (0.7025 + 0.0175 * (level - 1));

export const statAtLevel = ([base, growth]: [number, number], level: number) =>
  base + growth * growthFactor(level);

export function baseSheet(stats: ChampionStats, level: number, adaptiveDefault: 'ad' | 'ap'): StatSheet {
  const base = emptyStats();
  base.health = statAtLevel(stats.hp, level);
  base.mana = statAtLevel(stats.mp, level);
  base.armor = statAtLevel(stats.armor, level);
  base.mr = statAtLevel(stats.mr, level);
  base.ad = statAtLevel(stats.ad, level);
  base.moveSpeed = stats.ms;
  const total = { ...base };
  // Attack speed growth is *bonus* attack speed in game terms.
  total.attackSpeed = stats.as[1] * growthFactor(level);
  return {
    level,
    base,
    total,
    baseAttackSpeed: stats.as[0],
    attackSpeedRatio: stats.asRatio || stats.as[0],
    flatByKind: {},
    adaptiveAs: adaptiveDefault,
  };
}

const ADAPTIVE_STAGE = 2.5;
const defaultStage = (m: Modifier) => m.stage ?? (m.op === 'add' ? 1 : 2);

const cloneSheet = (s: StatSheet): StatSheet => ({
  ...s,
  base: { ...s.base },
  total: { ...s.total },
});

/** Modifiers grouped by stage, in order (the adaptive stage is always present). */
function groupByStage(mods: Modifier[]) {
  const byStage = new Map<number, Modifier[]>([[ADAPTIVE_STAGE, []]]);
  for (const m of mods) {
    const st = defaultStage(m);
    let list = byStage.get(st);
    if (!list) byStage.set(st, (list = []));
    list.push(m);
  }
  return byStage;
}

const hasFunction = (mods: Modifier[]) => mods.some((m) => typeof m.value === 'function');
const valueOf = (m: Modifier, snapshot: StatSheet) => (typeof m.value === 'function' ? m.value(snapshot) : m.value);

/** A stage's `add`s, from index `from` of its modifiers. */
function applyAdds(sheet: StatSheet, inStage: Modifier[], snapshot: StatSheet, from = 0) {
  for (let i = from; i < inStage.length; i++) {
    const m = inStage[i];
    if (m.op !== 'add') continue;
    const v = valueOf(m, snapshot);
    // Percentage penetration from several sources stacks multiplicatively (wiki: Armor
    // penetration): 1 − (1 − a)(1 − b), e.g. Void Staff 40% + Sorcerer's Shoes 8% = 44.8%.
    if (m.stat === 'armorPenPct' || m.stat === 'magicPenPct')
      sheet.total[m.stat] = 100 - ((100 - sheet.total[m.stat]) * (100 - v)) / 100;
    else sheet.total[m.stat] += v;
    const kind: SourceKind = m.kind ?? 'buff';
    const byKind = (sheet.flatByKind[kind] ??= {});
    byKind[m.stat] = (byKind[m.stat] ?? 0) + v;
  }
}

/** A stage's multipliers. */
function applyMultipliers(sheet: StatSheet, inStage: Modifier[], snapshot: StatSheet) {
  for (const m of inStage) {
    if (m.op === 'add') continue;
    const v = valueOf(m, snapshot);
    const k = m.stat;
    if (m.op === 'mul') sheet.total[k] *= v;
    else if (m.op === 'mulAll') {
      sheet.total[k] *= v;
      sheet.base[k] *= v;
    } else if (m.op === 'mulBonus') {
      sheet.total[k] = sheet.base[k] + (sheet.total[k] - sheet.base[k]) * v;
    }
  }
}

/**
 * Apply modifiers in stage order. Within a stage all `add`s apply before
 * multipliers; function values see the sheet as of the end of the previous stage.
 * Adaptive force is resolved between stages 2 and 3.
 */
export function resolveSheet(start: StatSheet, mods: Modifier[]): StatSheet {
  const sheet = cloneSheet(start);
  sheet.flatByKind = {};
  const byStage = groupByStage(mods);
  const stages = [...byStage.keys()].sort((a, b) => a - b);

  for (const stage of stages) {
    if (stage === ADAPTIVE_STAGE) {
      resolveAdaptive(sheet, start.adaptiveAs);
      continue;
    }
    const inStage = byStage.get(stage)!;
    // Function values read the sheet as of the end of the previous stage.
    const snapshot = hasFunction(inStage) ? cloneSheet(sheet) : sheet;
    applyAdds(sheet, inStage, snapshot);
    applyMultipliers(sheet, inStage, snapshot);
  }
  return sheet;
}

const NONE: Modifier[] = [];

/**
 * resolveSheet(start, [...mods, ...extra]) for one `mods` and many `extra`s (a build's
 * static modifiers, then the buffs of the moment): the additions of the lowest stage of
 * `mods` (the flat stats, most of the work) are applied once. Same operations in the same
 * order as resolveSheet, so the same sheet.
 */
export class SheetResolver {
  private readonly byStage: Map<number, Modifier[]>;
  /** Its stages, ascending, and those with function values. */
  private readonly stages: number[];
  private readonly withFunctions: Set<number>;
  /** The lowest stage of `mods`, whose additions are applied up front. */
  private readonly first: number;
  /** The sheet after them. */
  private readonly prepared: StatSheet;

  constructor(
    readonly start: StatSheet,
    readonly mods: Modifier[],
  ) {
    this.byStage = groupByStage(mods);
    this.stages = [...this.byStage.keys()].sort((a, b) => a - b);
    this.first = this.stages[0];
    this.withFunctions = new Set(this.stages.filter((st) => hasFunction(this.byStage.get(st)!)));
    const sheet = cloneSheet(start);
    sheet.flatByKind = {};
    if (this.first !== ADAPTIVE_STAGE)
      applyAdds(sheet, this.byStage.get(this.first)!, this.withFunctions.has(this.first) ? cloneSheet(sheet) : sheet);
    this.prepared = sheet;
  }

  resolve(extra: Modifier[]): StatSheet {
    const extraByStage = new Map<number, Modifier[]>();
    let stages = this.stages;
    for (const m of extra) {
      const st = defaultStage(m);
      // Below the prepared stage: it would change what was applied up front.
      if (st < this.first) return resolveSheet(this.start, [...this.mods, ...extra]);
      let list = extraByStage.get(st);
      if (!list) {
        extraByStage.set(st, (list = []));
        if (!this.byStage.has(st)) stages = [...stages, st].sort((a, b) => a - b);
      }
      list.push(m);
    }
    const p = this.prepared;
    const flatByKind: StatSheet['flatByKind'] = {};
    for (const k in p.flatByKind) flatByKind[k as SourceKind] = { ...p.flatByKind[k as SourceKind] };
    const sheet: StatSheet = { ...p, base: { ...p.base }, total: { ...p.total }, flatByKind };

    for (const stage of stages) {
      if (stage === ADAPTIVE_STAGE) {
        resolveAdaptive(sheet, this.start.adaptiveAs);
        continue;
      }
      const own = this.byStage.get(stage) ?? NONE;
      const more = extraByStage.get(stage) ?? NONE;
      const prepared = stage === this.first;
      let snapshot = sheet;
      if (this.withFunctions.has(stage) || hasFunction(more)) {
        // Function values read the sheet as of the end of the previous stage: for the prepared
        // stage, the start (with the flat sums so far, which the snapshot shares).
        snapshot = cloneSheet(prepared ? this.start : sheet);
        snapshot.flatByKind = sheet.flatByKind;
      }
      applyAdds(sheet, own, snapshot, prepared ? own.length : 0);
      applyAdds(sheet, more, snapshot);
      applyMultipliers(sheet, own, snapshot);
      applyMultipliers(sheet, more, snapshot);
    }
    return sheet;
  }
}

/**
 * Adaptive force → AD (×0.6) if bonus AD > AP, AP if AP > bonus AD, otherwise the
 * champion's default adaptive type. (Wiki: Adaptive force.)
 */
function resolveAdaptive(sheet: StatSheet, fallback: 'ad' | 'ap') {
  const af = sheet.total.adaptiveForce;
  const bonusAd = sheet.total.ad - sheet.base.ad;
  const ap = sheet.total.ap;
  const as: 'ad' | 'ap' = bonusAd > ap ? 'ad' : ap > bonusAd ? 'ap' : fallback;
  sheet.adaptiveAs = as;
  if (af === 0) return;
  if (as === 'ad') sheet.total.ad += af * 0.6;
  else sheet.total.ap += af;
}

export const STAT_LABELS: Record<StatKey, string> = {
  attackSpeedCap: 'Attack Speed Cap (above 3.003)',
  health: 'Health',
  mana: 'Mana',
  healthRegen: 'Base Health Regen %',
  manaRegen: 'Base Mana Regen %',
  ad: 'Attack Damage',
  ap: 'Ability Power',
  armor: 'Armor',
  mr: 'Magic Resist',
  attackSpeed: 'Bonus Attack Speed %',
  critChance: 'Crit Chance %',
  critDamage: 'Bonus Crit Damage %',
  abilityHaste: 'Ability Haste',
  basicAbilityHaste: 'Basic Ability Haste',
  ultimateHaste: 'Ultimate Haste',
  lethality: 'Lethality',
  armorPenPct: 'Armor Pen %',
  magicPenFlat: 'Magic Pen',
  magicPenPct: 'Magic Pen %',
  moveSpeed: 'Move Speed (flat)',
  moveSpeedPct: 'Move Speed %',
  lifeSteal: 'Life Steal %',
  omnivamp: 'Omnivamp %',
  tenacity: 'Tenacity %',
  healShieldPower: 'Heal & Shield Power %',
  shieldReceived: 'Shielding Received %',
  itemHaste: 'Item Haste',
  goldPer10: 'Gold / 10s',
  adaptiveForce: 'Adaptive Force',
};

/** Wiki item stat keys → engine stat keys. */
export const WIKI_STAT_MAP: Record<string, StatKey> = {
  hp: 'health',
  mana: 'mana',
  hp5: 'healthRegen',
  mp5: 'manaRegen',
  ad: 'ad',
  ap: 'ap',
  armor: 'armor',
  mr: 'mr',
  as: 'attackSpeed',
  crit: 'critChance',
  critdamage: 'critDamage',
  ah: 'abilityHaste',
  lethality: 'lethality',
  armpen: 'armorPenPct',
  mpenflat: 'magicPenFlat',
  mpen: 'magicPenPct',
  msflat: 'moveSpeed',
  ms: 'moveSpeedPct',
  lifesteal: 'lifeSteal',
  omnivamp: 'omnivamp',
  tenacity: 'tenacity',
  hsp: 'healShieldPower',
  gp10: 'goldPer10',
};

export const statsToBlock = (stats: Record<string, unknown>): Partial<StatBlock> => {
  const out: Partial<StatBlock> = {};
  for (const [k, v] of Object.entries(stats)) {
    const key = WIKI_STAT_MAP[k];
    if (key && typeof v === 'number') out[key] = (out[key] ?? 0) + v;
  }
  return out;
};

export { emptyStats };
