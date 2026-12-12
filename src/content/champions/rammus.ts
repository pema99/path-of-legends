/**
 * Rammus — numbers from CommunityDragon game data (reference/kits/Rammus.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { simState, type ChampionKit, type Effect, type Modifier, type SimApi, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Rammus';

const P_RATIO = 0.15; // bonus AD per point of total armor and total MR

const Q_BASE = [80, 120, 160, 200, 240];
const Q_AP = 1;
const Q_CD = [12, 10.5, 9, 7.5, 6];
const Q_ROLL = 1; // time rolling before colliding with the target (distance-dependent in game)
const Q_STUN = 0.35;

const W_ARMOR = [25, 30, 35, 40, 45];
const W_MR = [20, 25, 30, 35, 40];
const W_PCT = [0.3, 0.35, 0.4, 0.45, 0.5];
const W_DURATION = 7;
const W_CD = 7;
const W_RETURN = 15;
const W_RETURN_RATIO = 0.1;
const W_BUFF = 'rammus.ballCurl';

const E_DURATION = [1.2, 1.4, 1.6, 1.8, 2];
const E_CD = 12;
const E_CAST = 0.25;
const E_ENEMY_AS = 1; // attacks per second assumed for the taunted enemy
const E_FIRST_ATTACK = 0.3;

const R_BASE = [150, 250, 350];
const R_AP = 0.6;
const R_CD = [120, 105, 90];
const R_DASH = 0.5;

/** Spiked Shell: 15% of total armor + 15% of total MR as bonus AD. */
export const spikedShellAd = (sheet: StatSheet) => P_RATIO * (sheet.total.armor + sheet.total.mr);

/** Defensive Ball Curl: flat × (1 + p) + p × total resist, as bonus armor/MR. */
export const curlBonus = (rank: number, sheet: StatSheet) => {
  const p = rankValue(W_PCT, rank);
  return {
    armor: rankValue(W_ARMOR, rank) * (1 + p) + p * sheet.total.armor,
    mr: rankValue(W_MR, rank) * (1 + p) + p * sheet.total.mr,
  };
};

const returnDamage = (sheet: StatSheet) => W_RETURN + W_RETURN_RATIO * (sheet.total.armor + sheet.total.mr);
const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + R_AP * sheet.total.ap;

/** (resist + flat) × (1 + p) = the wiki's flat × (1 + p) + p × resist. */
const curlMods = (rank: number): Modifier[] => {
  const p = rankValue(W_PCT, rank);
  const src = 'Defensive Ball Curl';
  return [
    { stat: 'armor', op: 'add', value: rankValue(W_ARMOR, rank), stage: 1, kind: 'buff', source: src },
    { stat: 'mr', op: 'add', value: rankValue(W_MR, rank), stage: 1, kind: 'buff', source: src },
    { stat: 'armor', op: 'mul', value: 1 + p, stage: 2, kind: 'buff', source: src },
    { stat: 'mr', op: 'mul', value: 1 + p, stage: 2, kind: 'buff', source: src },
  ];
};

const curlState = simState(() => ({ until: -1 }));

/** Powerball and Soaring Slam end Defensive Ball Curl; its post-effect cooldown starts now. */
function endCurl(sim: SimApi) {
  const st = sim.state(curlState);
  if (st.until <= sim.t) return;
  sim.clearBuff(W_BUFF);
  sim.setCooldownRemaining('W', Math.max(0, sim.cooldownRemaining('W') - (st.until - sim.t)));
  st.until = -1;
}

/** Share of the fight curled up: Powerball and Soaring Slam end it early. */
const curled = (w: AnalyticWindow) => {
  const ws = w.castTimes?.W;
  if (!ws) return uptime(w.castsBySlot.W ?? 0, w, W_DURATION);
  const ends = [...(w.castTimes?.Q ?? []), ...(w.castTimes?.R ?? [])];
  let up = 0;
  for (const t of ws) up += Math.min(t + W_DURATION, w.duration, ...ends.filter((e) => e > t)) - t;
  return w.duration > 0 ? Math.max(0, up) / w.duration : 0;
};
const tauntAttacks = (dur: number) => Math.max(0, Math.ceil((dur - E_FIRST_ATTACK) * E_ENEMY_AS));

const effect: Effect = {
  id: ID,
  name: 'Rammus',
  kind: 'kit',
  analytic: {
    stats: (ctx, w) => {
      const r = ctx.rank('W');
      const up = r > 0 ? curled(w) : 0;
      return up > 0 ? curlMods(r).map((m) => ({ ...m, value: m.op === 'mul' ? 1 + up * ((m.value as number) - 1) : up * (m.value as number) })) : [];
    },
  },
  options: [
    {
      id: 'curlEhp',
      label: 'Defensive Ball Curl (W) active in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
    {
      id: 'tauntReturn',
      label: 'Taunted enemy attacks into Defensive Ball Curl (return damage)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Assumes the taunted enemy attacks once per second while W is active.',
    },
  ],
  notes: [
    'Powerball rolls 1 s before colliding with the target.',
    'Ball Curl return damage only counts attacks from a taunted enemy, at 1 attack per second.',
  ],
  modifiers() {
    return [{ stat: 'ad', op: 'add', stage: 3, value: spikedShellAd, kind: 'kit', source: 'Spiked Shell' }];
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('curlEhp') || rank <= 0) return undefined;
    const b = curlBonus(rank, ctx.sheet);
    return { ...b, describe: () => [`Defensive Ball Curl: +${fmt(b.armor)} armor, +${fmt(b.mr)} MR`] };
  },
};

export const rammus: ChampionKit = {
  key: 'Rammus',
  effect,
  passive: {
    name: 'Spiked Shell',
    icon: kitIcon('Rammus', 'P'),
    describe(sheet) {
      return [`Bonus AD: ${fmt(spikedShellAd(sheet), 1)} (15% armor + 15% MR)`];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['Q', 'R', 'E', 'W', 'AA', 'AA', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'W', 'AA'],
  abilities: {
    // "Rammus rolls for up to 6 s, accelerating. On colliding with an enemy he deals 80–240
    // (+100% AP) magic damage to nearby enemies, knocking them back and stunning them." Post-effect
    // cooldown. Casting it ends Defensive Ball Curl.
    Q: {
      slot: 'Q',
      name: 'Powerball',
      icon: kitIcon('Rammus', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_ROLL,
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }),
        aoe: true,
        cc: 1,
        immobilize: 1,
        cycleExtra: () => Q_ROLL,
      },
      cast(sim, rank) {
        endCurl(sim);
        sim.setCooldownRemaining('Q', sim.cooldownRemaining('Q') + Q_ROLL);
        sim.schedule(Q_ROLL, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Powerball', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('stun', Q_STUN);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage on collision: ${fmt(qDamage(rank, sheet))}`];
      },
    },
    // "For 7 s Rammus gains 25–45 (+30–50% total armor) bonus armor and 20–40 (+30–50% total MR)
    // bonus MR. Enemies that attack him take 15 (+10% armor) (+10% MR) magic damage." Post-effect
    // cooldown.
    W: {
      slot: 'W',
      name: 'Defensive Ball Curl',
      icon: kitIcon('Rammus', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0, cycleExtra: () => W_DURATION },
      cast(sim, rank) {
        sim.setBuff(W_BUFF, curlMods(rank), W_DURATION);
        sim.state(curlState).until = sim.t + W_DURATION;
        sim.setCooldownRemaining('W', sim.cooldownRemaining('W') + W_DURATION);
      },
      describe(rank, sheet) {
        const b = curlBonus(rank, sheet);
        return [
          `+${fmt(b.armor)} armor, +${fmt(b.mr)} MR for 7 s (raises Spiked Shell AD)`,
          `Attackers take ${fmt(returnDamage(sheet))} magic damage`,
        ];
      },
    },
    // "Taunts an enemy champion for 1.2–2 s."
    E: {
      slot: 'E',
      name: 'Frenzying Taunt',
      icon: kitIcon('Rammus', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      analytic: {
        // Ball Curl's return damage from the taunted enemy's attacks while curled.
        damage: (rank, ctx, w) => {
          if (!ctx.opt<boolean>('tauntReturn') || ctx.rank('W') <= 0) return {};
          const ws = w.castTimes?.W;
          const es = w.castTimes?.E;
          const on = ws && es ? es.filter((t) => ws.some((s) => s <= t + E_CAST && t + E_CAST < s + W_DURATION)).length / Math.max(1, es.length) : curled(w);
          return [{ source: 'W · Ball Curl return', magic: on * tauntAttacks(rankValue(E_DURATION, rank)) * returnDamage(ctx.sheet) }];
        },
        hits: (rank) => tauntAttacks(rankValue(E_DURATION, rank)),
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        const dur = rankValue(E_DURATION, rank);
        sim.schedule(E_CAST, () => {
          if (!sim.target.targetable) return;
          sim.applyCC('taunt', dur);
          if (!sim.opt<boolean>(ID, 'tauntReturn')) return;
          for (let t = E_FIRST_ATTACK; t < dur; t += 1 / E_ENEMY_AS)
            sim.schedule(t, () => {
              if (!sim.hasBuff(W_BUFF) || !sim.target.targetable) return;
              sim.deal(hit(ID, 'W', 'W · Ball Curl return', 'magic', returnDamage(sim.sheet)));
            });
        });
      },
      describe(rank) {
        return [`Taunts for ${rankValue(E_DURATION, rank)} s`];
      },
    },
    // "Rammus leaps to the area, dealing 150/250/350 (+60% AP) magic damage and slowing."
    R: {
      slot: 'R',
      name: 'Soaring Slam',
      icon: kitIcon('Rammus', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_DASH,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true, cc: 1, dash: 1 },
      cast(sim, rank) {
        endCurl(sim);
        sim.dash();
        sim.schedule(R_DASH, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Soaring Slam', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 1.5);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))}`];
      },
    },
  },
};
