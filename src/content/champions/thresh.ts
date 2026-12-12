/**
 * Thresh — values from CommunityDragon thresh.bin.json (reference/kits/Thresh.json, 16.24),
 * mechanics from the League Wiki.
 */
import { simState, type ChampionKit, type Effect, type OptionValue, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon, shield } from './shared';

const ID = 'kit:Thresh';

const Q_BASE = [100, 150, 200, 250, 300];
const Q_CD = [19, 16.5, 14, 11.5, 9];
const Q_CAST = 0.5;
const Q_HIT_REFUND = 2; // seconds off the current cooldown on hit
const W_SHIELD = [50, 70, 90, 110, 130];
const W_SHIELD_PER_SOUL = 2;
const W_CD = [21, 20, 19, 18, 17];
const E_BASE = [65, 110, 155, 200, 245];
const E_CD = [13, 12.25, 11.5, 10.75, 10];
const E_CAST = 0.3889; // wiki; effects start at the beginning of the cast
const E_PASSIVE_RATIO = [0.9, 1.2, 1.5, 1.8, 2.1]; // × total AD (bin formula; the wiki is unclear on total vs bonus)
const E_PER_SOUL = 1.7;
const E_FULL_CHARGE = 10;
const R_BASE = [200, 350, 500];
const R_CD = [120, 100, 80];
const R_CAST = 0.45;

/** Souls from the options: a rate × the game time setting, or a fixed count. */
function soulsFor(opt: <T extends OptionValue>(id: string) => T, gameMinute: number) {
  const n = opt<string>('soulMode') === 'fixed' ? opt<number>('souls') : opt<number>('soulsPerMinute') * gameMinute;
  return Math.max(0, Math.floor(n));
}

/** Souls' AP is Thresh's only 'kit' AP, so the sheet carries the soul count. */
const soulsOf = (sheet: StatSheet) => sheet.flatByKind.kit?.ap ?? 0;

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.9 * s.total.ap;
const wShield = (rank: number, souls: number) => rankValue(W_SHIELD, rank) + W_SHIELD_PER_SOUL * souls;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + 0.6 * s.total.ap;
/** Flay's empowered attack at a charge fraction (0..1): 1.7 per soul + charge × 90–210% AD. */
export const flayDamage = (rank: number, s: StatSheet, charge: number) =>
  E_PER_SOUL * soulsOf(s) + Math.min(1, Math.max(0, charge)) * rankValue(E_PASSIVE_RATIO, rank) * s.total.ad;
const rDamage = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + s.total.ap;

/** When Flay's charge last reset (an attack landed). */
const flayState = simState((sim) => ({ lastAttack: sim.opt<boolean>(ID, 'flayCharged') ? -Infinity : sim.t }));

/** Flay's charge per attack: the time since the previous one over 10 s. */
function flayCharge(ctx: AnalyticContext, w: AnalyticWindow) {
  const ts = w.autoTimes;
  if (!ts) return w.autos > 0 ? Math.min(1, w.duration / w.autos / E_FULL_CHARGE) : 0;
  if (!ts.length) return 0;
  let prev = ctx.opt<boolean>('flayCharged') ? -Infinity : 0;
  let sum = 0;
  for (const t of ts) {
    sum += Math.min(1, (t - prev) / E_FULL_CHARGE);
    prev = t;
  }
  return sum / ts.length;
}

const effect: Effect = {
  id: ID,
  name: 'Thresh',
  kind: 'kit',
  analytic: {
    damage: (ctx, w) => {
      const r = ctx.rank('E');
      return r > 0 ? [{ source: 'E · Flay empowered attack', magic: w.autos * flayDamage(r, ctx.sheet, flayCharge(ctx, w)), onHit: true }] : [];
    },
  },
  assumptions: ['gameMinute'],
  options: [
    {
      id: 'soulMode',
      label: 'Damnation souls',
      type: 'select',
      default: 'time',
      choices: [
        { value: 'time', label: 'From game time' },
        { value: 'fixed', label: 'Fixed number' },
      ],
      affects: ['damage', 'ehp'],
      help: 'Each soul gives 1 armor and 1 AP, +2 lantern shield and +1.7 Flay damage. "From game time" uses souls per minute × the game time setting.',
    },
    {
      id: 'soulsPerMinute',
      label: 'Souls per minute (from game time)',
      type: 'number',
      default: 1.5,
      min: 0,
      max: 5,
      step: 0.1,
      affects: ['damage', 'ehp'],
    },
    {
      id: 'souls',
      label: 'Souls (fixed number)',
      type: 'number',
      default: 40,
      min: 0,
      max: 300,
      step: 1,
      affects: ['damage', 'ehp'],
    },
    {
      id: 'flayCharged',
      label: 'Flay fully charged at the start of the fight',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Flay charges over 10 s without attacking; each attack resets it, so later attacks get the charge built since the previous one.',
    },
    {
      id: 'qRecast',
      label: 'Recast Death Sentence (leap to the target)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Without the recast, Thresh can\'t attack for 1.5 s while the target is Shackled.',
    },
    {
      id: 'lanternShield',
      label: 'Dark Passage shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Flay charges linearly over 10 s since the last attack.',
    'The Death Sentence recast leaps at once on hit, after which Thresh can attack.',
    'Death Sentence and The Box hit at the end of their cast (no travel time; the target breaks a wall at once).',
  ],
  modifiers: (ctx) => {
    const n = soulsFor(ctx.opt, ctx.gameMinute);
    return [
      { stat: 'armor', op: 'add', value: n, kind: 'kit', source: 'Damnation' },
      { stat: 'ap', op: 'add', value: n, kind: 'kit', source: 'Damnation' },
    ];
  },
  hooks: {
    onAttack(sim, h) {
      const rank = sim.rank('E');
      if (!h.basic || rank <= 0) return;
      const st = sim.state(flayState);
      const charge = (sim.t - st.lastAttack) / E_FULL_CHARGE;
      st.lastAttack = sim.t;
      // The bonus damage can't crit (the attack itself still can).
      h.addOnHit(hit(ID, 'E', 'E · Flay empowered attack', 'magic', flayDamage(rank, sim.sheet, charge), ['onHit']));
    },
  },
  defense(ctx) {
    const rank = ctx.rank('W');
    if (!ctx.opt<boolean>('lanternShield') || rank <= 0) return undefined;
    const shield = wShield(rank, soulsOf(ctx.sheet));
    return { shield, describe: () => [`Dark Passage shield: ${fmt(shield)}`] };
  },
};

export const thresh: ChampionKit = {
  key: 'Thresh',
  effect,
  passive: {
    name: 'Damnation',
    icon: kitIcon('Thresh', 'P'),
    describe(sheet) {
      const n = soulsOf(sheet);
      return [`${fmt(n)} souls: +${fmt(n)} armor and +${fmt(n)} AP`, 'Thresh gains no armor from levels.'];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['Q', 'AA', 'E', 'R', 'AA'],
  defaultPriority: ['R', 'Q', 'E', 'AA', 'W'],
  abilities: {
    // Death Sentence: "throws his scythe, dealing 100–300 (+90% AP) magic damage and stunning the
    // first enemy hit for 1.5 s; hitting reduces the cooldown by 2 s. Recast: leaps to the enemy."
    Q: {
      slot: 'Q',
      name: 'Death Sentence',
      icon: kitIcon('Thresh', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }),
        cc: 1,
        immobilize: 1,
        dash: 1,
        // A hit takes 2 s off it.
        period: (_rank, _ctx, cd) => Math.max(Q_CAST, cd - Q_HIT_REFUND),
      },
      cast(sim, rank) {
        sim.schedule(Q_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Death Sentence', 'magic', qDamage(rank, sim.sheet)));
          sim.applyCC('stun', 1.5);
          sim.setCooldownRemaining('Q', sim.cooldownRemaining('Q') - Q_HIT_REFUND);
          // Shackled: no attacks for 1.5 s, unless Thresh leaps to the target (recast).
          if (sim.opt<boolean>(ID, 'qRecast')) sim.dash();
          else sim.blockAttacks(1.5);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}; cooldown −${Q_HIT_REFUND} s on hit`];
      },
    },
    // Dark Passage: "throws a lantern; Thresh and the first ally to reach it are shielded for
    // 50–130 (+2 per soul) for 4 s." Shield counted in eHP.
    W: {
      slot: 'W',
      name: 'Dark Passage',
      icon: kitIcon('Thresh', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => {
          const amount = wShield(rank, soulsOf(ctx.sheet));
          return [
            { type: 'shield', amount, inEhp: ctx.opt<boolean>('lanternShield') },
            { type: 'shield', amount, ally: true },
          ];
        },
      },
      cast(sim, rank) {
        const amount = wShield(rank, soulsOf(sim.sheet));
        shield(sim, 'Thresh', 'W', 'W · Dark Passage', amount, { inEhp: sim.opt<boolean>(ID, 'lanternShield') });
        shield(sim, 'Thresh', 'W', 'W · Dark Passage', amount, { ally: true });
      },
      describe(rank, sheet) {
        return [`Shield: ${fmt(wShield(rank, soulsOf(sheet)))} for 4 s`];
      },
    },
    // Flay: "Passive: attacks deal 1.7 per soul bonus magic damage, plus up to 90–210% AD,
    // charging over 10 s without attacking. Active: deals 65–245 (+60% AP) magic damage and
    // knocks enemies back."
    E: {
      slot: 'E',
      name: 'Flay',
      icon: kitIcon('Thresh', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 2, immobilize: 1 },
      cast(sim, rank) {
        if (!sim.target.targetable) return;
        sim.deal(hit(ID, 'E', 'E · Flay', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
        sim.applyCC('knockup', 0.25);
        sim.applyCC('slow', 1);
      },
      describe(rank, sheet) {
        return [
          `Active: ${fmt(eDamage(rank, sheet))} magic damage`,
          `Passive: ${fmt(flayDamage(rank, sheet, 0))} to ${fmt(flayDamage(rank, sheet, 1))} magic on-hit (full after 10 s)`,
        ];
      },
    },
    // The Box: "creates walls; the first wall an enemy champion breaks deals 200–500 (+100% AP)
    // magic damage and slows by 99% for 2 s."
    R: {
      slot: 'R',
      name: 'The Box',
      icon: kitIcon('Thresh', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.schedule(R_CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · The Box', 'magic', rDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 2);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(rDamage(rank, sheet))} (first wall broken)`];
      },
    },
  },
};
