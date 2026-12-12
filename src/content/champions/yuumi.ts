/**
 * Yuumi — numbers from CommunityDragon game data (reference/kits/Yuumi.json, 16.24), mechanics
 * from the League Wiki (Template:Data_Yuumi/*).
 */
import { simState, type ChampionKit, type Effect, type Modifier, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { heal, hit, kitIcon, shield } from './shared';

const ID = 'kit:Yuumi';

// Prowling Projectile (6 ranks)
const Q_BASE = [60, 95, 130, 165, 200, 235];
const Q_ENHANCED = [80, 135, 190, 245, 300, 355];
const Q_CD = 6.5;
const Q_FLIGHT = 0.6; // unattached: ~570 units at 950 speed
const Q_STEER = 1.35; // attached: steered for 1.35 s, then accelerates
const Q_ACCEL = 0.25; // estimated time to the target after accelerating (1650 speed)

// Zoomies
const E_CD = 10;
const E_SHIELD = [65, 90, 115, 140, 165];
const E_AS = [25, 27.5, 30, 32.5, 35];
const E_AS_PER_AP = 0.08;
const E_DURATION = 3;

// Final Chapter
const R_BASE = [75, 125, 175];
const R_CD = [120, 110, 100];
const R_CHANNEL = 3.5;
const R_WAVES = 5;
const R_FIRST = 0.25; // YuumiRMissile cast time
const R_INTERVAL = 0.75;
const R_LATER = 0.25; // later waves deal 25% to an enemy already hit

const attached = (sim: SimApi) => sim.opt<boolean>(ID, 'attached');
const qEnhanced = (sim: SimApi) => attached(sim) && sim.opt<boolean>(ID, 'qEnhanced');
const qDamage = (rank: number, sheet: StatSheet, enhanced: boolean) =>
  enhanced ? rankValue(Q_ENHANCED, rank) + 0.3 * sheet.total.ap : rankValue(Q_BASE, rank) + 0.2 * sheet.total.ap;
const eAttackSpeed = (rank: number, sheet: StatSheet) => rankValue(E_AS, rank) + E_AS_PER_AP * sheet.total.ap;
const eShield = (rank: number, sheet: StatSheet) => rankValue(E_SHIELD, rank) + 0.4 * sheet.total.ap;
const rDamage = (rank: number, sheet: StatSheet) => rankValue(R_BASE, rank) + 0.25 * sheet.total.ap;

/** Feline Friendship heal: 20–110 (by level) (+30% AP); cooldown 20 s at level 1 to 8 s at 13. */
const pHeal = (sheet: StatSheet) => 20 + (90 / 17) * (Math.min(18, sheet.level) - 1) + 0.3 * sheet.total.ap;
const pCooldown = (level: number) => Math.max(8, 21 - level);

// You and Me!, Best Friend bonus (attached to the Best Friend): Yuumi gains 4–8% heal and shield
// power (W rank), and the Best Friend's attacks heal them for 3–7 (+3% AP), with her power.
const W_POWER = [4, 5, 6, 7, 8];
const W_ON_HIT = [3, 4, 5, 6, 7];
const W_ON_HIT_AP = 0.03;
const bestFriend = (sim: SimApi) => attached(sim) && sim.opt<boolean>(ID, 'bestFriend');

/** Final Chapter channel end (Prowling Projectile is disabled meanwhile); Feline Friendship ready. */
const st = simState(() => ({ channelUntil: -1, pReadyAt: 0 }));

/**
 * Feline Friendship: periodically an attack or Prowling Projectile hit on a champion heals Yuumi,
 * and her ally for the same amount when attached.
 */
function felineFriendship(sim: SimApi) {
  const s = sim.state(st);
  if (sim.t + 1e-9 < s.pReadyAt) return;
  s.pReadyAt = sim.t + pCooldown(sim.level);
  const amount = pHeal(sim.sheet);
  heal(sim, 'Yuumi', 'P', 'P · Feline Friendship', amount);
  if (attached(sim)) heal(sim, 'Yuumi', 'P', 'P · Feline Friendship', amount, { ally: true });
}

const attachedOf = (ctx: AnalyticContext) => ctx.opt<boolean>('attached');
const wavesOf = (ctx: AnalyticContext) => Math.max(1, Math.min(R_WAVES, Math.round(ctx.opt<number>('rWaves'))));
/** Feline Friendship: Prowling Projectile hits, attacks and (attached) Final Chapter waves, on its cooldown. */
function friendships(ctx: AnalyticContext, w: AnalyticWindow) {
  const cd = pCooldown(ctx.level);
  if (!w.castTimes) return Math.min(w.autos + (w.castsBySlot.Q ?? 0) + (attachedOf(ctx) ? wavesOf(ctx) * (w.castsBySlot.R ?? 0) : 0), w.duration / cd);
  const ts = [...(w.autoTimes ?? []), ...(w.castTimes.Q ?? []).map((t) => t + (attachedOf(ctx) ? Q_STEER + Q_ACCEL : Q_FLIGHT))];
  if (attachedOf(ctx)) for (const t of w.castTimes.R ?? []) for (let i = 0; i < wavesOf(ctx); i++) ts.push(t + R_FIRST + i * R_INTERVAL);
  let ready = 0;
  let n = 0;
  for (const t of ts.sort((a, b) => a - b))
    if (t >= ready) {
      n++;
      ready = t + cd;
    }
  return n;
}

const effect: Effect = {
  id: ID,
  name: 'Yuumi',
  kind: 'kit',
  analytic: {
    // Attached, Yuumi doesn't attack.
    adjust: (ctx, w) => {
      if (!attachedOf(ctx)) return;
      w.attacks = Math.max(0, w.attacks - w.autos);
      w.autos = 0;
      if (w.autoTimes) w.autoTimes = [];
      if (w.attackTimes) w.attackTimes = [];
      if (w.attackWeights) w.attackWeights = [];
      if (w.attackHits) w.attackHits = [];
      if (w.presses) w.presses = w.presses.filter((p) => p.a !== 'AA');
    },
    restore: (ctx, w) => {
      const amount = friendships(ctx, w) * pHeal(ctx.sheet);
      const out = [{ type: 'heal' as const, source: 'P · Feline Friendship', amount }];
      if (attachedOf(ctx)) out.push({ type: 'heal' as const, source: 'P · Feline Friendship', amount, ally: true } as never);
      // The Best Friend: healing on the ally's attacks.
      const r = ctx.rank('W');
      const aps = ctx.opt<number>('allyAttacks');
      if (attachedOf(ctx) && ctx.opt<boolean>('bestFriend') && r > 0 && aps > 0) {
        const n = w.fresh ? Math.floor(w.duration * aps + 1e-9) : w.duration * aps;
        out.push({ type: 'heal' as const, source: 'W · Best Friend', amount: n * (rankValue(W_ON_HIT, r) + W_ON_HIT_AP * ctx.sheet.total.ap), ally: true } as never);
      }
      return out;
    },
  },
  options: [
    {
      id: 'attached',
      label: 'Attached to an ally (You and Me!)',
      type: 'boolean',
      default: true,
      affects: ['damage', 'ehp'],
      help: 'While attached Yuumi can’t attack and Zoomies goes to her ally. Detached she attacks and keeps Zoomies.',
    },
    {
      id: 'qEnhanced',
      label: 'Prowling Projectile flies 1.35 s before hitting (enhanced damage)',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Only while attached: the steered missile accelerates after 1.35 s and deals increased damage.',
    },
    {
      id: 'rWaves',
      label: 'Final Chapter waves that hit the target',
      type: 'number',
      default: R_WAVES,
      min: 1,
      max: R_WAVES,
      step: 1,
      affects: ['damage'],
      help: 'The first wave deals full damage, later ones 25%.',
    },
    {
      id: 'bestFriend',
      label: 'Attached to her Best Friend',
      type: 'boolean',
      default: true,
      affects: ['damage'],
      help: 'Best Friend bonus: Yuumi gains 4–8% heal and shield power and her Best Friend heals on-hit.',
    },
    {
      id: 'allyAttacks',
      label: 'Best Friend’s attacks per second',
      type: 'number',
      default: 1,
      min: 0,
      max: 3,
      step: 0.1,
      affects: ['damage'],
      help: 'Each of the Best Friend’s attacks heals them for 3–7 (+3% AP).',
    },
    {
      id: 'eShield',
      label: 'Zoomies shield in eHP (detached only)',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'While attached Yuumi is untargetable; eHP is shown as if she could be hit.',
    'The Best Friend’s on-hit healing comes at a steady attack rate (option).',
  ],
  modifiers(ctx) {
    const w = ctx.rank('W');
    if (!ctx.opt<boolean>('attached') || !ctx.opt<boolean>('bestFriend') || w <= 0) return [];
    const mods: Modifier[] = [{ stat: 'healShieldPower', op: 'add', value: rankValue(W_POWER, w), kind: 'kit', source: 'Best Friend' }];
    return mods;
  },
  hooks: {
    init(sim) {
      // Attached: no basic attacks at all.
      if (attached(sim)) sim.blockAttacks(1e9);
      const aps = sim.opt<number>(ID, 'allyAttacks');
      const w = sim.rank('W');
      if (bestFriend(sim) && aps > 0 && w > 0) {
        const tick = () => {
          heal(sim, 'Yuumi', 'W', 'W · Best Friend', rankValue(W_ON_HIT, w) + W_ON_HIT_AP * sim.sheet.total.ap, { ally: true });
          sim.schedule(1 / aps, tick, 'periodic');
        };
        sim.schedule(1 / aps, tick, 'periodic');
      }
    },
    onAttack(sim, h) {
      if (h.basic) felineFriendship(sim);
    },
  },
  defense(ctx) {
    const rank = ctx.rank('E');
    if (ctx.opt<boolean>('attached') || !ctx.opt<boolean>('eShield') || rank <= 0) return undefined;
    const shield = eShield(rank, ctx.sheet);
    return { shield, describe: () => [`Zoomies shield: ${fmt(shield)}`] };
  },
};

export const yuumi: ChampionKit = {
  key: 'Yuumi',
  effect,
  passive: {
    name: 'Feline Friendship',
    icon: kitIcon('Yuumi', 'P'),
    describe(sheet) {
      return [`Every ${pCooldown(sheet.level)} s an attack or Prowling Projectile hit on a champion heals Yuumi for ${fmt(pHeal(sheet))} (her ally too when attached)`];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['Q', 'R'],
  defaultPriority: ['R', 'Q', 'E', 'AA'],
  abilities: {
    // "Fires a missile: 60–235 (+20% AP) magic damage to the first enemy hit. Attached: steered for
    // up to 1.35 s, then accelerates, dealing 80–355 (+30% AP) instead." Cooldown starts post-effect
    // when attached.
    Q: {
      slot: 'Q',
      name: 'Prowling Projectile',
      icon: kitIcon('Yuumi', 'Q'),
      maxRank: 6,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      canCast: (sim) => sim.t >= sim.state(st).channelUntil,
      lockout: (_rank, _sheet, sim) => (sim && attached(sim) ? Q_STEER : 0),
      analytic: {
        damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet, attachedOf(ctx) && ctx.opt<boolean>('qEnhanced')) }),
        cc: 1,
        lockout: (_rank, ctx) => (attachedOf(ctx) ? Q_STEER : 0),
        cycleExtra: (_rank, ctx) => (attachedOf(ctx) ? Q_STEER + Q_ACCEL : 0),
      },
      cast(sim, rank) {
        const isAttached = attached(sim);
        const enhanced = qEnhanced(sim);
        const flight = isAttached ? Q_STEER + Q_ACCEL : Q_FLIGHT;
        if (isAttached) sim.setCooldownRemaining('Q', sim.cooldownRemaining('Q') + flight); // post-effect
        sim.schedule(flight, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'Q', 'Q · Prowling Projectile', 'magic', qDamage(rank, sim.sheet, enhanced)));
          sim.applyCC('slow', enhanced ? 2 : 1);
          felineFriendship(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet, false))}; enhanced (attached, 1.35 s flight): ${fmt(qDamage(rank, sheet, true))}`];
      },
    },
    // "Dashes to an ally and attaches: untargetable, casts from the ally." No damage.
    W: {
      slot: 'W',
      name: 'You and Me!',
      icon: kitIcon('Yuumi', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      isCast: false,
      cooldown: () => 0,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank, sheet) {
        return [
          'Attach to an ally (set with the “Attached” option).',
          `Best Friend: +${rankValue(W_POWER, rank)}% heal and shield power; their attacks heal them for ${fmt(rankValue(W_ON_HIT, rank) + W_ON_HIT_AP * sheet.total.ap)}`,
        ];
      },
    },
    // "Shields Yuumi for 65–165 (+40% AP) and grants 25–35% (+8% per 100 AP) bonus attack speed for
    // 3 s. Attached: affects the ally instead."
    E: {
      slot: 'E',
      name: 'Zoomies',
      icon: kitIcon('Yuumi', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => E_CD,
      lockout: () => 0,
      analytic: {
        damage: () => ({}),
        hits: 0,
        restore: (rank, ctx) => [attachedOf(ctx) ? { type: 'shield', amount: eShield(rank, ctx.sheet), ally: true } : { type: 'shield', amount: eShield(rank, ctx.sheet), inEhp: ctx.opt<boolean>('eShield') }],
      },
      cast(sim, rank) {
        if (attached(sim)) {
          shield(sim, 'Yuumi', 'E', 'E · Zoomies', eShield(rank, sim.sheet), { ally: true });
          return;
        }
        shield(sim, 'Yuumi', 'E', 'E · Zoomies', eShield(rank, sim.sheet), { inEhp: sim.opt<boolean>(ID, 'eShield') });
        const as = eAttackSpeed(rank, sim.sheet);
        sim.setBuff('yuumi.zoomies', [{ stat: 'attackSpeed', op: 'add', value: as, kind: 'buff', source: 'Zoomies' }], E_DURATION);
      },
      describe(rank, sheet) {
        return [`Shield ${fmt(eShield(rank, sheet))}, +${fmt(eAttackSpeed(rank, sheet), 1)}% attack speed for 3 s (to the ally when attached)`];
      },
    },
    // "Channels 3.5 s, launching 5 waves: 75/125/175 (+25% AP) magic damage; later waves deal 25%
    // to enemies already hit." Post-effect cooldown.
    R: {
      slot: 'R',
      name: 'Final Chapter',
      icon: kitIcon('Yuumi', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      // Zoomies and You and Me! stay castable while channeling; attacks and Q don't.
      lockout: () => 0,
      analytic: {
        // Later waves deal 25% to an enemy already hit.
        damage: (rank, ctx) => ({ magic: rDamage(rank, ctx.sheet) * (1 + R_LATER * (wavesOf(ctx) - 1)) }),
        aoe: true,
        hits: (_rank, ctx) => wavesOf(ctx),
        cc: 1,
        lockout: () => R_CHANNEL,
        cycleExtra: () => R_CHANNEL,
        restore: (rank, ctx) => [{ type: 'heal', amount: wavesOf(ctx) * ([30, 50, 70][rank - 1] + 0.12 * ctx.sheet.total.ap), ally: true }],
      },
      cast(sim, rank) {
        sim.state(st).channelUntil = sim.t + R_CHANNEL;
        sim.blockAttacks(R_CHANNEL);
        sim.setCooldownRemaining('R', sim.cooldownRemaining('R') + R_CHANNEL); // post-effect
        const waves = Math.max(1, Math.min(R_WAVES, Math.round(sim.opt<number>(ID, 'rWaves'))));
        for (let i = 0; i < waves; i++)
          sim.schedule(R_FIRST + i * R_INTERVAL, () => {
            if (!sim.target.targetable) return;
            heal(sim, 'Yuumi', 'R', 'R · Final Chapter', [30, 50, 70][rank - 1] + 0.12 * sim.sheet.total.ap, { ally: true });
            // A Final Chapter hit on her ally while attached triggers Feline Friendship.
            if (attached(sim)) felineFriendship(sim);
            const raw = rDamage(rank, sim.sheet) * (i === 0 ? 1 : R_LATER);
            sim.deal(hit(ID, 'R', 'R · Final Chapter', 'magic', raw, ['ability', 'aoe']));
            sim.applyCC('slow', 1.25);
          });
      },
      describe(rank, sheet) {
        const d = rDamage(rank, sheet);
        return [`Magic damage: ${fmt(d)} first wave, ${fmt(d * R_LATER)} after (${fmt(d * (1 + R_LATER * 4))} for all 5)`];
      },
    },
  },
};
