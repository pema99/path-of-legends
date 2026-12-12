/**
 * Allies' items that act on you or on your target: picked per scenario, they apply as if an ally
 * built them and kept them on you (buffs at full uptime, shred at full stacks, shields and heals
 * once per fight in eHP).
 */
import { procs } from '../engine/analytic';
import { simState, type Effect } from '../engine/types';
import { kitIcon } from './champions/shared';
import { devotionShield } from './items/support';
import { byLevel, fmt } from './util';

export interface AllyItem {
  /** The item's id (its icon and name). */
  id: number;
  effect: Effect;
}

const eid = (id: number) => `ally:${id}`;
const ally = (id: number, name: string, effect: Omit<Effect, 'id' | 'name' | 'kind'>): AllyItem => ({
  id,
  effect: { id: eid(id), name: `Ally ${name}`, kind: 'buff', ...effect },
});

export const ALLY_ITEMS: AllyItem[] = [
  // Sanctify: "granting 25% bonus attack speed and 20 bonus magic damage on-hit on basic attacks."
  ally(3504, 'Ardent Censer', {
    modifiers: () => [{ stat: 'attackSpeed', op: 'add', value: 25, kind: 'buff', source: 'Ally Ardent Censer' }],
    analytic: { onHit: true, damage: (_ctx, w) => ({ magic: 20 * w.attacks }) },
    hooks: {
      onAttack(_sim, h) {
        if (h.basic) h.addOnHit({ source: 'Ally Ardent Censer', effectId: eid(3504), type: 'magic', raw: 20, tags: ['onHit'] });
      },
    },
  }),
  // Rapids: "grants you and them 40 ability power and 15 ability haste for 6 seconds."
  ally(6616, 'Staff of Flowing Water', {
    modifiers: () => [
      { stat: 'ap', op: 'add', value: 40, kind: 'buff', source: 'Ally Staff of Flowing Water' },
      { stat: 'abilityHaste', op: 'add', value: 15, kind: 'buff', source: 'Ally Staff of Flowing Water' },
    ],
  }),
  // Carve: "up to 30% armor reduction at 5 stacks."
  ally(3071, 'Black Cleaver', {
    analytic: { shred: (_ctx, type) => (type === 'physical' ? { pct: 0.3 } : undefined) },
    hooks: { resistReduction: (_sim, type) => (type === 'physical' ? { pct: 0.3 } : undefined) },
  }),
  // Vile Decay: "up to 30% magic resistance reduction at 4 stacks."
  ally(8010, "Bloodletter's Curse", {
    analytic: { shred: (_ctx, type) => (type === 'magic' ? { pct: 0.3 } : undefined) },
    hooks: { resistReduction: (_sim, type) => (type === 'magic' ? { pct: 0.3 } : undefined) },
  }),
  // Unmake: cursed enemies "receive 12% increased magic damage post-mitigation from all sources."
  ally(8020, 'Abyssal Mask', {
    analytic: { amp: () => ({ magic: 0.12 }) },
    hooks: { amp: (_sim, inst) => (inst.type === 'magic' ? 0.12 : 0) },
  }),
  // Devotion: "a shield for 290 – 360 (based on target's level)". The ally's heal and shield power
  // isn't known; yours doesn't apply to it.
  ally(3190, 'Locket of the Iron Solari', {
    defense(ctx) {
      const s = devotionShield(ctx.sheet.level);
      return { allyShield: s, describe: () => [`Ally Locket of the Iron Solari: ${fmt(s)} shield`] };
    },
  }),
  // Purify: "heal the target for 100 – 250 (based on target's level)".
  ally(3222, "Mikael's Blessing", {
    defense(ctx) {
      const h = byLevel(100, 250, ctx.sheet.level);
      return { allyShield: h, describe: () => [`Ally Mikael's Blessing: ${fmt(h)} heal`] };
    },
  }),
  // Sacrifice: "redirect 14% of the pre-mitigation physical and magic damage they take to you".
  ally(3109, "Knight's Vow", {
    defense: () => ({ reduction: { physical: 0.14, magic: 0.14 }, describe: () => ["Ally Knight's Vow: 14% of physical and magic damage redirected"] }),
  }),
];

export const allyEffects = (ids: readonly number[] = []): Effect[] =>
  ALLY_ITEMS.filter((a) => ids.includes(a.id)).map((a) => a.effect);

/**
 * An ally's item adds nothing when you own it too: the same buff or debuff doesn't stack with
 * itself, and a Knight's Vow tether excludes being tethered. Except Mikael's Blessing: yours
 * heals your ally, theirs heals you.
 */
export const allyItemStacksWithOwn = (id: number) => id === 3222;

// ------------------------------------------------------------ allied champions' buffs

export interface AllyBuff {
  /** `Champion:Slot`, e.g. `Lulu:W`. */
  id: string;
  champion: string;
  slot: 'Q' | 'W' | 'E' | 'R';
  /** Ability name. */
  name: string;
  icon: string;
  /** What the ability does for you, and the value counted. */
  text: string;
  counted: string;
  effect: Effect;
}

const buffId = (champion: string, slot: string) => `allybuff:${champion}:${slot}`;
const statBuff = (champion: string, slot: AllyBuff['slot'], name: string, stat: 'attackSpeed' | 'ad', value: number, text: string): AllyBuff => ({
  id: `${champion}:${slot}`,
  champion,
  slot,
  name,
  text,
  counted: stat === 'ad' ? `+${value} attack damage` : `+${value}% attack speed`,
  icon: kitIcon(champion, slot),
  effect: {
    id: buffId(champion, slot),
    name: `Ally ${name}`,
    kind: 'buff',
    modifiers: () => [{ stat, op: 'add', value, kind: 'buff', source: `Ally ${name}` }],
  },
});

/** Empowered attacks granted every `interval` seconds (`charges` of them), each dealing `damage` magic on-hit. */
const chargeBuff = (champion: string, slot: AllyBuff['slot'], name: string, charges: number, interval: number, damage: number, text: string): AllyBuff => {
  const id = buffId(champion, slot);
  const st = simState(() => ({ left: 0, refillAt: 0 }));
  return {
    id: `${champion}:${slot}`,
    champion,
    slot,
    name,
    text,
    counted: `${charges > 1 ? `${charges} attacks` : '1 attack'} +${damage} magic damage every ${interval} s`,
    icon: kitIcon(champion, slot),
    effect: {
      id,
      name: `Ally ${name}`,
      kind: 'buff',
      analytic: {
        onHit: true,
        // `charges` attacks every `interval` s.
        damage: (_ctx, w) => ({ magic: damage * Math.min(w.attacks, charges * procs(Infinity, w, interval)) }),
      },
      hooks: {
        onAttack(sim, h) {
          if (!h.basic) return;
          const s = sim.state(st);
          if (sim.t >= s.refillAt) {
            s.left = charges;
            s.refillAt = sim.t + interval;
          }
          if (s.left <= 0) return;
          s.left--;
          h.addOnHit({ source: `Ally ${name}`, effectId: id, type: 'magic', raw: damage, tags: ['onHit'] });
        },
      },
    },
  };
};

/** Rank 5 (rank 3 for ultimates) values, without the ally's AP. Stat buffs count as always up. */
export const ALLY_BUFFS: AllyBuff[] = [
  // Whimsy on an ally: "25% bonus movement speed and 20–30% bonus attack speed".
  statBuff('Lulu', 'W', 'Whimsy', 'attackSpeed', 30, 'Cast on an ally: they gain 25% bonus movement speed and 20–30% bonus attack speed for 3–4 s.'),
  // Zoomies while attached: 25–35% (+8% per 100 AP) bonus attack speed.
  statBuff('Yuumi', 'E', 'Zoomies', 'attackSpeed', 35, 'Attached: the ally Yuumi rides is shielded and gains 25–35% (+8% per 100 AP) bonus attack speed.'),
  // Eye of the Storm: the shielded ally gains 10–30 (+10% AP) bonus attack damage.
  statBuff('Janna', 'E', 'Eye of the Storm', 'ad', 30, 'Shields an ally, who gains 10–30 (+10% AP) bonus attack damage while the shield holds.'),
  // Bailout: 10–30% (+1% per 100 AP) bonus attack speed.
  statBuff('Renata', 'W', 'Bailout', 'attackSpeed', 30, 'An ally gains 10–30% (+1% per 100 AP) bonus attack speed and movement speed, doubling over 5 s; their death is delayed.'),
  // Demacian Standard: allies near the standard gain 20–30% attack speed.
  statBuff('JarvanIV', 'E', 'Demacian Standard', 'attackSpeed', 30, 'The standard grants nearby allies 20–30% bonus attack speed.'),
  // Tidecaller's Blessing: the ally's next 3 attacks deal 20–80 (+20% AP) bonus magic damage (11 s cooldown).
  chargeBuff('Nami', 'E', "Tidecaller's Blessing", 3, 11, 80, "Empowers an ally's next 3 attacks or ability hits to deal 20–80 (+20% AP) bonus magic damage and slow."),
  // Hymn of Valor: allies in the aura empower their next attack for 10–30 (+10% AP) magic damage (8 s cooldown).
  chargeBuff('Sona', 'Q', 'Hymn of Valor', 1, 8, 30, 'Allies in the aura empower their next attack to deal 10–30 (+10% AP) bonus magic damage.'),
];

export const allyBuffEffects = (ids: readonly string[] = []): Effect[] =>
  ALLY_BUFFS.filter((b) => ids.includes(b.id)).map((b) => b.effect);
