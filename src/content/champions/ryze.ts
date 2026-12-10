/**
 * Ryze — numbers from CommunityDragon game data (reference/kits/Ryze.json, 16.24), mechanics
 * from the League Wiki (Template:Data_Ryze/*).
 */
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Ryze';
const FLUX = 'ryze.flux';
const FLUX_DURATION = 4;

// Arcane Mastery: maximum mana +10% per 100 AP (the increase is bonus mana).
const P_MANA_PER_AP = 0.001;
// After Rabadon's (stage 4), so the AP is final.
const P_STAGE = 4.5;

// Overload
const Q_BASE = [75, 95, 115, 135, 155];
const Q_AP = 0.6;
const Q_MANA = 0.02; // bonus mana
const Q_CD = 5;
const Q_CAST = 0.25;
// Flux bonus: 10/40/70/100% increased damage by Realm Warp rank 0–3 (wiki; game data
// RyzeR OverloadDamageBonus = 40/70/100).
const Q_FLUX_AMP = [0.1, 0.4, 0.7, 1];

// Rune Prison
const W_BASE = [60, 90, 120, 150, 180];
const W_AP = 0.7;
const W_MANA = 0.03;
const W_CD = [11, 10.5, 10, 9.5, 9];
const W_CAST = 0.25;
const W_CC = 1.5;

// Spell Flux
const E_BASE = [60, 90, 120, 150, 180];
const E_AP = 0.6;
const E_MANA = 0.02;
const E_CD = [3.5, 3.25, 3, 2.75, 2.5];
const E_CAST = 0.25;

const R_CD = [180, 160, 140];

const bonusMana = (sheet: StatSheet) => Math.max(0, bonus(sheet, 'mana'));
export const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap + Q_MANA * bonusMana(sheet);
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + W_AP * sheet.total.ap + W_MANA * bonusMana(sheet);
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + E_AP * sheet.total.ap + E_MANA * bonusMana(sheet);
export const qFluxAmp = (rRank: number) => Q_FLUX_AMP[Math.min(3, Math.max(0, rRank))];

/** Basic abilities against a Fluxed target consume the mark (returns whether it was there). */
function consumeFlux(sim: SimApi) {
  if (!sim.target.hasDebuff(FLUX)) return false;
  sim.target.setDebuff(FLUX, -1);
  return true;
}

/** Overload's hit: consumes Flux for 10–100% more damage. */
function overload(sim: SimApi, rank: number) {
  if (!sim.target.targetable) return;
  const flux = consumeFlux(sim);
  const raw = qDamage(rank, sim.sheet) * (flux ? 1 + qFluxAmp(sim.rank('R')) : 1);
  sim.deal(hit(ID, 'Q', flux ? 'Q · Overload (Flux)' : 'Q · Overload', 'magic', raw));
}

/**
 * ENGINE-GAP: the analytical DPS model counts Overload at its 5 s cooldown and can't see the
 * resets. In a run that starts mid-combat (analytical terms), each Spell Flux is therefore
 * followed by the Fluxed Overload its reset allows (as the simulated rotation does); Overload's
 * own 5 s term stands in for the casts after Rune Prison.
 */
const st = simState((sim) => ({ mid: sim.t > 0 }));

const effect: Effect = {
  id: ID,
  name: 'Ryze',
  kind: 'kit',
  notes: [
    'The mana from Arcane Mastery does not feed back into AP from mana (Archangel’s Staff loop is resolved once).',
    'Overload hits at the end of its cast (no travel time).',
  ],
  modifiers() {
    return [
      { stat: 'mana', op: 'mul', value: (s) => 1 + P_MANA_PER_AP * s.total.ap, stage: P_STAGE, kind: 'kit', source: 'Arcane Mastery' },
    ];
  },
  hooks: {
    init(sim) {
      sim.state(st); // created at the run's start time
    },
    onCast(sim, slot) {
      if (slot !== 'W' && slot !== 'E') return;
      // Rune Prison and Spell Flux reset Overload's cooldown.
      sim.setCooldownRemaining('Q', 0);
      const q = sim.rank('Q');
      if (slot === 'E' && sim.state(st).mid && q > 0) sim.schedule(E_CAST + Q_CAST, () => overload(sim, q));
    },
  },
};

export const ryze: ChampionKit = {
  key: 'Ryze',
  effect,
  passive: {
    name: 'Arcane Mastery',
    icon: kitIcon('Ryze', 'P'),
    describe(sheet) {
      return [
        `Maximum mana +${fmt(P_MANA_PER_AP * 100 * sheet.total.ap, 1)}% (10% per 100 AP); bonus mana: ${fmt(bonusMana(sheet))}`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // Flux, then Overload consumes it; each basic ability resets Overload.
  defaultCombo: ['E', 'Q', 'W', 'Q', 'E', 'Q'],
  defaultPriority: ['Q', 'E', 'W', 'AA'],
  abilities: {
    // "Ryze's other basic abilities reset Overload's cooldown. Ryze fires a blast dealing 75–155
    // (+60% AP) (+2% bonus mana) magic damage to the first enemy hit. Flux bonus: 10/40/70/100%
    // increased damage (by Realm Warp rank), spreading to Fluxed enemies."
    Q: {
      slot: 'Q',
      name: 'Overload',
      icon: kitIcon('Ryze', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => overload(sim, rank));
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet);
        return [`Magic damage: ${fmt(d)}; on a Fluxed target +10–100% by Realm Warp rank (${fmt(d * 2)} at rank 3)`];
      },
    },
    // "Ryze deals 60–180 (+70% AP) (+3% bonus mana) magic damage and slows by 50% for 1.5 s.
    // Flux bonus: roots instead."
    W: {
      slot: 'W',
      name: 'Rune Prison',
      icon: kitIcon('Ryze', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      cast(sim, rank) {
        sim.schedule(W_CAST, () => {
          if (!sim.target.targetable) return;
          const flux = consumeFlux(sim);
          sim.deal(hit(ID, 'W', 'W · Rune Prison', 'magic', wDamage(rank, sim.sheet)));
          sim.applyCC(flux ? 'root' : 'slow', W_CC);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}; slow (root on a Fluxed target) 1.5 s`];
      },
    },
    // "Ryze deals 60–180 (+60% AP) (+2% bonus mana) magic damage and marks the target and nearby
    // enemies with Flux for 4 s."
    E: {
      slot: 'E',
      name: 'Spell Flux',
      icon: kitIcon('Ryze', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      cast(sim, rank) {
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Spell Flux', 'magic', eDamage(rank, sim.sheet)));
          sim.target.setDebuff(FLUX, FLUX_DURATION);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}; Flux for 4 s`];
      },
    },
    // "Passive: Overload deals 40/70/100% increased damage to Fluxed targets. Active: a portal
    // that teleports allies." No damage of its own.
    R: {
      slot: 'R',
      name: 'Realm Warp',
      icon: kitIcon('Ryze', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      canCast: () => false,
      cast() {},
      describe(rank) {
        return [`Overload vs Flux: +${fmt(qFluxAmp(rank) * 100)}% damage`];
      },
    },
  },
};
