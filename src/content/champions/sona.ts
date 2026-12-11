/**
 * Sona — numbers from CommunityDragon game data (reference/kits/Sona.json, 16.24),
 * mechanics from the League Wiki.
 */
import { simState, type AbilitySlot, type ChampionKit, type Effect, type EffectContext, type SimApi, type StatSheet } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon, shield } from './shared';

const ID = 'kit:Sona';

const ACCELERANDO_HASTE = 0.5; // basic ability haste per stack
const ACCELERANDO_MAX = 120;
const CHORD_CASTS = 3;
const SONG_GCD = 0.5; // songs share a 0.5 s cooldown

const Q_BASE = [50, 85, 120, 155, 190];
const Q_AP = 0.4;
const Q_ONHIT = [10, 15, 20, 25, 30];
const Q_ONHIT_AP = 0.1;
const Q_ONHIT_WINDOW = 5;
const Q_CD = 8;
const Q_TRAVEL = 0.3;

const W_SHIELD = [25, 45, 65, 85, 105];
const W_SHIELD_AP = 0.25;
const W_CD = 10;

const E_CD = 14;

const R_BASE = [150, 250, 350];
const R_AP = 0.5;
const R_CD = [140, 120, 100];
const R_CAST = 0.25; // wiki

/**
 * Game data levelBreakpoints(L1 a, +b/lvl; L9: +c/lvl): +b per level up to 8, +c per level from 9.
 * Power Chord: 20 → 90 at 8 → 240 at 18. Staccato: 30 → 135 → 360.
 */
const breakpoints = (l1: number, early: number, late: number, level: number) =>
  l1 + early * (Math.min(level, 8) - 1) + late * Math.max(0, Math.min(level, 18) - 8);
export const powerChord = (s: StatSheet) => breakpoints(20, 10, 15, s.level) + 0.2 * s.total.ap;
export const staccato = (s: StatSheet) => breakpoints(30, 15, 22.5, s.level) + 0.3 * s.total.ap;

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * s.total.ap;
const qOnHit = (rank: number, s: StatSheet) => rankValue(Q_ONHIT, rank) + Q_ONHIT_AP * s.total.ap;
const wShield = (rank: number, s: StatSheet) => rankValue(W_SHIELD, rank) + W_SHIELD_AP * s.total.ap;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_AP * s.total.ap;

function accelerandoStacks(ctx: EffectContext) {
  return Math.min(ACCELERANDO_MAX, Math.max(0, Math.floor(ctx.opt<number>('accelerandoPerMinute') * ctx.gameMinute)));
}

/** Power Chord count, the last basic ability cast, and Hymn of Valor's pending on-hit. */
const chordState = simState(() => ({ count: 0, last: '', melodyUntil: -1, melodyRank: 0 }));

/** Songs share a short global cooldown. */
function songCast(sim: SimApi, slot: AbilitySlot) {
  for (const s of ['Q', 'W', 'E'] as AbilitySlot[])
    if (s !== slot && sim.cooldownRemaining(s) < SONG_GCD) sim.setCooldownRemaining(s, SONG_GCD);
}

const effect: Effect = {
  id: ID,
  name: 'Sona',
  kind: 'kit',
  assumptions: ['gameMinute'],
  options: [
    {
      id: 'accelerandoPerMinute',
      label: 'Accelerando stacks per minute (× game time, max 120)',
      type: 'number',
      default: 4,
      min: 0,
      max: 20,
      step: 0.5,
      affects: ['damage'],
      help: 'Each stack gives 0.5 basic ability haste (60 at 120 stacks). Stacks come from Hymn of Valor hitting champions and Aria of Perseverance healing or shielding allies.',
    },
    {
      id: 'wShield',
      label: 'Aria of Perseverance shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: ['Accelerando’s Crescendo cooldown reduction past 120 stacks is not counted.'],
  modifiers(ctx) {
    const n = accelerandoStacks(ctx);
    if (!n) return [];
    return [{ stat: 'basicAbilityHaste', op: 'add', value: n * ACCELERANDO_HASTE, kind: 'kit', source: 'Accelerando' }];
  },
  hooks: {
    onCast(sim, slot) {
      if (slot !== 'Q' && slot !== 'W' && slot !== 'E') return;
      const st = sim.state(chordState);
      st.count = Math.min(CHORD_CASTS, st.count + 1);
      st.last = slot;
    },
    onAttack(sim, h) {
      if (!h.basic) return;
      const st = sim.state(chordState);
      if (st.melodyUntil >= sim.t) {
        st.melodyUntil = -1;
        h.addOnHit(hit(ID, 'Q', 'Q · Hymn of Valor on-hit', 'magic', qOnHit(st.melodyRank, sim.sheet), ['onHit']));
      }
      if (st.count >= CHORD_CASTS) {
        st.count = 0;
        const stac = st.last === 'Q';
        h.addOnHit(hit(ID, 'P', stac ? 'P · Power Chord (Staccato)' : 'P · Power Chord', 'magic', stac ? staccato(sim.sheet) : powerChord(sim.sheet), ['proc']));
        if (st.last === 'E') sim.applyCC('slow', 2);
      }
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('wShield') || rank <= 0) return undefined;
    const shield = wShield(rank, ctx.sheet);
    return { shield, describe: () => [`Aria of Perseverance shield: ${fmt(shield)}`] };
  },
};

export const sona: ChampionKit = {
  key: 'Sona',
  effect,
  passive: {
    name: 'Power Chord',
    icon: kitIcon('Sona', 'P'),
    describe(sheet) {
      return [
        `Every 3rd basic ability: next attack deals +${fmt(powerChord(sheet))} magic (${fmt(staccato(sheet))} after Hymn of Valor)`,
        `Accelerando: +${fmt(sheet.flatByKind.kit?.basicAbilityHaste ?? 0, 1)} basic ability haste`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['W', 'E', 'Q', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // "Sona deals 50–190 (+40% AP) magic damage to the nearest two enemies. Melody: her next
    // attack within 5 s deals 10–30 (+10% AP) bonus magic damage on-hit. Staccato: Power
    // Chord deals 30–360 (+30% AP) instead."
    Q: {
      slot: 'Q',
      name: 'Hymn of Valor',
      icon: kitIcon('Sona', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => 0,
      cast(sim, rank) {
        songCast(sim, 'Q');
        const st = sim.state(chordState);
        st.melodyUntil = sim.t + Q_ONHIT_WINDOW;
        st.melodyRank = rank;
        sim.schedule(Q_TRAVEL, () => {
          if (sim.target.targetable) sim.deal(hit(ID, 'Q', 'Q · Hymn of Valor', 'magic', qDamage(rank, sim.sheet)));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}; next attack +${fmt(qOnHit(rank, sheet))} magic on-hit`];
      },
    },
    // "Sona heals herself and an ally for 30–90 (+30% AP). Melody: 25–105 (+25% AP) shield for
    // 1.5 s. Diminuendo: Power Chord reduces the target's damage dealt by 25% (+4% per 100 AP)."
    W: {
      slot: 'W',
      name: 'Aria of Perseverance',
      icon: kitIcon('Sona', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => 0,
      cast(sim, rank) {
        songCast(sim, 'W');
        const amount = [30, 45, 60, 75, 90][rank - 1] + 0.3 * sim.sheet.total.ap;
        heal(sim, 'Sona', 'W', 'W · Aria of Perseverance', amount);
        heal(sim, 'Sona', 'W', 'W · Aria of Perseverance', amount, { ally: true });
        shield(sim, 'Sona', 'W', 'W · Aria of Perseverance', wShield(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'wShield') });
        shield(sim, 'Sona', 'W', 'W · Aria of Perseverance', wShield(rank, sim.sheet), { ally: true });
      },
      describe(rank, sheet) {
        return [`Heals Sona and an ally ${fmt([30, 45, 60, 75, 90][rank - 1] + 0.3 * sheet.total.ap)}; shield ${fmt(wShield(rank, sheet))} for 1.5 s`];
      },
    },
    // "Sona gains 20% (+2% per 100 AP) move speed. Tempo: Power Chord slows by 50% (+4% per
    // 100 AP) for 2 s." Cast for its Power Chord count.
    E: {
      slot: 'E',
      name: 'Song of Celerity',
      icon: kitIcon('Sona', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => E_CD,
      lockout: () => 0,
      cast(sim) {
        songCast(sim, 'E');
      },
      describe() {
        return ['Move speed (not part of any metric); counts toward Power Chord.'];
      },
    },
    // "Sona strikes an irresistible chord, stunning enemies for 1.5 s and dealing 150/250/350
    // (+50% AP) magic damage."
    R: {
      slot: 'R',
      name: 'Crescendo',
      icon: kitIcon('Sona', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Crescendo', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('stun', 1.5);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}; stuns for 1.5 s`];
      },
    },
  },
};
