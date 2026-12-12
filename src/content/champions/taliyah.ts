/**
 * Taliyah — values from CommunityDragon taliyah.bin.json (reference/kits/Taliyah.json, 16.24),
 * mechanics from the League Wiki.
 */
import { simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Taliyah';

const Q_BASE = [55, 72.5, 90, 107.5, 125];
const Q_AP = 0.5;
const Q_EXTRA = 0.4; // further shards on the same target deal 40%
const Q_BOULDER = 1.8; // empowered: one boulder for 180%
const Q_CD = [7, 6, 5, 4, 3];
const Q_WORKED_CD = 0.5; // Worked Ground: 50% reduced cooldown, at least 0.75 s
const Q_WORKED_MIN = 0.75;
const Q_CAST = 0.25;
const Q_SHARDS = 5;
const Q_VOLLEY = 1.5; // shards fire over 1.5 s after the cast time
const Q_TRAVEL = 0.15;
const W_CD = [14, 12.5, 11, 9.5, 8];
const W_CAST = 0.25;
const W_ERUPT = 0.792; // from the start of the cast
const W_AIRBORNE = 1;
const E_BASE = [70, 115, 160, 205, 250];
const E_AP = 0.7;
const E_MINE = [30, 45, 60, 75, 90];
const E_MINE_AP = 0.3;
const E_MINE_FALLOFF = 0.25; // each further stone deals 25% less (max 4 stones: 250% total)
const E_MAX_STONES = 4;
const E_CD = 14;
const E_CAST = 0.25;
const E_ROWS = 0.17 * 5; // six rows, 0.17 s apart
const E_SCATTER = 0.35; // target in the middle rows
const E_STONES_LAST = 4;
const E_STUN = 0.75;
const R_CD = [180, 150, 120];

const rock = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_AP * s.total.ap;
/** Threaded Volley: first shard 100%, each further shard 40%. */
export const volley = (rank: number, s: StatSheet, shards: number) => rock(rank, s) * (1 + Q_EXTRA * (shards - 1));
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_AP * s.total.ap;
const mine = (rank: number, s: StatSheet) => rankValue(E_MINE, rank) + E_MINE_AP * s.total.ap;
/** Total detonation damage for n stones: 100% + 75% + 50% + 25%. */
export const detonation = (rank: number, s: StatSheet, stones: number) => {
  let mult = 0;
  for (let i = 0; i < Math.min(E_MAX_STONES, stones); i++) mult += 1 - E_MINE_FALLOFF * i;
  return mine(rank, s) * mult;
};

/** Worked Ground alternation and the current Unraveled Earth field. */
const st = simState(() => ({ worked: false, fieldFrom: Infinity, fieldUntil: -Infinity }));

const qMode = (sim: SimApi) => sim.opt<string>(ID, 'qGround');

const qModeOf = (ctx: AnalyticContext) => ctx.opt<string>('qGround');
const shardsOf = (ctx: AnalyticContext) => Math.max(1, Math.min(Q_SHARDS, Math.round(ctx.opt<number>('qShards'))));
/** Share of Threaded Volley casts that are boulders (Worked Ground). */
const boulders = (ctx: AnalyticContext) => (qModeOf(ctx) === 'worked' ? 1 : qModeOf(ctx) === 'alternate' ? 0.5 : 0);
/** Share of Seismic Shove casts throwing the target through stones: right after Unraveled Earth. */
function detonations(w: AnalyticWindow) {
  const ws = w.castTimes?.W;
  const es = w.castTimes?.E;
  if (!ws) return Math.min(1, (w.castsBySlot.E ?? 0) / Math.max(1e-9, w.castsBySlot.W ?? 0));
  let used = -Infinity;
  let n = 0;
  for (const t of ws) {
    const e = (es ?? []).filter((x) => x + E_CAST <= t + W_ERUPT && t + W_ERUPT <= x + E_CAST + E_ROWS + E_STONES_LAST && x > used);
    if (e.length) {
      n++;
      used = e[e.length - 1];
    }
  }
  return n / Math.max(1, ws.length);
}

const effect: Effect = {
  id: ID,
  name: 'Taliyah',
  kind: 'kit',
  options: [
    {
      id: 'qShards',
      label: 'Threaded Volley shards hitting the target',
      type: 'number',
      default: 3,
      min: 1,
      max: 5,
      step: 1,
      affects: ['damage'],
    },
    {
      id: 'qGround',
      label: 'Threaded Volley ground',
      type: 'select',
      default: 'fresh',
      choices: [
        { value: 'fresh', label: 'Fresh ground (volley)' },
        { value: 'alternate', label: 'Alternate volley / Worked Ground boulder' },
        { value: 'worked', label: 'Always Worked Ground (boulder)' },
      ],
      affects: ['damage'],
      help: 'On Worked Ground Q throws one boulder (180%) with a 50% shorter cooldown.',
    },
    {
      id: 'stones',
      label: 'Stones detonated when Seismic Shove throws the target through Unraveled Earth',
      type: 'number',
      default: 2,
      min: 0,
      max: 4,
      step: 1,
      affects: ['damage'],
    },
  ],
  notes: ['Stones detonate only when Seismic Shove throws the target through them (not from enemy dashes).'],
};

export const taliyah: ChampionKit = {
  key: 'Taliyah',
  effect,
  passive: {
    name: 'Rock Surfing',
    icon: kitIcon('Taliyah', 'P'),
    describe(_sheet, level) {
      const ms = level >= 15 ? 40 : level >= 12 ? 25 : level >= 9 ? 15 : 10;
      return [`${ms}% bonus movement speed near terrain.`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['E', 'W', 'Q', 'AA'],
  defaultPriority: ['E', 'W', 'Q', 'AA'],
  abilities: {
    // Threaded Volley: "fires 5 shards over 1.5 s, the first dealing 55–125 (+50% AP) magic damage
    // and further ones 40%. On Worked Ground: one boulder for 180% (99–225 (+90% AP)), 50%
    // reduced cooldown (min 0.75 s)."
    Q: {
      slot: 'Q',
      name: 'Threaded Volley',
      icon: kitIcon('Taliyah', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx) => {
          const b = boulders(ctx);
          return [
            { source: 'Q · Threaded Volley', magic: (1 - b) * volley(rank, ctx.sheet, shardsOf(ctx)) },
            { source: 'Q · Boulder', magic: b * Q_BOULDER * rock(rank, ctx.sheet), aoe: true },
          ];
        },
        hits: (_rank, ctx) => (1 - boulders(ctx)) * shardsOf(ctx) + boulders(ctx),
        lockout: (_rank, ctx) => Q_CAST + (1 - boulders(ctx)) * Q_VOLLEY,
        // Worked Ground halves the cooldown (at least 0.75 s).
        period: (rank, ctx, cd) => {
          const b = boulders(ctx);
          const haste = ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste;
          const worked = Math.max(Q_WORKED_MIN, (rankValue(Q_CD, rank) * Q_WORKED_CD * 100) / (100 + haste));
          return (1 - b) * cd + b * worked;
        },
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const mode = qMode(sim);
        const boulder = mode === 'worked' || (mode === 'alternate' && s.worked);
        s.worked = mode === 'alternate' && !boulder; // a volley leaves Worked Ground behind
        if (boulder) {
          const haste = sim.sheet.total.abilityHaste + sim.sheet.total.basicAbilityHaste;
          sim.setCooldownRemaining('Q', Math.max(Q_WORKED_MIN, (rankValue(Q_CD, rank) * Q_WORKED_CD * 100) / (100 + haste)));
          sim.schedule(Q_CAST + Q_TRAVEL, () => {
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'Q', 'Q · Boulder', 'magic', Q_BOULDER * rock(rank, sim.sheet), ['ability', 'aoe']));
            sim.applyCC('slow', 1.5);
          });
          return;
        }
        // Taliyah moves freely but can't attack while the volley fires.
        sim.blockAttacks(Q_CAST + Q_VOLLEY);
        const shards = Math.max(1, Math.min(Q_SHARDS, Math.round(sim.opt<number>(ID, 'qShards'))));
        for (let i = 0; i < shards; i++)
          sim.schedule(Q_CAST + (i * Q_VOLLEY) / (Q_SHARDS - 1) + Q_TRAVEL, () => {
            if (!sim.target.targetable) return;
            const raw = (i === 0 ? 1 : Q_EXTRA) * rock(rank, sim.sheet);
            sim.deal(hit(ID, 'Q', 'Q · Threaded Volley', 'magic', raw));
          });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(rock(rank, sheet))} first shard, ${fmt(Q_EXTRA * rock(rank, sheet))} each further; all 5: ${fmt(volley(rank, sheet, 5))}`,
          `Worked Ground boulder: ${fmt(Q_BOULDER * rock(rank, sheet))}, half cooldown`,
        ];
      },
    },
    // Seismic Shove: "the ground erupts 0.792 s after the cast starts, throwing enemies 400 units
    // (1 s airborne)." No damage; throwing a target through Unraveled Earth detonates its stones.
    W: {
      slot: 'W',
      name: 'Seismic Shove',
      icon: kitIcon('Taliyah', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => W_CAST,
      analytic: {
        damage: (_rank, ctx, w) => {
          const stones = Math.round(ctx.opt<number>('stones'));
          const e = ctx.rank('E');
          return [{ source: 'E · Stone detonation', magic: e > 0 && stones > 0 ? detonations(w) * detonation(e, ctx.sheet, stones) : 0, aoe: true }];
        },
        hits: 1,
        cc: 2,
        immobilize: 2,
      },
      cast(sim) {
        sim.schedule(W_ERUPT, () => {
          if (!sim.target.targetable) return;
          sim.applyCC('knockup', W_AIRBORNE);
          const s = sim.state(st);
          const stones = Math.round(sim.opt<number>(ID, 'stones'));
          if (sim.t < s.fieldFrom - 1e-9 || sim.t > s.fieldUntil + 1e-9 || stones <= 0) return;
          s.fieldUntil = -Infinity; // stones detonate once per target per cast
          const rank = sim.rank('E');
          sim.schedule(W_AIRBORNE / 2, () => {
            if (sim.target.targetable)
              sim.deal(hit(ID, 'E', 'E · Stone detonation', 'magic', detonation(rank, sim.sheet, stones), ['ability', 'aoe']));
          });
          sim.schedule(W_AIRBORNE, () => {
            if (sim.target.targetable) sim.applyCC('stun', E_STUN);
          });
        });
      },
      describe() {
        return ['Throws enemies 400 units (1 s airborne); through Unraveled Earth it detonates the stones.'];
      },
    },
    // Unraveled Earth: "scatters stones, dealing 70–250 (+70% AP) magic damage. Stones last 4 s;
    // enemies dashing or thrown through them detonate up to 4 for 30–90 (+30% AP) each, 25% less
    // per stone, and are stunned for 0.75 s."
    E: {
      slot: 'E',
      name: 'Unraveled Earth',
      icon: kitIcon('Taliyah', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => E_CD,
      lockout: () => E_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        const s = sim.state(st);
        s.fieldFrom = sim.t + E_CAST;
        s.fieldUntil = sim.t + E_CAST + E_ROWS + E_STONES_LAST;
        sim.schedule(E_CAST + E_SCATTER, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'E', 'E · Unraveled Earth', 'magic', eDamage(rank, sim.sheet), ['ability', 'aoe']));
          sim.applyCC('slow', 1);
        });
      },
      describe(rank, sheet) {
        return [
          `Magic damage: ${fmt(eDamage(rank, sheet))}`,
          `Stone detonation: ${fmt(mine(rank, sheet))} first stone, up to ${fmt(detonation(rank, sheet, 4))} (4 stones), 0.75 s stun`,
        ];
      },
    },
    // Weaver's Wall: "raises a long wall and surfs it." No damage.
    R: {
      slot: 'R',
      name: "Weaver's Wall",
      icon: kitIcon('Taliyah', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 1,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Raises a wall and surfs it (no damage).'];
      },
    },
  },
};
