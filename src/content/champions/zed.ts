/**
 * Zed — numbers from CommunityDragon game data (reference/kits/Zed.json, 16.24), mechanics from
 * the League Wiki (Template:Data_Zed/*).
 */
import { bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Zed';

// Contempt for the Weak: 5% / 7.5% / 10% max health at levels 1 / 7 / 17, below 50% health.
const P_THRESHOLD = 0.5;
const P_TARGET_CD = 10;

// Razor Shuriken
const Q_BASE = [80, 120, 160, 200, 240];
const Q_CD = 6;
const Q_CAST = 0.25;
const Q_TRAVEL = 0.25; // ~425 units at 1700 speed

// Living Shadow
const W_CD = [20, 19, 18, 17, 16];
const W_SHADOW = 5.25;

// Shadow Slash
const E_BASE = [70, 92.5, 115, 137.5, 160];
const E_CD = [5, 4.5, 4, 3.5, 3];
const E_W_REFUND = 3; // ShadowHitCDR: seconds off Living Shadow per champion hit by Zed's slash

// Death Mark
const R_CD = [120, 110, 100];
const R_STORED = [0.25, 0.4, 0.55];
const R_UNTARGETABLE = 0.95; // 0.6 s delay + 0.35 s dash
const R_MARK = 3;
const R_SHADOW = 8; // RShadowDurationDisplayed (7.5) + 0.5
const R_RECAST_DELAY = 0.5;

export const contemptPct = (level: number) => (level >= 17 ? 0.1 : level >= 7 ? 0.075 : 0.05);
const qDamage = (rank: number, sheet: StatSheet) => rankValue(Q_BASE, rank) + bonus(sheet, 'ad');
const eDamage = (rank: number, sheet: StatSheet) => rankValue(E_BASE, rank) + 0.7 * bonus(sheet, 'ad');

const st = simState(() => ({
  wShadowUntil: -1,
  rShadowUntil: -1,
  rCastAt: -1,
  markFrom: -1,
  markUntil: -1,
  stored: 0,
  passiveReadyAt: 0,
}));

/** Shadows that mimic a Razor Shuriken cast now, per the option. */
function shadowShurikens(sim: SimApi) {
  const mode = sim.opt<string>(ID, 'shadowQ');
  if (mode === 'none') return 0;
  const s = sim.state(st);
  const w = s.wShadowUntil >= sim.t ? 1 : 0;
  const r = s.rShadowUntil >= sim.t ? 1 : 0;
  return mode === 'w' ? w : w + r;
}

/** Shadows throwing a Razor Shuriken with each one: the Living Shadow and the Death Mark shadow, alive at the cast. */
function shadows(ctx: AnalyticContext, w: AnalyticWindow) {
  const mode = ctx.opt<string>('shadowQ');
  if (mode === 'none') return 0;
  const qs = w.castTimes?.Q;
  if (!qs) {
    const wUp = Math.min(1, ((w.castsBySlot.W ?? 0) * W_SHADOW) / Math.max(1e-9, w.duration));
    const rUp = mode === 'w' ? 0 : Math.min(1, ((w.castsBySlot.R ?? 0) * R_SHADOW) / Math.max(1e-9, w.duration));
    return wUp + rUp;
  }
  if (!qs.length) return 0;
  const ws = w.castTimes?.W ?? [];
  const rs = w.castTimes?.R ?? [];
  const alive = (t: number) => (ws.some((x) => t >= x && t <= x + W_SHADOW) ? 1 : 0) + (mode !== 'w' && rs.some((x) => t >= x && t <= x + R_SHADOW) ? 1 : 0);
  return qs.reduce((a, t) => a + alive(t), 0) / qs.length;
}
/** Contempt for the Weak: an attack on a target below 50% health, once per 10 s. */
function contempts(ctx: AnalyticContext, w: AnalyticWindow) {
  const ts = w.autoTimes;
  if (!ts) return ctx.targetBelow(P_THRESHOLD) * Math.min(w.autos, w.duration / P_TARGET_CD);
  let ready = 0;
  let n = 0;
  for (const t of ts)
    if (t >= ready && ctx.targetHpAt(t) < P_THRESHOLD) {
      n++;
      ready = t + P_TARGET_CD;
    }
  return n;
}
/** Share of the window's damage landing during Death Mark (3 s, from 0.95 s after the cast): by hits in a combo. */
function markShare(w: AnalyticWindow) {
  const rs = w.castTimes?.R ?? [];
  if (!w.castTimes) return Math.min(1, ((w.castsBySlot.R ?? 0) * R_MARK) / Math.max(1e-9, w.duration));
  if (!rs.length) return 0;
  const ts = [...(w.autoTimes ?? []), ...(['Q', 'W', 'E'] as const).flatMap((s) => (w.castTimes?.[s] ?? []).map((t) => t + (s === 'Q' ? Q_CAST + Q_TRAVEL : 0)))];
  if (!ts.length) return 0;
  return ts.filter((t) => rs.some((r) => t >= r + R_UNTARGETABLE && t <= r + R_UNTARGETABLE + R_MARK)).length / ts.length;
}

const effect: Effect = {
  id: ID,
  name: 'Zed',
  kind: 'kit',
  analytic: {
    // Each Shadow Slash takes 3 s off Living Shadow.
    cooldownRate: (ctx, slot) => {
      const e = ctx.rank('E');
      if (slot !== 'W' || e <= 0) return 1;
      return 1 + E_W_REFUND / ((rankValue(E_CD, e) * 100) / (100 + ctx.sheet.total.abilityHaste + ctx.sheet.total.basicAbilityHaste));
    },
    // Death Mark stores a share of the damage dealt during it (post-mitigation here; the game stores it before).
    late: true,
    damage: (ctx, w) => {
      const contempt = contempts(ctx, w) * contemptPct(ctx.level) * ctx.target.maxHealth;
      const parts = [{ source: 'Passive · Contempt for the Weak', physical: contempt, onHit: true }];
      const r = ctx.rank('R');
      if (r > 0 && (w.castsBySlot.R ?? 0) > 0) {
        // Not Death Mark's own hit.
        const raw = ctx.dealtRaw.physical + ctx.dealtRaw.magic + contempt - (w.castsBySlot.R ?? 0) * ctx.sheet.total.ad;
        parts.push({ source: 'R · Death Mark', physical: rankValue(R_STORED, r) * markShare(w) * raw } as never);
      }
      return parts;
    },
  },
  options: [
    {
      id: 'shadowQ',
      label: 'Shadows’ shurikens also hit the target',
      type: 'select',
      default: 'all',
      choices: [
        { value: 'all', label: 'All active shadows (W and R)' },
        { value: 'w', label: 'Living Shadow’s only' },
        { value: 'none', label: 'None (Zed’s shuriken only)' },
      ],
      affects: ['damage'],
      help: 'Each shadow alive when Zed casts Razor Shuriken throws one too; each one that hits deals full damage.',
    },
  ],
  notes: [
    'Shadow Slash is assumed to hit with Zed’s own slash (3 s off Living Shadow’s cooldown).',
    'Shadows mimic from the moment they are cast (their dash time is ignored).',
  ],
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(st);
      if (sim.t < s.passiveReadyAt || sim.target.hp >= P_THRESHOLD * sim.target.maxHp) return;
      s.passiveReadyAt = sim.t + P_TARGET_CD;
      h.addOnHit({
        source: 'Passive · Contempt for the Weak',
        effectId: ID,
        type: 'magic',
        raw: contemptPct(sim.level) * sim.target.maxHp,
        tags: ['onHit'],
        slot: 'P',
      });
    },
    // Death Mark stores pre-mitigation physical and magic damage (not true damage) dealt while marked.
    onDamage(sim, d) {
      const s = sim.state(st);
      if (d.type === 'true' || d.slot === 'R' || sim.t < s.markFrom || sim.t > s.markUntil) return;
      s.stored += d.raw * d.amp;
    },
  },
};

export const zed: ChampionKit = {
  key: 'Zed',
  effect,
  passive: {
    name: 'Contempt for the Weak',
    icon: kitIcon('Zed', 'P'),
    describe(_sheet, level) {
      return [
        `Attacks against targets below 50% health deal ${fmt(contemptPct(level) * 100, 1)}% of their max health as bonus magic damage (10 s per target).`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'E', 'W'],
  defaultCombo: ['R', 'W', 'E', 'Q', 'AA', 'AA', 'E', 'AA'],
  defaultPriority: ['R', 'W', 'E', 'Q', 'AA'],
  abilities: {
    // "Zed and his Shadows throw a shuriken that deals 80–240 (+100% bonus AD) physical damage,
    // reduced to 60% against targets beyond the first." Each shuriken damages separately.
    Q: {
      slot: 'Q',
      name: 'Razor Shuriken',
      icon: kitIcon('Zed', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => Q_CD,
      lockout: () => Q_CAST,
      analytic: {
        damage: (rank, ctx, w) => [
          { source: 'Q · Razor Shuriken', physical: qDamage(rank, ctx.sheet) },
          { source: 'Q · Razor Shuriken (shadow)', physical: shadows(ctx, w) * qDamage(rank, ctx.sheet) },
        ],
      },
      cast(sim, rank) {
        const shadows = shadowShurikens(sim);
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (!sim.target.targetable) return;
          const raw = qDamage(rank, sim.sheet);
          sim.deal(hit(ID, 'Q', 'Q · Razor Shuriken', 'physical', raw));
          for (let i = 0; i < shadows; i++) sim.deal(hit(ID, 'Q', 'Q · Razor Shuriken (shadow)', 'physical', raw));
        });
      },
      describe(rank, sheet) {
        return [`Physical damage per shuriken: ${fmt(qDamage(rank, sheet))} (60% to targets beyond the first)`];
      },
    },
    // "Zed's Shadow dashes to the target location and remains for 5.25 s, mimicking Razor Shuriken
    // and Shadow Slash. Recast: Zed and the Shadow swap places."
    W: {
      slot: 'W',
      name: 'Living Shadow',
      icon: kitIcon('Zed', 'W'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(W_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0, dash: 1, presses: 1 },
      cast(sim) {
        sim.state(st).wShadowUntil = sim.t + W_SHADOW;
      },
      recast: {
        window: W_SHADOW,
        cast(sim) {
          sim.dash(); // the swap is a blink
        },
      },
      describe() {
        return ['Shadow lasts 5.25 s and copies Razor Shuriken and Shadow Slash. Recast: swap places.'];
      },
    },
    // "Zed slashes for 70–160 (+70% bonus AD) physical damage. A target is damaged by one slash
    // per cast. Living Shadow's current cooldown is reduced by 3 s per champion hit by Zed's slash."
    E: {
      slot: 'E',
      name: 'Shadow Slash',
      icon: kitIcon('Zed', 'E'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(E_CD, rank),
      lockout: () => 0,
      analytic: { damage: (rank, ctx) => ({ physical: eDamage(rank, ctx.sheet) }), aoe: true, cc: 1 },
      cast(sim, rank) {
        sim.deal(hit(ID, 'E', 'E · Shadow Slash', 'physical', eDamage(rank, sim.sheet), ['ability', 'aoe']));
        if (sim.state(st).wShadowUntil >= sim.t || sim.state(st).rShadowUntil >= sim.t) sim.applyCC('slow', 1.5);
        sim.setCooldownRemaining('W', Math.max(0, sim.cooldownRemaining('W') - E_W_REFUND));
      },
      describe(rank, sheet) {
        return [`Physical damage: ${fmt(eDamage(rank, sheet))} (once per cast, however many slashes hit)`];
      },
    },
    // "Zed becomes untargetable and dashes to the target (0.6 s delay + 0.35 s dash), marking it for
    // 3 s. It then takes 100% AD (+25/40/55% of the physical and magic damage Zed and his Shadows
    // dealt it while marked, pre-mitigation) physical damage. A Shadow is left at the cast position."
    R: {
      slot: 'R',
      name: 'Death Mark',
      icon: kitIcon('Zed', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => R_UNTARGETABLE,
      analytic: { damage: (_rank, ctx) => ({ physical: ctx.sheet.total.ad }), dash: 2, presses: 1 },
      cast(sim, rank) {
        const s = sim.state(st);
        s.rCastAt = sim.t;
        s.rShadowUntil = sim.t + R_SHADOW;
        sim.schedule(R_UNTARGETABLE, () => {
          sim.dash();
          if (!sim.target.targetable) return;
          s.markFrom = sim.t;
          s.markUntil = sim.t + R_MARK;
          s.stored = 0;
          sim.schedule(R_MARK, () => {
            const stored = s.stored;
            s.markUntil = -1;
            if (!sim.target.targetable) return;
            sim.deal(hit(ID, 'R', 'R · Death Mark', 'physical', sim.sheet.total.ad + rankValue(R_STORED, rank) * stored));
          });
        });
      },
      recast: {
        window: R_SHADOW - 0.5,
        canRecast: (sim) => sim.t >= sim.state(st).rCastAt + R_UNTARGETABLE + R_RECAST_DELAY,
        cast(sim) {
          sim.dash(); // swap with the Death Mark shadow
        },
      },
      describe(rank, sheet) {
        return [
          `Detonation: ${fmt(sheet.total.ad)} (100% AD) + ${fmt(rankValue(R_STORED, rank) * 100)}% of damage dealt during the 3 s mark`,
          'Recast: swap places with the shadow.',
        ];
      },
    },
  },
};
