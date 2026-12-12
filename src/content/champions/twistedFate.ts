/**
 * Twisted Fate — numbers from CommunityDragon game data (reference/kits/TwistedFate.json, 16.24),
 * mechanics from the League Wiki.
 */
import { critFactor, unfollowed } from '../../engine/analytic';
import { attacksPerSecond, bonus, simState, type ChampionKit, type Effect, type SimApi, type StatSheet, type AnalyticContext, type AnalyticWindow } from '../../engine/types';
import { fmt, rankValue } from '../util';
import { hit, kitIcon } from './shared';

const ID = 'kit:TwistedFate';

const Q_CD = [6, 5.75, 5.5, 5.25, 5];
const Q_BASE = [60, 105, 150, 195, 240];
const Q_BAD = 0.5;
const Q_AP = 0.85;
const Q_CAST = 0.25;
const Q_TRAVEL = 0.4; // ~600 units at 1450 units/s

const W_CD = 6;
const W_WINDOW = 6;

type Card = 'blue' | 'red' | 'gold';
/** Card damage = base + 100% AD + AP ratio, magic, × (1 + crit modifier × crit chance); can't crit. */
const CARDS: Record<Card, { name: string; base: number[]; ap: number; critMod: number }> = {
  blue: { name: 'Blue Card', base: [40, 60, 80, 100, 120], ap: 1, critMod: 0.575 },
  red: { name: 'Red Card', base: [30, 45, 60, 75, 90], ap: 0.7, critMod: 0.35 },
  gold: { name: 'Gold Card', base: [15, 22.5, 30, 37.5, 45], ap: 0.5, critMod: 0.25 },
};
const GOLD_STUN = [1, 1.25, 1.5, 1.75, 2];
const RED_SLOW = 2.5;

const E_AS = [15, 25, 35, 45, 55];
const E_BASE = [65, 90, 115, 140, 165];
const E_BAD = 0.2;
const E_AP = 0.4;
const E_MAX_STACKS = 3; // the attack after 3 stacks consumes them

const R_CD = [170, 140, 110];

const qDamage = (rank: number, s: StatSheet) => rankValue(Q_BASE, rank) + Q_BAD * bonus(s, 'ad') + Q_AP * s.total.ap;
const eDamage = (rank: number, s: StatSheet) => rankValue(E_BASE, rank) + E_BAD * bonus(s, 'ad') + E_AP * s.total.ap;

const critMult = (card: Card, s: StatSheet) => 1 + CARDS[card].critMod * Math.min(1, Math.max(0, s.total.critChance / 100));
/** The card's damage apart from the attack's AD part: (base + AP ratio) × crit multiplier. */
const cardFlat = (card: Card, rank: number, s: StatSheet) => (rankValue(CARDS[card].base, rank) + CARDS[card].ap * s.total.ap) * critMult(card, s);
export const cardDamage = (card: Card, rank: number, s: StatSheet) => cardFlat(card, rank, s) + s.total.ad * critMult(card, s);

const cardOf = (sim: SimApi) => sim.opt<string>(ID, 'card') as Card;

/** A card in hand (identified by its cast time), and Stacked Deck stacks. */
const st = simState((sim) => ({
  card: undefined as Card | undefined,
  castAt: -1,
  deck: Math.min(E_MAX_STACKS, Math.max(0, Math.round(sim.opt<number>(ID, 'deckStacks')))),
}));

function cardEffect(sim: SimApi, card: Card, rank: number) {
  if (card === 'gold') sim.applyCC('stun', rankValue(GOLD_STUN, rank));
  else if (card === 'red') sim.applyCC('slow', RED_SLOW);
}

const cardOfCtx = (ctx: AnalyticContext) => ctx.opt<string>('card') as Card;
/** Card attacks replacing an attack (a card no attack follows is thrown anyway). */
const cardAttacks = (w: AnalyticWindow) => (w.castsBySlot.W ?? 0) * (1 - unfollowed(w, 'W'));

const effect: Effect = {
  id: ID,
  name: 'Twisted Fate',
  kind: 'kit',
  analytic: {
    // Cards replace attacks.
    autoAttack: (ctx, w) => ctx.sheet.total.ad * critFactor(ctx.sheet) * (w.autos > 0 ? Math.max(0, 1 - cardAttacks(w) / w.autos) : 1),
    // Stacked Deck: every fourth attack.
    damage: (ctx, w) => {
      const r = ctx.rank('E');
      if (r <= 0) return [];
      const start = Math.min(E_MAX_STACKS, Math.max(0, Math.round(ctx.opt<number>('deckStacks'))));
      const attacks = w.autos + (w.castsBySlot.W ?? 0) * unfollowed(w, 'W');
      const n = w.fresh ? Math.floor((attacks + start) / (E_MAX_STACKS + 1)) : attacks / (E_MAX_STACKS + 1);
      return [{ source: 'E · Stacked Deck', magic: n * eDamage(r, ctx.sheet), onHit: true }];
    },
  },
  options: [
    {
      id: 'card',
      label: 'Pick a Card: card picked',
      type: 'select',
      default: 'gold',
      choices: [
        { value: 'gold', label: 'Gold (stun)' },
        { value: 'blue', label: 'Blue (most damage)' },
        { value: 'red', label: 'Red (area slow)' },
      ],
      affects: ['damage'],
    },
    {
      id: 'deckStacks',
      label: 'Stacked Deck stacks at fight start',
      type: 'number',
      default: 0,
      min: 0,
      max: E_MAX_STACKS,
      step: 1,
      affects: ['damage'],
    },
  ],
  notes: ['The card is picked as soon as Pick a Card is cast (in game, waiting for it takes up to 1.5 s).'],
  modifiers(ctx) {
    const rank = ctx.rank('E');
    return rank > 0 ? [{ stat: 'attackSpeed', op: 'add', value: rankValue(E_AS, rank), kind: 'kit', source: 'Stacked Deck' }] : [];
  },
  hooks: {
    onAttack(sim, h) {
      const s = sim.state(st);
      // The card replaces the attack: magic damage, can't crit, scaled by crit chance instead.
      if (s.card && h.basic) {
        const card = s.card;
        s.card = undefined;
        const rank = sim.rank('W');
        h.basic.type = 'magic';
        h.basic.canCrit = false;
        h.basic.multiplier = critMult(card, sim.sheet);
        h.basic.flat = cardFlat(card, rank, sim.sheet);
        h.basic.source = `W · ${CARDS[card].name}`;
        cardEffect(sim, card, rank);
      }
      // Stacked Deck: on-hit attacks build stacks; the attack after 3 stacks deals bonus damage.
      const rank = sim.rank('E');
      if (rank <= 0) return;
      if (s.deck >= E_MAX_STACKS) {
        s.deck = 0;
        h.addOnHit(hit(ID, 'E', 'E · Stacked Deck', 'magic', eDamage(rank, sim.sheet), ['onHit']));
      } else s.deck++;
    },
  },
};

export const twistedFate: ChampionKit = {
  key: 'TwistedFate',
  effect,
  passive: {
    name: 'Loaded Dice',
    icon: kitIcon('TwistedFate', 'P'),
    describe() {
      return ['Bonus gold on kills (not part of any metric).'];
    },
  },
  defaultMaxOrder: ['Q', 'W', 'E'],
  defaultCombo: ['W', 'AA', 'Q', 'AA', 'AA'],
  defaultPriority: ['W', 'Q', 'AA'],
  abilities: {
    // "Throws three cards in a cone, each dealing 60–240 (+50% bonus AD) (+85% AP) magic damage
    // to enemies they pass through."
    Q: {
      slot: 'Q',
      name: 'Wild Cards',
      icon: kitIcon('TwistedFate', 'Q'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: (rank) => rankValue(Q_CD, rank),
      lockout: () => Q_CAST,
      analytic: { damage: (rank, ctx) => ({ magic: qDamage(rank, ctx.sheet) }), aoe: true },
      cast(sim, rank) {
        sim.schedule(Q_CAST + Q_TRAVEL, () => {
          if (sim.target.targetable) sim.deal(hit(ID, 'Q', 'Q · Wild Cards', 'magic', qDamage(rank, sim.sheet), ['ability', 'aoe']));
        });
      },
      describe(rank, sheet) {
        return [`Magic damage: ${fmt(qDamage(rank, sheet))} per card hit`];
      },
    },
    // "Cards cycle for 6 s; recasting locks one, resetting the attack timer. The next attack within
    // 6 s deals magic damage instead: Blue 40–120 (+100% AD) (+100% AP), Red 30–90 (+100% AD) (+70%
    // AP) and slows, Gold 15–45 (+100% AD) (+50% AP) and stuns 1–2 s. Can't crit: damage is
    // increased by 57.5% / 35% / 25% × crit chance instead."
    W: {
      slot: 'W',
      name: 'Pick a Card',
      icon: kitIcon('TwistedFate', 'W'),
      maxRank: 5,
      targetsEnemy: true,
      cooldown: () => W_CD,
      lockout: () => 0,
      analytic: {
        damage: (rank, ctx) => [{ source: `W · ${CARDS[cardOfCtx(ctx)].name}`, magic: cardDamage(cardOfCtx(ctx), rank, ctx.sheet), basic: true }],
        resets: 1,
        cc: 1,
        immobilize: 1,
      },
      cast(sim, rank) {
        const s = sim.state(st);
        const card = cardOf(sim);
        const castAt = sim.t;
        s.card = card;
        s.castAt = castAt;
        sim.resetAttack();
        // No attack within one attack period (combo without AA): the card is thrown anyway, as
        // an attack applying on-hit effects.
        sim.schedule(Math.min(W_WINDOW, 1 / attacksPerSecond(sim.sheet)), () => {
          if (s.card !== card || s.castAt !== castAt) return;
          s.card = undefined;
          if (!sim.target.targetable) return;
          sim.strike(hit(ID, 'W', `W · ${CARDS[card].name}`, 'magic', cardDamage(card, rank, sim.sheet), ['basic']));
          cardEffect(sim, card, rank);
        });
      },
      describe(rank, sheet) {
        return (['blue', 'red', 'gold'] as Card[]).map((c) => `${CARDS[c].name}: ${fmt(cardDamage(c, rank, sheet))} magic`);
      },
    },
    // "Passive: +15–55% attack speed. Every 4th attack deals 65–165 (+20% bonus AD) (+40% AP)
    // bonus magic damage."
    E: {
      slot: 'E',
      name: 'Stacked Deck',
      icon: kitIcon('TwistedFate', 'E'),
      maxRank: 5,
      targetsEnemy: false,
      cooldown: () => 0,
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe(rank, sheet) {
        return [`+${fmt(rankValue(E_AS, rank))}% attack speed`, `Every 4th attack: +${fmt(eDamage(rank, sheet))} magic`];
      },
    },
    // "Reveals all enemy champions; recast to teleport within 5500 units." No damage.
    R: {
      slot: 'R',
      name: 'Destiny',
      icon: kitIcon('TwistedFate', 'R'),
      maxRank: 3,
      targetsEnemy: false,
      cooldown: (rank) => rankValue(R_CD, rank),
      lockout: () => 0,
      analytic: { damage: () => ({}), hits: 0 },
      canCast: () => false,
      cast() {},
      describe() {
        return ['Reveals enemies; Gate teleports (no damage)'];
      },
    },
  },
};
