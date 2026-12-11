import { effectiveResist, resistMultiplier } from './damage';
import type { DefenseContribution, StatSheet } from './types';

export interface EhpSettings {
  /** Incoming damage split in percent; normalized internally. */
  physicalPct: number;
  magicPct: number;
  truePct: number;
  enemyLethality: number;
  enemyArmorPenPct: number;
  enemyMagicPenFlat: number;
  enemyMagicPenPct: number;
  /** Share of incoming physical damage from basic attacks, and of that from critical strikes (%). */
  basicPct: number;
  critPct: number;
}

export interface EhpResult {
  ehp: number;
  ehpPhysical: number;
  ehpMagic: number;
  health: number;
  shield: number;
  magicShield: number;
  physicalShield: number;
  poolMultiplier: number;
  effArmor: number;
  armor: number;
  mr: number;
  effMr: number;
  takenPhysical: number; // fraction of raw physical damage taken
  takenMagic: number;
  takenTrue: number;
  /** Breakdown lines for display (built lazily). */
  describe: () => string[];
}

/**
 * Raw (pre-mitigation) damage needed to kill, given a damage split.
 * Typed shields only absorb their own type, so the kill threshold is piecewise
 * linear in raw damage; we solve it by bisection.
 */
function rawToKill(
  pool: number,
  split: { p: number; m: number; t: number },
  k: { p: number; m: number; t: number },
  magicShield: number,
  physicalShield: number,
) {
  const D = split.p * k.p + split.m * k.m + split.t * k.t;
  if (D <= 0) return Infinity;
  const taken = (x: number) =>
    x * D - Math.min(magicShield, x * split.m * k.m) - Math.min(physicalShield, x * split.p * k.p);
  let hi = (pool + magicShield + physicalShield) / D + 1;
  if (taken(hi) < pool) return Infinity;
  let lo = 0;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (taken(mid) >= pool) hi = mid;
    else lo = mid;
  }
  return hi;
}

export function computeEhp(sheet: StatSheet, contributions: DefenseContribution[], s: EhpSettings): EhpResult {
  const sum = s.physicalPct + s.magicPct + s.truePct || 1;
  const split = { p: s.physicalPct / sum, m: s.magicPct / sum, t: s.truePct / sum };

  let shield = 0;
  let magicShield = 0;
  let physicalShield = 0;
  let poolMult = 1;
  let extraArmor = 0;
  let extraMr = 0;
  const keep = { physical: 1, magic: 1, true: 1, all: 1, basic: 1, crit: 1 };
  // Every self-shield (kit, item, rune) is strengthened by heal and shield power and by
  // "shielding received" (Spirit Visage), applied once here rather than per effect.
  const received = 1 + sheet.total.shieldReceived / 100;
  const shieldMult = (1 + sheet.total.healShieldPower / 100) * received;
  for (const c of contributions) {
    shield += (c.shield ?? 0) * shieldMult + (c.allyShield ?? 0) * received + (c.health ?? 0);
    magicShield += (c.magicShield ?? 0) * shieldMult;
    physicalShield += (c.physicalShield ?? 0) * shieldMult;
    extraArmor += c.armor ?? 0;
    extraMr += c.mr ?? 0;
    if (c.healthPoolMultiplier) poolMult *= 1 + c.healthPoolMultiplier;
    for (const [type, r] of Object.entries(c.reduction ?? {})) keep[type as keyof typeof keep] *= 1 - r;
  }

  const effArmor = effectiveResist(sheet.total.armor + extraArmor, {
    flatReduction: 0,
    pctReduction: 0,
    pctPen: s.enemyArmorPenPct / 100,
    flatPen: s.enemyLethality,
  });
  const effMr = effectiveResist(sheet.total.mr + extraMr, {
    flatReduction: 0,
    pctReduction: 0,
    pctPen: s.enemyMagicPenPct / 100,
    flatPen: s.enemyMagicPenFlat,
  });
  // Physical damage: abilities, basic attacks and critical basic attacks, each with its own
  // reductions (Plated Steelcaps, Randuin's Omen), folded into one average multiplier.
  const basic = Math.min(1, Math.max(0, (s.basicPct ?? 0) / 100));
  const crit = Math.min(1, Math.max(0, (s.critPct ?? 0) / 100));
  const physicalKeep = 1 - basic + basic * keep.basic * (1 - crit + crit * keep.crit);
  const k = {
    p: resistMultiplier(effArmor) * keep.physical * keep.all * physicalKeep,
    m: resistMultiplier(effMr) * keep.magic * keep.all,
    t: keep.true * keep.all,
  };
  const health = sheet.total.health;
  const pool = health * poolMult + shield;

  return {
    ehp: rawToKill(pool, split, k, magicShield, physicalShield),
    ehpPhysical: rawToKill(pool, { p: 1, m: 0, t: 0 }, k, magicShield, physicalShield),
    ehpMagic: rawToKill(pool, { p: 0, m: 1, t: 0 }, k, magicShield, physicalShield),
    health,
    shield,
    magicShield,
    physicalShield,
    poolMultiplier: poolMult,
    effArmor,
    armor: sheet.total.armor + extraArmor,
    mr: sheet.total.mr + extraMr,
    effMr,
    takenPhysical: k.p,
    takenMagic: k.m,
    takenTrue: k.t,
    describe: () => contributions.flatMap((c) => c.describe?.() ?? []),
  };
}
