/**
 * Seraphine — numbers from CommunityDragon game data (reference/kits/Seraphine.json, 16.24),
 * mechanics from the League Wiki.
 */
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { byLevel, fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Seraphine';

const ECHO_AT = 2; // every third basic ability casts twice
const ECHO_DELAY = 0.25; // the echo has its own 0.25 s cast
const NOTE_MAX = 4;
const NOTE_DURATION = 6;
const NOTE_AP = 0.04;

const Q_BASE = [60, 85, 110, 135, 160];
const Q_AP = 0.4;
const Q_AMP = 0.75; // up to +75% damage, reached at 25% health
const Q_EXECUTE = 0.25;
const Q_CD = [8, 7.5, 7, 6.5, 6];
const Q_CAST = 0.25;
const Q_TRAVEL = 0.4; // impact 0–0.75 s after the cast, by distance

const W_SHIELD = [60, 80, 100, 120, 140];
const W_SHIELD_AP = 0.2;
const W_CD = 22;
const W_CAST = 0.25;

const E_BASE = [70, 100, 130, 160, 190];
const E_AP = 0.5;
// Game data lists 11/10.5/10/9.5/9; ddragon (and the wiki) say 11 at every rank.
const E_CD = 11;
const E_CAST = 0.25;
const E_SLOW = [1.1, 1.2, 1.3, 1.4, 1.5];

const R_BASE = [150, 200, 250];
const R_AP = 0.4;
const R_CD = [160, 140, 120];
const R_CAST = 0.5;
const R_TRAVEL = 0.4;
const R_CHARM = [1.25, 1.5, 1.75];

/** Stage Presence note damage (game data: 4 → 25 by level; the wiki lists 4–27.47) + 4% AP. */
export const noteDamage = (s: StatSheet) => byLevel(4, 25, s.level) + NOTE_AP * s.total.ap;
const qBase = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * s.total.ap;
/** High Note: +0–75% damage, linear with missing health, full at 25% health or less. */
export const qAmp = (hpFraction: number) => 1 + Q_AMP * Math.min(1, Math.max(0, 1 - hpFraction) / (1 - Q_EXECUTE));
const wShield = (rank: number, s: StatSheet) => rankValue(W_SHIELD, rank) + W_SHIELD_AP * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_AP * s.total.ap;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + R_AP * s.total.ap;

const st8 = simState((sim) => ({
  echo: Math.max(0, Math.min(ECHO_AT, Math.round(sim.opt<number>(ID, 'startEcho')))),
  notes: 0,
  notesUntil: -1,
  slowedUntil: -1,
}));

function addNote(sim: SimApi) {
  const st = sim.state(st8);
  if (sim.t > st.notesUntil) st.notes = 0;
  st.notes = Math.min(NOTE_MAX, st.notes + 1);
  st.notesUntil = sim.t + NOTE_DURATION;
}

/** A basic ability cast: run it, and again (the echo) when 2 Stage Presence stacks are stored. */
function withEcho(sim: SimApi, effect: (echo: boolean) => void) {
  const st = sim.state(st8);
  effect(false);
  if (st.echo >= ECHO_AT) {
    st.echo = 0;
    sim.schedule(ECHO_DELAY, () => {
      addNote(sim);
      effect(true);
    });
  } else st.echo++;
}

/**
 * Echoes (every third basic ability casts twice) per cast of each slot, and the notes the attacks
 * spend (one per cast and echo, up to 4, 6 s). Followed along a combo; a third of casts in a rotation.
 */
function echoes(ctx: AnalyticContext, w: AnalyticWindow) {
  const basics = ['Q', 'W', 'E'] as const;
  if (!w.castTimes) {
    const echoed = basics.reduce((a, s) => a + (w.castsBySlot[s] ?? 0), 0) / (ECHO_AT + 1);
    const notes = w.casts + echoed;
    return { Q: 1 / (ECHO_AT + 1), W: 1 / (ECHO_AT + 1), E: 1 / (ECHO_AT + 1), notes: Math.min(notes, NOTE_MAX * w.autos) };
  }
  const ev: { t: number; s: string }[] = [];
  for (const s of [...basics, 'R'] as const) for (const t of w.castTimes[s] ?? []) ev.push({ t, s });
  for (const t of w.autoTimes ?? []) ev.push({ t, s: 'AA' });
  ev.sort((a, b) => a.t - b.t);
  let counter = Math.max(0, Math.min(ECHO_AT, Math.round(ctx.opt<number>('startEcho'))));
  let notes = 0;
  let until = -1;
  let spent = 0;
  const n = { Q: 0, W: 0, E: 0 };
  const e = { Q: 0, W: 0, E: 0 };
  const note = (t: number) => {
    if (t > until) notes = 0;
    notes = Math.min(NOTE_MAX, notes + 1);
    until = t + NOTE_DURATION;
  };
  for (const x of ev) {
    if (x.s === 'AA') {
      if (x.t <= until) spent += notes;
      notes = 0;
      continue;
    }
    note(x.t);
    if (x.s === 'R') continue;
    const s = x.s as 'Q' | 'W' | 'E';
    n[s]++;
    if (counter >= ECHO_AT) {
      counter = 0;
      e[s]++;
      note(x.t + ECHO_DELAY);
    } else counter++;
  }
  const f = (s: 'Q' | 'W' | 'E') => e[s] / Math.max(1, n[s]);
  return { Q: f('Q'), W: f('W'), E: f('E'), notes: spent };
}

const effect: Effect = {
  id: ID,
  name: 'Seraphine',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'P · Stage Presence', magic: echoes(ctx, w).notes * noteDamage(ctx.sheet), onHit: true }],
  },
  options: [
    {
      id: 'startEcho',
      label: 'Stage Presence stacks at the start of the fight (2 = next ability echoes)',
      type: 'number',
      default: 0,
      min: 0,
      max: ECHO_AT,
      step: 1,
      affects: ['damage'],
    },
    {
      id: 'wShield',
      label: 'Surround Sound shield in eHP',
      type: 'select',
      default: 'single',
      choices: [
        { value: 'off', label: 'Not counted' },
        { value: 'single', label: 'One cast' },
        { value: 'echo', label: 'Echoed (shield stacks twice)' },
      ],
      affects: ['ehp'],
    },
  ],
  notes: [
    'Notes come only from Seraphine\'s own casts (allies\' notes deal their damage on allies\' attacks).',
    'High Note lands 0.4 s after its cast (in game 0–0.75 s, by distance).',
  ],
  hooks: {
    onCast(sim) {
      addNote(sim);
    },
    onAttack(sim, h) {
      if (!h.basic) return;
      const st = sim.state(st8);
      if (st.notes <= 0 || sim.t > st.notesUntil) return;
      h.addOnHit(hit(ID, 'P', 'P · Stage Presence', 'magic', st.notes * noteDamage(sim.sheet), ['onHit']));
      st.notes = 0;
    },
  },
  defense(ctx) {
    const mode = ctx.opt<string>('wShield');
    const rank = ctx.rank('W');
    if (mode === 'off' || rank <= 0) return undefined;
    const shield = wShield(rank, ctx.sheet) * (mode === 'echo' ? 2 : 1);
    return { shield, describe: () => [`Surround Sound: ${fmt(shield)} shield`] };
  },
};

export const seraphine: ChampionKit = {
  key: 'Seraphine',
  effect,
  passive: {
    name: 'Stage Presence',
    icon: kitIcon('Seraphine', 'P'),
    describe(sheet) {
      return [
        'Every third basic ability casts twice.',
        `Each ability cast gives a note (up to 4); the next attack deals ${fmt(noteDamage(sheet))} magic per note.`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  // E and W store 2 Stage Presence stacks, so High Note echoes.
  defaultCombo: ['E', 'W', 'Q', 'AA', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Seraphine deals 60–160 (+40% AP) magic damage in an area, increased by 0–75% based on the
    // target's missing health (max at 25% health)."
    Q: {
      slot: 'Q',
      name: 'High Note',
      icon: kitIcon('Seraphine', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx, w) => {
          const ts = w.castTimes?.Q;
          const amp = ts?.length ? ts.reduce((a, t) => a + qAmp(ctx.targetHpAt(t + Q_CAST + Q_TRAVEL)), 0) / ts.length : qAmp(ctx.targetHp);
          return { magic: (1 + echoes(ctx, w).Q) * qBase(rank, ctx.sheet) * amp };
        },
        aoe: true,
      },
      cast(sim, rank) {
        withEcho(sim, () =>
          sim.schedule(Q_CAST + Q_TRAVEL, () => {
            if (!sim.target.targetable) return;
            const raw = qBase(rank, sim.sheet) * qAmp(sim.target.hp / sim.target.maxHp);
            sim.deal(hit(ID, 'Q', 'Q · High Note', 'magic', raw, ['ability', 'aoe']));
          }),
        );
      },
      describe(rank, sheet) {
        const b = qBase(rank, sheet);
        return [`Magic damage: ${fmt(b)} to ${fmt(b * (1 + Q_AMP))} (by missing health)`];
      },
    },
    // "Seraphine shields herself and nearby allies for 60–140 (+20% AP) for 2.5 s."
    W: {
      slot: 'W',
      name: 'Surround Sound',
      icon: kitIcon('Seraphine', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => W_CAST,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [
          { type: 'shield', amount: wShield(rank, ctx.sheet), inEhp: ctx.opt<string>('wShield') !== 'off' },
          { type: 'shield', amount: wShield(rank, ctx.sheet), ally: true },
        ],
      },
      // No damage, but it counts toward the echo and gives a note.
      cast(sim, rank) {
        shield(sim, 'Seraphine', 'W', 'W · Surround Sound', wShield(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'wShield') });
        shield(sim, 'Seraphine', 'W', 'W · Surround Sound', wShield(rank, sim.sheet), { ally: true });
        withEcho(sim, () => {});
      },
      describe(rank, sheet) {
        return [`Shield: ${fmt(wShield(rank, sheet))} for 2.5 s`];
      },
    },
    // "Seraphine deals 70–190 (+50% AP) magic damage in a line and slows by 99% for 1.1–1.5 s.
    // Enemies already slowed are rooted instead."
    E: {
      slot: 'E',
      name: 'Beat Drop',
      icon: kitIcon('Seraphine', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx, w) => ({ magic: (1 + echoes(ctx, w).E) * eDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
      },
      cast(sim, rank) {
        withEcho(sim, () =>
          sim.schedule(E_CAST, () => {
            if (!sim.target.targetable) return;
            const st = sim.state(st8);
            sim.deal(hit(ID, 'E', 'E · Beat Drop', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
            const d = rankValue(E_SLOW, rank);
            sim.applyCC(sim.t < st.slowedUntil ? 'root' : 'slow', d);
            st.slowedUntil = Math.max(st.slowedUntil, sim.t + d);
          }),
        );
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(eDamage(rank, sheet))}; ${rankValue(E_SLOW, rank)} s slow, root if already slowed`];
      },
    },
    // "Seraphine deals 150/200/250 (+40% AP) magic damage and charms for 1.25–1.75 s."
    R: {
      slot: 'R',
      name: 'Encore',
      icon: kitIcon('Seraphine', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true, cc: 1, immobilize: 1 },
      cast(sim, rank) {
        sim.schedule(R_CAST + R_TRAVEL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Encore', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('charm', rankValue(R_CHARM, rank));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}; charm ${rankValue(R_CHARM, rank)} s`];
      },
    },
  },
};
