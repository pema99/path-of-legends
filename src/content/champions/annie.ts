/**
 * Annie — values from CommunityDragon annie.bin.json (reference/kits/Annie.json, 16.24),
 * mechanics from the League Wiki (V26.23).
 */
import { simState, type ChampionKit, type Effect, type Modifier, type SimApi, type StatSheet } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:Annie';

const PYRO_MAX = 4;
const Q_BASE = [80, 125, 170, 215, 260];
const W_BASE = [70, 110, 150, 190, 230];
const E_SHIELD = [60, 95, 130, 165, 200];
const E_REFLECT = [25, 35, 45, 55, 65];
const R_BASE = [150, 275, 400];
const R_CD = [130, 115, 100];
const R_PEN = [10, 15, 20];
/** Tibbers' aura: AuraDamage 10/15/20 (+4% AP) per second, dealt in 0.25 s ticks. */
const AURA_PER_SECOND = [10, 15, 20];
const AURA_TICK = 0.25;
const TIBBERS_AA = [30, 50, 70];
const TIBBERS_AS = 0.625;
/** Wiki: enraged, his attack speed is 1.736 for the next 5 attacks, decaying each attack. */
const ENRAGE_AS = [1.736, 1.536, 1.307, 1.043, 0.739];
const ENRAGE_DURATION = 3;
const CAST = 0.25;

/** Pyromania stun: 1.25 / 1.5 / 1.75 s at levels 1 / 6 / 11 (CDragon levelBreakpoints). */
const stunDuration = (level: number) => 1.25 + (level >= 6 ? 0.25 : 0) + (level >= 11 ? 0.25 : 0);

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + 0.8 * s.total.ap;
const wDamage = (rank: number, s: StatSheet) => rankValue(W_BASE, rank) + 0.8 * s.total.ap;
const eShield = (rank: number, s: StatSheet) => rankValue(E_SHIELD, rank) + 0.4 * s.total.ap;
const eReflect = (rank: number, s: StatSheet) => rankValue(E_REFLECT, rank) + 0.4 * s.total.ap;
const rInitial = (rank: number, s: StatSheet) => rankValue(R_BASE, rank) + 0.75 * s.total.ap;
const tibbersAttack = (rank: number, s: StatSheet) => rankValue(TIBBERS_AA, rank) + 0.1 * s.total.ap;
const auraTick = (rank: number, s: StatSheet) => (rankValue(AURA_PER_SECOND, rank) + 0.04 * s.total.ap) * AURA_TICK;

const st = simState((sim) => ({
  /** Pyromania stacks; at 4 Annie is Energized. */
  pyro: Math.max(0, Math.min(PYRO_MAX, Math.round(sim.opt<number>(ID, 'pyroStart')))),
  /** Tibbers: summon generation (stops old loops), when he stops fighting, enrage state. */
  tibbersGen: 0,
  tibbersUntil: -1,
  enrageUntil: -1,
  enrageAttacks: 0,
}));

/**
 * A spell that would stack or consume Pyromania was cast. Offensive spells (Q, W, R) consume
 * Energized and return true (they stun on hit); any spell adds a stack otherwise.
 */
function pyromania(sim: SimApi, offensive: boolean): boolean {
  const s = sim.state(st);
  if (s.pyro >= PYRO_MAX) {
    if (!offensive) return false;
    s.pyro = 0;
    return true;
  }
  s.pyro++;
  return false;
}

/** The Pyromania stun lands; Tibbers enrages when it hits an enemy champion. */
function stun(sim: SimApi) {
  sim.applyCC('stun', stunDuration(sim.level));
  const s = sim.state(st);
  if (sim.t <= s.tibbersUntil) {
    s.enrageUntil = sim.t + ENRAGE_DURATION;
    s.enrageAttacks = 0;
  }
}

function summonTibbers(sim: SimApi, rank: number) {
  const s = sim.state(st);
  const gen = ++s.tibbersGen;
  s.tibbersUntil = sim.t + sim.opt<number>(ID, 'tibbersDuration');
  s.enrageUntil = sim.t + ENRAGE_DURATION;
  s.enrageAttacks = 0;
  const alive = () => s.tibbersGen === gen && sim.t <= s.tibbersUntil + 1e-9;

  // Scheduled as 'dot' so the global "damage after the combo" setting covers Tibbers too.
  const nextAttackIn = () =>
    1 / (sim.t < s.enrageUntil && s.enrageAttacks < ENRAGE_AS.length ? ENRAGE_AS[s.enrageAttacks++] : TIBBERS_AS);
  const attack = () => {
    if (!alive()) return;
    // Tibbers' attacks are spell damage credited to Annie; her own on-hit effects don't apply.
    if (sim.target.targetable) sim.deal(hit(ID, 'R', 'R · Tibbers attacks', 'magic', tibbersAttack(rank, sim.sheet)));
    sim.schedule(nextAttackIn(), attack, 'dot');
  };
  sim.schedule(nextAttackIn(), attack, 'dot');

  const burn = () => {
    if (!alive()) return;
    if (sim.target.targetable)
      sim.deal(hit(ID, 'R', 'R · Tibbers aura', 'magic', auraTick(rank, sim.sheet), ['ability', 'aoe', 'dot']));
    sim.schedule(AURA_TICK, burn, 'dot');
  };
  sim.schedule(AURA_TICK, burn, 'dot');
}

/** Percentage magic penetration stacks multiplicatively: add (1 − existing) × pen. */
const rPenMods = (pen: number): Modifier[] => [
  {
    stat: 'magicPenPct',
    op: 'add',
    stage: 3,
    kind: 'kit',
    source: 'Summon: Tibbers',
    value: (s: StatSheet) => (1 - Math.min(100, s.total.magicPenPct) / 100) * pen,
  },
];

const effect: Effect = {
  id: ID,
  name: 'Annie',
  kind: 'kit',
  options: [
    {
      id: 'pyroStart',
      label: 'Pyromania stacks at fight start (4 = stun ready)',
      type: 'number',
      default: 4,
      min: 0,
      max: 4,
      step: 1,
      affects: ['damage'],
    },
    {
      id: 'tibbersDuration',
      label: 'Tibbers fights the target for (s)',
      type: 'number',
      default: 10,
      min: 0,
      max: 45,
      step: 1,
      affects: ['damage'],
      help: 'Tibbers lives up to 45 s. How long after the summon he keeps attacking and burning the target.',
    },
    {
      id: 'eReflect',
      label: 'Enemy attacks Annie through Molten Shield',
      type: 'boolean',
      default: false,
      affects: ['damage'],
      help: 'Molten Shield deals magic damage to each enemy that damages it, once per cast.',
    },
    {
      id: 'eShield',
      label: 'Molten Shield in eHP',
      type: 'boolean',
      default: true,
      affects: ['ehp'],
    },
  ],
  notes: [
    'Tibbers stays on the target for the chosen time: no chasing, retargeting or Revenge.',
    'Disintegrate lands at the end of its cast (no travel time).',
    'Summon: Tibbers’ magic penetration applies in fights but is not shown in the stat sheet.',
  ],
  hooks: {
    init(sim) {
      const rank = sim.rank('R');
      // ENGINE-GAP: EffectContext has no ability ranks, so the rank-based passive magic
      // penetration can't be a modifier; it is a permanent buff instead (not on the stat sheet).
      if (rank > 0) sim.setBuff('annie.rPen', rPenMods(rankValue(R_PEN, rank)), Infinity);
    },
  },
  defense(ctx) {
    const rank = ctx.rank('E');
    if (!ctx.opt<boolean>('eShield') || rank <= 0) return undefined;
    const shield = eShield(rank, ctx.sheet) * (1 + ctx.sheet.total.healShieldPower / 100);
    return { shield, describe: () => [`Molten Shield: ${fmt(shield)} shield`] };
  },
};

export const annie: ChampionKit = {
  key: 'Annie',
  effect,
  passive: {
    name: 'Pyromania',
    icon: kitIcon('Annie', 'P'),
    describe(_sheet, level) {
      return [
        'Every 4th spell: the next Disintegrate, Incinerate or Summon: Tibbers stuns.',
        `Stun duration: ${fmt(stunDuration(level), 2)} s`,
      ];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['R', 'W', 'Q', 'AA'],
  defaultPriority: ['R', 'Q', 'W', 'E', 'AA'],
  abilities: {
    // Disintegrate: "Annie hurls a fireball at the target enemy that deals 80–260 (+80% AP) magic
    // damage. If this kills the target, the cooldown is reduced by 50% and the mana is refunded."
    Q: {
      slot: 'Q',
      name: 'Disintegrate',
      icon: kitIcon('Annie', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => 4,
      lockout: () => CAST,
      cast(sim, rank) {
        const stuns = pyromania(sim, true);
        sim.schedule(CAST, () => {
          if (!sim.target.targetable) return;
          const before = sim.target.hp;
          const dealt = sim.deal(hit(ID, 'Q', 'Q · Disintegrate', 'magic', qDamage(rank, sim.sheet)));
          if (stuns) stun(sim);
          if (before > 0 && dealt >= before) sim.refundCooldown('Q', 0.5);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))}`, 'Kill: 50% cooldown refund.'];
      },
    },
    // Incinerate: "Annie releases fire in a cone, dealing 70–230 (+80% AP) magic damage."
    W: {
      slot: 'W',
      name: 'Incinerate',
      icon: kitIcon('Annie', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => 7,
      lockout: () => CAST,
      cast(sim, rank) {
        const stuns = pyromania(sim, true);
        sim.schedule(CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'W', 'W · Incinerate', 'magic', wDamage(rank, sim.sheet), ['ability', 'aoe']));
          if (stuns) stun(sim);
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(wDamage(rank, sheet))}`];
      },
    },
    // Molten Shield: "Annie grants herself a 60–200 (+40% AP) shield for 3 seconds. Enemies that
    // deal damage to it take 25–65 (+40% AP) magic damage, once per enemy per cast."
    // CDragon also lists DamageReduction 13–29, but no tooltip formula or wiki text uses it.
    E: {
      slot: 'E',
      name: 'Molten Shield',
      icon: kitIcon('Annie', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => 10,
      lockout: () => 0,
      cast(sim, rank) {
        pyromania(sim, false);
        if (!sim.opt<boolean>(ID, 'eReflect')) return;
        // Assume the enemy strikes the shield shortly after it goes up.
        sim.schedule(0.5, () => {
          if (sim.target.targetable)
            sim.deal(hit(ID, 'E', 'E · Molten Shield', 'magic', eReflect(rank, sim.sheet)));
        });
      },
      describe(rank, sheet) {
        return [
          `Shield: ${fmt(eShield(rank, sheet) * (1 + sheet.total.healShieldPower / 100))} for 3 s`,
          `Damage to attackers: ${fmt(eReflect(rank, sheet))} magic`,
          'Adds a Pyromania stack.',
        ];
      },
    },
    // Summon: Tibbers: "Passive: 10/15/20% magic penetration. Active: deals 150–400 (+75% AP)
    // magic damage. Tibbers attacks for 30/50/70 (+10% AP) magic damage (0.625 attack speed)
    // and burns nearby enemies for 2.5/3.75/5 (+1% AP) every 0.25 s. He enrages for 3 s on
    // summon and when Pyromania stuns a champion (attack speed 1.736 for 5 attacks, decaying)."
    R: {
      slot: 'R',
      name: 'Summon: Tibbers',
      icon: kitIcon('Annie', 'R'),
      maxRank: 3,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => CAST,
      cast(sim, rank) {
        const stuns = pyromania(sim, true);
        sim.schedule(CAST, () => {
          if (!sim.target.targetable) return;
          sim.deal(hit(ID, 'R', 'R · Summon: Tibbers', 'magic', rInitial(rank, sim.sheet), ['ability', 'aoe']));
          if (stuns) stun(sim);
          summonTibbers(sim, rank); // enrages on summon (its own stun doesn't enrage him twice)
        });
      },
      describe(rank, sheet) {
        return [
          `Summon: ${fmt(rInitial(rank, sheet))} magic · passive ${rankValue(R_PEN, rank)}% magic pen`,
          `Tibbers: ${fmt(tibbersAttack(rank, sheet))} per attack, aura ${fmt(auraTick(rank, sheet) / AURA_TICK)} per second`,
        ];
      },
    },
  },
};
