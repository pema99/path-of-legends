/**
 * LeBlanc — values from CommunityDragon game data (reference/kits/Leblanc.json, patch 16.24),
 * mechanics from the League Wiki.
 */
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Leblanc';

// Sigil of Malice
const Q_BASE = [65, 90, 115, 140, 165]; // orb = mark (BaseDamage = BaseMarkDamage)
const Q_AP = 0.35;
const Q_CD = 6;
const Q_CAST = 0.25;
const MARK_DURATION = 3.5;

// Distortion
const W_BASE = [75, 115, 155, 195, 235];
const W_AP = 0.9;
const W_CD = [15, 13.75, 12.5, 11.25, 10];
const W_DASH = 0.4; // 600 range at 1450 speed

// Ethereal Chains
const E_INITIAL = [50, 70, 90, 110, 130];
const E_INITIAL_AP = 0.4;
const E_DELAYED = [80, 120, 160, 200, 240];
const E_DELAYED_AP = 0.85;
const E_CD = [14, 13.25, 12.5, 11.75, 11];
const E_CAST = 0.25;
const E_TETHER = 1.5;
const E_ROOT = 1.5;

// Mimic
const R_CD = [45, 35, 25];
const RQ_BASE = [70, 150, 230];
const RQ_MARK = [140, 300, 460];
const RQ_MARK_AP = 0.8;
const RW_BASE = [150, 315, 480];
const RE_INITIAL = [70, 150, 230];
const RE_DELAYED = [140, 300, 460];
const R_INITIAL_AP = 0.4; // RQ1RE1BaseAPRatio

type Basic = 'Q' | 'W' | 'E';

/** The active sigil mark, the last basic ability cast (Mimic copies it). */
const st = simState(() => ({
  mark: null as null | { until: number; raw: number; slot: 'Q' | 'R'; source: string },
  last: 'Q' as Basic,
}));

const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
const wDamage = (rank: number, sheet: StatSheet) => rankValue(W_BASE, rank) + W_AP * sheet.total.ap;
const eInitial = (rank: number, sheet: StatSheet) => rankValue(E_INITIAL, rank) + E_INITIAL_AP * sheet.total.ap;
const eDelayed = (rank: number, sheet: StatSheet) => rankValue(E_DELAYED, rank) + E_DELAYED_AP * sheet.total.ap;
const rqOrb = (rank: number, sheet: StatSheet) => rankValue(RQ_BASE, rank) + R_INITIAL_AP * sheet.total.ap;
const rqMark = (rank: number, sheet: StatSheet) => rankValue(RQ_MARK, rank) + RQ_MARK_AP * sheet.total.ap;
const rwDamage = (rank: number, sheet: StatSheet) => rankValue(RW_BASE, rank) + W_AP * sheet.total.ap;
const reInitial = (rank: number, sheet: StatSheet) => rankValue(RE_INITIAL, rank) + R_INITIAL_AP * sheet.total.ap;
const reDelayed = (rank: number, sheet: StatSheet) => rankValue(RE_DELAYED, rank) + E_DELAYED_AP * sheet.total.ap;

/** Sigil of Malice (or its Mimic): the orb hits, then marks the target. */
function sigil(sim: SimApi, slot: 'Q' | 'R', orb: number, mark: number) {
  if (!sim.target.targetable) return;
  const name = slot === 'Q' ? 'Q · Sigil of Malice' : 'R · Mimic: Sigil of Malice';
  sim.deal(hit(ID, slot, name, 'magic', orb)); // detonates an existing mark (Q and RQ pop each other)
  sim.state(st).mark = { until: sim.t + MARK_DURATION, raw: mark, slot, source: `${name} (mark)` };
}

/** Distortion (or its Mimic): dash, then damage around the arrival point. */
function distortion(sim: SimApi, slot: 'W' | 'R', raw: number) {
  sim.schedule(W_DASH, () => {
    sim.dash();
    if (!sim.target.targetable) return;
    sim.deal(hit(ID, slot, slot === 'W' ? 'W · Distortion' : 'R · Mimic: Distortion', 'magic', raw, ['ability', 'aoe']));
  });
}

/** Ethereal Chains (or its Mimic): initial hit; the delayed damage and root if the tether holds. */
function chains(sim: SimApi, slot: 'E' | 'R', initial: number, delayed: () => number) {
  const name = slot === 'E' ? 'E · Ethereal Chains' : 'R · Mimic: Ethereal Chains';
  sim.schedule(E_CAST, () => {
    if (!sim.target.targetable) return;
    sim.deal(hit(ID, slot, name, 'magic', initial));
    if (!sim.opt<boolean>(ID, 'eTether')) return;
    sim.schedule(E_TETHER, () => {
      if (!sim.target.targetable) return;
      sim.deal(hit(ID, slot, `${name} (root)`, 'magic', delayed()));
      sim.applyCC('root', E_ROOT);
    });
  });
}

const effect: Effect = {
  id: ID,
  name: 'LeBlanc',
  kind: 'kit',
  options: [
    {
      id: 'eTether',
      label: 'Ethereal Chains tether holds for 1.5 s (delayed damage and root)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
    },
  ],
  notes: [
    'Sigil of Malice and Ethereal Chains travel times are ignored.',
    'Distortion’s return (recast) is not modelled.',
  ],
  hooks: {
    onDamage(sim, dealt) {
      // Any of LeBlanc's ability damage detonates the sigil mark.
      if (dealt.effectId !== ID || !dealt.tags.includes('ability')) return;
      const s = sim.state(st);
      const m = s.mark;
      if (!m || m.until < sim.t || !sim.target.targetable) return;
      s.mark = null;
      sim.deal(hit(ID, m.slot, m.source, 'magic', m.raw));
    },
  },
};

export const leblanc: ChampionKit = {
  key: 'Leblanc',
  effect,
  passive: {
    name: 'Mirror Image',
    icon: kitIcon('Leblanc', 'P'),
    describe() {
      return ['Below 40% health, creates a clone and turns invisible for 1 s (60 s cooldown). The clone deals no damage.'];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  // Q → Mimic Q (pops the sigil) → W (pops the Mimic sigil) → E.
  defaultCombo: ['Q', 'R', 'W', 'E', 'AA'],
  defaultPriority: ['Q', 'R', 'W', 'E', 'AA'],
  abilities: {
    /**
     * Sigil of Malice: 65–165 (+35% AP) magic damage, marking the target for 3.5 s. LeBlanc's next
     * damaging ability on the marked target detonates it for the same damage again.
     */
    Q: {
      slot: 'Q',
      name: 'Sigil of Malice',
      icon: kitIcon('Leblanc', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      cast(sim, rank) {
        sim.state(st).last = 'Q';
        sim.schedule(Q_CAST, () => {
          const d = qDamage(rank, sim.sheet);
          sigil(sim, 'Q', d, d);
        });
      },
      describe(rank, sheet) {
        const d = qDamage(rank, sheet);
        return [`Magic damage: ${fmt(d)}, + ${fmt(d)} when the mark is detonated`];
      },
    },
    /** Distortion: dash, dealing 75–235 (+90% AP) magic damage around the destination. */
    W: {
      slot: 'W',
      name: 'Distortion',
      icon: kitIcon('Leblanc', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_DASH,
      cast(sim, rank) {
        sim.state(st).last = 'W';
        distortion(sim, 'W', wDamage(rank, sim.sheet));
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}`];
      },
    },
    /**
     * Ethereal Chains: 50–130 (+40% AP) magic damage and a 1.5 s tether; if it holds, a further
     * 80–240 (+85% AP) magic damage and a 1.5 s root.
     */
    E: {
      slot: 'E',
      name: 'Ethereal Chains',
      icon: kitIcon('Leblanc', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      cast(sim, rank) {
        sim.state(st).last = 'E';
        chains(sim, 'E', eInitial(rank, sim.sheet), () => eDelayed(rank, sim.sheet));
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eInitial(rank, sheet))} + ${fmt(eDelayed(rank, sheet))} if the tether holds`];
      },
    },
    /**
     * Mimic: recast the last basic ability used (Sigil of Malice if none). Sigil 70–230 (+40% AP),
     * mark 140–460 (+80% AP); Distortion 150–480 (+90% AP); Chains 70–230 (+40% AP) then
     * 140–460 (+85% AP).
     */
    R: {
      slot: 'R',
      name: 'Mimic',
      icon: kitIcon('Leblanc', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: (_rank, _sheet, sim) => (sim && sim.state(st).last === 'W' ? W_DASH : Q_CAST),
      cast(sim, rank) {
        const last = sim.state(st).last;
        if (last === 'W') distortion(sim, 'R', rwDamage(rank, sim.sheet));
        else if (last === 'E') chains(sim, 'R', reInitial(rank, sim.sheet), () => reDelayed(rank, sim.sheet));
        else sim.schedule(Q_CAST, () => sigil(sim, 'R', rqOrb(rank, sim.sheet), rqMark(rank, sim.sheet)));
      },
      describe(rank, sheet) {
        return [
          `Sigil: ${fmt(rqOrb(rank, sheet))} + ${fmt(rqMark(rank, sheet))} mark · Distortion: ${fmt(rwDamage(rank, sheet))}`,
          `Chains: ${fmt(reInitial(rank, sheet))} + ${fmt(reDelayed(rank, sheet))} if the tether holds`,
          'Copies the last basic ability cast (Sigil of Malice if none).',
        ];
      },
    },
  },
};
