/**
 * Volibear — numbers from CommunityDragon game data (reference/kits/Volibear.json, 16.24),
 * mechanics from the League Wiki.
 */
import { uptime } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon, missingHealth, shield } from './shared';

const ID = 'kit:Volibear';

const P_MAX = 5;
const P_DURATION = 6;
const P_AS = 5; // % bonus attack speed per stack
const P_AS_AP = 0.04; // + 4% per 100 AP per stack
const P_AP = 0.45;
const P_BONUS_AD = 0.2;
const P_BUFF = 'volibear.storm';

const Q_BASE = [10, 20, 30, 40, 50];
const Q_BONUS_AD = 1.6;
const Q_CD = [12, 11.5, 11, 10.5, 10];
const Q_DURATION = 4;
const Q_STUN = 1;

const W_BASE = [5, 30, 55, 80, 105];
const W_AD = 1.1;
const W_BONUS_HP = 0.06;
const W_WOUND_MULT = 1.5;
const W_WOUND_PER_BONUS_AD = 0.0025; // +25% per 100 bonus AD
const W_MARK = 'volibear.wounded';
const W_MARK_DURATION = 8;
const W_CD = 5;
const W_CAST = 0.25;

const E_BASE = [80, 110, 140, 170, 200];
const E_AP = 0.7;
const E_MAX_HP = [0.11, 0.12, 0.13, 0.14, 0.15];
const E_SHIELD_HP = 0.14;
const E_SHIELD_AP = 0.75;
const E_CD = 16;
const E_CAST = 0.25; // game data castTime (wiki: none)
const E_DELAY = 2;

const R_BASE = [300, 500, 700];
const R_BONUS_AD = 2.5;
const R_AP = 1.25;
const R_HEALTH = [175, 350, 525];
const R_DURATION = 12;
const R_CD = [160, 135, 110];
const R_LEAP = 1;
const R_BUFF = 'volibear.stormbringer';

/** Lightning Claws base: 11 at level 1, +1/level to 3, +2 to 6, +3 to 13, +4 to 18 (game data levelBreakpoints). */
export function clawsBase(level: number) {
  let v = 11;
  for (let l = 2; l <= Math.min(18, level); l++) v += l >= 14 ? 4 : l >= 7 ? 3 : l >= 4 ? 2 : 1;
  return v;
}
export const clawsDamage = (sheet: StatSheet) =>
  clawsBase(sheet.level) + P_AP * sheet.total.ap + P_BONUS_AD * bonus(sheet, 'ad');

const qBonus = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + Q_BONUS_AD * bonus(sheet, 'ad');
export const wDamage = (rank: number, sheet: StatSheet) =>
  rankValue(W_BASE, rank) + W_AD * sheet.total.ad + W_BONUS_HP * bonus(sheet, 'health');
export const wWoundMult = (sheet: StatSheet) => W_WOUND_MULT + W_WOUND_PER_BONUS_AD * bonus(sheet, 'ad');
const eDamage = (rank: number, sheet: StatSheet, maxHp: number) =>
  rankValue(E_BASE, rank) + E_AP * sheet.total.ap + rankValue(E_MAX_HP, rank) * maxHp;
const rDamage = (rank: number, sheet: StatSheet) =>
  rankValue(R_BASE, rank) + R_BONUS_AD * bonus(sheet, 'ad') + R_AP * sheet.total.ap;

const stormState = simState(() => ({ stacks: 0, until: -1 }));
/** A Thundering Smash empowerment waiting for the next basic attack (identified by its cast time). */
const qState = simState(() => ({ pending: false, castAt: -1 }));

/** Damaging an enemy with an attack or ability: one stack of The Relentless Storm (6 s, refreshes). */
function addStormStack(sim: SimApi) {
  const st = sim.state(stormState);
  if (sim.t > st.until) st.stacks = 0;
  st.stacks = Math.min(P_MAX, st.stacks + 1);
  st.until = sim.t + P_DURATION;
  const as = st.stacks * (P_AS + P_AS_AP * sim.sheet.total.ap);
  sim.setBuff(P_BUFF, [{ stat: 'attackSpeed', op: 'add', value: as, kind: 'buff', source: 'The Relentless Storm' }], P_DURATION);
  return st.stacks;
}

/** Thundering Smash's cooldown starts when the empowered attack lands (post-effect). */
function startQCooldown(sim: SimApi, castAt: number) {
  sim.setCooldownRemaining('Q', sim.cooldownRemaining('Q') + (sim.t - castAt));
}

/**
 * The Relentless Storm along a combo: attacks (Frenzied Maul too) and E, R hits add stacks (up to 5, 6 s); at 5,
 * attacks deal Lightning Claws. Returns claw procs and the average stacks. Full in a rotation.
 */
function storm(w: AnalyticWindow) {
  // Frenzied Maul strikes count as attacks.
  if (!w.castTimes) return { claws: w.autos + (w.castsBySlot.W ?? 0), stacks: P_MAX };
  const ev: { t: number; attack: boolean }[] = (w.autoTimes ?? []).map((t) => ({ t, attack: true }));
  for (const t of w.castTimes.W ?? []) ev.push({ t: t + W_CAST, attack: true });
  for (const t of w.castTimes.E ?? []) ev.push({ t: t + E_DELAY, attack: false });
  for (const t of w.castTimes.R ?? []) ev.push({ t: t + R_LEAP, attack: false });
  ev.sort((a, b) => a.t - b.t);
  let stacks = 0;
  let until = -1;
  let last = 0;
  let area = 0;
  let claws = 0;
  for (const e of ev) {
    area += (e.t <= until ? stacks : 0) * (e.t - last);
    last = e.t;
    if (e.t > until) stacks = 0;
    stacks = Math.min(P_MAX, stacks + 1);
    until = e.t + P_DURATION;
    if (e.attack && stacks >= P_MAX) claws++;
  }
  area += stacks * Math.max(0, Math.min(w.duration, until) - last);
  return { claws, stacks: w.duration > 0 ? area / w.duration : 0 };
}
/** Frenzied Maul hits on a Wounded target (8 s after a previous one). */
function bites(w: AnalyticWindow) {
  const ws = w.castTimes?.W;
  if (!ws) return 1;
  if (!ws.length) return 0;
  return ws.filter((t, i) => i > 0 && t - ws[i - 1] <= W_MARK_DURATION).length / ws.length;
}

const effect: Effect = {
  id: ID,
  name: 'Volibear',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => [{ source: 'Passive · Lightning Claws', magic: storm(w).claws * clawsDamage(ctx.sheet), onHit: true }],
    stats: (ctx, w) => {
      const mods = [];
      const s = storm(w).stacks;
      if (s > 0) mods.push({ stat: 'attackSpeed' as const, op: 'add' as const, value: s * (P_AS + P_AS_AP * ctx.sheet.total.ap), kind: 'buff' as const, source: 'The Relentless Storm' });
      const r = ctx.rank('R');
      const up = r > 0 ? uptime(w.castsBySlot.R ?? 0, w, R_DURATION) : 0;
      if (up > 0) mods.push({ stat: 'health' as const, op: 'add' as const, value: up * rankValue(R_HEALTH, r), kind: 'buff' as const, source: 'Stormbringer' });
      return mods;
    },
  },
  options: [
    {
      id: 'eShield',
      label: 'Sky Splitter (E) shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
      help: 'Shield of 14% max health (+75% AP) for 3 s when Volibear stands in his own bolt.',
    },
    {
      id: 'rHealth',
      label: 'Stormbringer (R) bonus health in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Lightning Claws only hits the target (its chain to nearby enemies is not counted).',
  ],
  hooks: {
    onAttack(sim, h) {
      // Attacks and Frenzied Maul (which applies on-hit) generate a stack; the hit reaching 5 is empowered.
      if (addStormStack(sim) >= P_MAX)
        h.addOnHit(hit(ID, 'P', 'Passive · Lightning Claws', 'magic', clawsDamage(sim.sheet), ['onHit']));
      const st = sim.state(qState);
      if (!st.pending || !h.basic) return;
      st.pending = false;
      // The attack can crit; the bonus damage can't (wiki).
      h.basic.flat += qBonus(sim.rank('Q'), sim.sheet);
      h.basic.source = 'Q · Thundering Smash';
      h.basic.spell = true; // also spell damage: triggers spell effects (wiki)
      sim.applyCC('stun', Q_STUN);
      // The empowered attack doesn't start the attack timer (wiki: effectively a double reset).
      sim.resetAttack();
      startQCooldown(sim, st.castAt);
    },
  },
  defense(ctx) {
    let shield = 0;
    let health = 0;
    const lines: string[] = [];
    if (ctx.opt<boolean>('eShield') && ctx.rank('E') > 0) {
      const s = E_SHIELD_HP * ctx.sheet.total.health + E_SHIELD_AP * ctx.sheet.total.ap;
      shield += s;
      lines.push(`Sky Splitter shield: ${fmt(s)}`);
    }
    if (ctx.opt<boolean>('rHealth') && ctx.rank('R') > 0) {
      const h = rankValue(R_HEALTH, ctx.rank('R'));
      health += h;
      lines.push(`Stormbringer bonus health: ${fmt(h)}`);
    }
    if (!shield && !health) return undefined;
    return { shield, health, describe: () => lines };
  },
};

export const volibear: ChampionKit = {
  key: 'Volibear',
  effect,
  passive: {
    name: 'The Relentless Storm',
    icon: kitIcon('Volibear', 'P'),
    describe(sheet) {
      const as = P_AS + P_AS_AP * sheet.total.ap;
      return [
        `Attacks and ability hits: +${fmt(as, 1)}% attack speed per stack (5 stacks, 6 s)`,
        `At 5 stacks, attacks deal +${fmt(clawsDamage(sheet))} magic damage (Lightning Claws)`,
      ];
    },
  },
  defaultMaxOrder: ['W', 'E', 'Q'],
  defaultCombo: ['Q', 'AA', 'W', 'E', 'AA', 'R', 'AA', 'AA', 'W'],
  defaultPriority: ['R', 'Q', 'AA', 'W', 'E'],
  abilities: {
    // "Volibear gains move speed for 4 s. His next attack deals 10–50 (+160% bonus AD) bonus
    // physical damage and stuns for 1 s. Resets the attack timer." Cooldown 12–10 s, post-effect.
    Q: {
      slot: 'Q',
      name: 'Thundering Smash',
      icon: kitIcon('Volibear', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => 0,
      analytic: {
        // The next attack's bonus (counted even with no attack after it).
        damage: (rank, ctx) => [{ source: 'Q · Thundering Smash', physical: qBonus(rank, ctx.sheet), basic: true }],
        cc: 1,
        immobilize: 1,
        resets: 1,
        // Its cooldown starts after the attack.
        cycleExtra: (_rank, ctx) => 0.25 / attacksPerSecond(ctx.sheet),
      },
      cast(sim, rank) {
        const st = sim.state(qState);
        const castAt = sim.t;
        st.pending = true;
        st.castAt = castAt;
        sim.resetAttack();
        // If no attack consumes the empowerment within one attack period (combo without AA,
        // analytical mode), count the bonus damage anyway.
        sim.schedule(Math.min(Q_DURATION, 1 / attacksPerSecond(sim.sheet)), () => {
          if (!st.pending || st.castAt !== castAt) return;
          st.pending = false;
          if (sim.target.targetable) {
            sim.deal(hit(ID, 'Q', 'Q · Thundering Smash', 'physical', qBonus(rank, sim.sheet), ['basic', 'ability']));
            addStormStack(sim);
            sim.applyCC('stun', Q_STUN);
          }
          startQCooldown(sim, castAt);
        });
      },
      describe(rank, sheet) {
        return [`Next attack: +${fmt(qBonus(rank, sheet))} physical (${fmt(rankValue(Q_BASE, rank))} + 160% bonus AD) and a 1 s stun`];
      },
    },
    // "Volibear strikes the target for 5–105 (+110% AD) (+6% bonus health) physical damage,
    // applying on-hit and marking it Wounded for 8 s. Against a Wounded target: 50% (+25% per
    // 100 bonus AD) increased damage, and a heal."
    W: {
      slot: 'W',
      name: 'Frenzied Maul',
      icon: kitIcon('Volibear', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: () => W_CAST,
      analytic: {
        damage: (rank, ctx, w) => {
          const b = bites(w);
          return [
            { source: 'W · Frenzied Maul', physical: (1 - b) * wDamage(rank, ctx.sheet) },
            { source: 'W · Frenzied Maul (bite)', physical: b * wDamage(rank, ctx.sheet) * wWoundMult(ctx.sheet) },
          ];
        },
        attacks: 1,
        restore: (rank, ctx, w) => {
          const missing = Math.max(0, 1 - ctx.setting<number>('selfHealthPct') / 100) * ctx.sheet.total.health;
          return [{ type: 'heal', amount: bites(w) * ([20, 35, 50, 65, 80][rank - 1] + [0.08, 0.11, 0.14, 0.17, 0.2][rank - 1] * missing) }];
        },
      },
      cast(sim, rank) {
        sim.schedule(W_CAST, () => {
          if (!sim.target.targetable) return;
          const wounded = sim.target.hasDebuff(W_MARK);
          const raw = wDamage(rank, sim.sheet) * (wounded ? wWoundMult(sim.sheet) : 1);
          sim.strike(hit(ID, 'W', wounded ? 'W · Frenzied Maul (bite)' : 'W · Frenzied Maul', 'physical', raw), { isAttack: false }); // applies on-hit; not a basic attack
          sim.target.setDebuff(W_MARK, W_MARK_DURATION);
          if (wounded) heal(sim, 'Volibear', 'W', 'W · Frenzied Maul', [20, 35, 50, 65, 80][rank - 1] + [0.08, 0.11, 0.14, 0.17, 0.2][rank - 1] * missingHealth(sim));
        });
      },
      describe(rank, sheet) {
        const d = wDamage(rank, sheet);
        return [
          `Physical damage: ${fmt(d)} (applies on-hit)`,
          `Against a Wounded target: ${fmt(d * wWoundMult(sheet))} (×${fmt(wWoundMult(sheet), 2)})`,
        ];
      },
    },
    // "After 2 s, a lightning bolt deals 80–200 (+70% AP) (+11–15% target max health) magic
    // damage. Volibear in the blast gains a shield of 14% max health (+75% AP) for 3 s."
    E: {
      slot: 'E',
      name: 'Sky Splitter',
      icon: kitIcon('Volibear', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet, ctx.target.maxHealth) }),
        aoe: true,
        cc: 1,
        restore: (_rank, ctx) => [{ type: 'shield', amount: E_SHIELD_HP * ctx.sheet.total.health + E_SHIELD_AP * ctx.sheet.total.ap, inEhp: ctx.opt<boolean>('eShield') }],
      },
      cast(sim, rank) {
        sim.schedule(E_DELAY, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Sky Splitter', 'magic', eDamage(rank, sim.sheet, sim.target.maxHp), ['ability', 'aoe']));
          addStormStack(sim);
          sim.applyCC('slow', 2);
          shield(sim, 'Volibear', 'E', 'E · Sky Splitter', E_SHIELD_HP * sim.sheet.total.health + E_SHIELD_AP * sim.sheet.total.ap, { inEhp: sim.opt<boolean>(ID, 'eShield') });
        });
      },
      describe(rank, sheet, target) {
        return [
          `Magic damage: ${fmt(eDamage(rank, sheet, target.maxHealth))} (${fmt(rankValue(E_BASE, rank))} + 70% AP + ${fmt(rankValue(E_MAX_HP, rank) * 100)}% max health) after 2 s`,
          `Shield: ${fmt(E_SHIELD_HP * sheet.total.health + E_SHIELD_AP * sheet.total.ap)}`,
        ];
      },
    },
    // "Volibear leaps over 1 s, gaining 175/350/525 bonus health for 12 s. Enemies in the
    // epicenter take 300/500/700 (+250% bonus AD) (+125% AP) physical damage."
    R: {
      slot: 'R',
      name: 'Stormbringer',
      icon: kitIcon('Volibear', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_LEAP,
      analytic: { damage: (rank, ctx) => ({ physical: rDamage(rank, ctx.sheet) }), aoe: true, cc: 1, dash: 1 },
      cast(sim, rank) {
        sim.setBuff(R_BUFF, [{ stat: 'health', op: 'add', value: rankValue(R_HEALTH, rank), kind: 'buff', source: 'Stormbringer' }], R_DURATION);
        sim.dash();
        sim.schedule(R_LEAP, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Stormbringer', 'physical', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          addStormStack(sim);
          sim.applyCC('slow', 1);
        });
      },
      describe(rank, sheet) {
        return [
          `Physical damage: ${fmt(rDamage(rank, sheet))} (${fmt(rankValue(R_BASE, rank))} + 250% bonus AD + 125% AP)`,
          `+${fmt(rankValue(R_HEALTH, rank))} bonus health for 12 s`,
        ];
      },
    },
  },
};
