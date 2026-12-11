/** Resolve tree. Values from the wiki's Template:Rune_data_* pages. */
import { bonus, isImmobilize, simState } from '../../engine/types';
import { byLevel, fmt } from '../util';
import { adaptiveType, notesOnly, rid, type RuneBehavior } from './shared';

const SHIELD_BASH = rid(8401);

const graspState = simState((sim) => ({ readyAt: sim.opt<boolean>(rid(8437), 'charged') ? 0 : 4 }));
const aftershockState = simState(() => ({ readyAt: 0 }));
const fontState = simState(() => ({ readyAt: 0 }));
const shieldBashState = simState((sim) => ({ readyAt: sim.opt<boolean>(SHIELD_BASH, 'charged') ? 0 : Infinity }));

export const resolve: Record<number, RuneBehavior> = {
  // Grasp: 3.5% (melee) / 1.4% (ranged) max health magic on-hit; +5 / +2 permanent health per proc.
  8437: {
    options: [
      { id: 'stacks', label: 'Permanent health procs so far', type: 'number', default: 15, min: 0, max: 200, step: 1, affects: ['damage', 'ehp'] },
      { id: 'charged', label: 'Charged at fight start', type: 'boolean', default: true, affects: ['damage'] },
    ],
    notes: ['Re-charges after 4 s of continuous combat.'],
    modifiers: (ctx) => [{ stat: 'health', op: 'add', value: ctx.opt<number>('stacks') * (ctx.isMelee ? 5 : 2), kind: 'rune' }],
    hooks: {
      onAttack(sim, hit) {
        const st = sim.state(graspState);
        if (sim.t < st.readyAt) return;
        st.readyAt = sim.t + 4;
        hit.addOnHit({
          source: 'Grasp of the Undying',
          effectId: rid(8437),
          type: 'magic',
          raw: (sim.isMelee ? 0.035 : 0.014) * sim.sheet.total.health,
          tags: ['onHit', 'rune', 'proc'],
        });
        // "heal you for 1.3% (melee) / 0.52% (ranged) of your maximum health"
        sim.heal((sim.isMelee ? 0.013 : 0.0052) * sim.sheet.total.health, { source: 'Grasp of the Undying', effectId: rid(8437) });
      },
    },
  },
  // Aftershock: on immobilize, +45 (+75% bonus) resists capped at 80–150 for 2.5 s,
  // then 25–120 (+8% bonus health) magic damage. 20 s cooldown.
  8439: {
    options: [{ id: 'activeInEhp', label: 'Resist bonus active in eHP', type: 'boolean', default: false, affects: ['ehp'] }],
    hooks: {
      onCC(sim, kind) {
        if (!isImmobilize(kind)) return;
        const st = sim.state(aftershockState);
        if (sim.t < st.readyAt) return;
        st.readyAt = sim.t + 20;
        sim.schedule(2.5, () =>
          sim.target.targetable &&
          sim.deal({
            source: 'Aftershock',
            effectId: rid(8439),
            type: 'magic',
            raw: byLevel(25, 120, sim.level) + 0.08 * bonus(sim.sheet, 'health'),
            tags: ['rune', 'aoe'],
          }),
        );
      },
    },
    defense(ctx) {
      if (!ctx.opt<boolean>('activeInEhp')) return undefined;
      const cap = byLevel(80, 150, ctx.sheet.level);
      const armor = Math.min(cap, 45 + 0.75 * bonus(ctx.sheet, 'armor'));
      const mr = Math.min(cap, 45 + 0.75 * bonus(ctx.sheet, 'mr'));
      return { armor, mr, describe: () => [`Aftershock: +${fmt(armor)} armor, +${fmt(mr)} MR`] };
    },
  },
  // Guardian: "If you would take 50–165 damage within 2.5 seconds or lethal damage, you [and a
  // Guarded ally] gain a shield for 40–150 (+20% AP) (+6% bonus health) for 2 seconds."
  // Cooldown 75–40 s.
  8465: {
    options: [{ id: 'inEhp', label: 'Self shield counts in eHP', type: 'boolean', default: true, affects: ['ehp'] }],
    notes: [
      'The self shield counts once toward eHP (it triggers on burst damage, so it is up in any real fight). Scaled by heal and shield power.',
      'Guarding allies is not modeled.',
    ],
    defense(ctx) {
      if (!ctx.opt<boolean>('inEhp')) return undefined;
      const s = ctx.sheet;
      const shield =
        (byLevel(40, 150, s.level) + 0.2 * s.total.ap + 0.06 * bonus(s, 'health'));
      return { shield, describe: () => [`Guardian: ${fmt(shield)} shield`] };
    },
  },
  8446: notesOnly('Turret damage: structures are not part of any metric.'),
  // Font of Life: "Slowing or immobilizing an enemy champion heals you and the nearest and most wounded
  // allied champion within 1000 units for 10–50 (ranged: 70%)" (level). 20 s cooldown.
  8463: {
    hooks: {
      onCC(sim, kind) {
        if (kind !== 'slow' && !isImmobilize(kind)) return;
        const st = sim.state(fontState);
        if (sim.t < st.readyAt) return;
        st.readyAt = sim.t + 20;
        const heal = byLevel(10, 50, sim.level) * (sim.isMelee ? 1 : 0.7);
        sim.heal(heal, { source: 'Font of Life', effectId: rid(8463) });
        sim.heal(heal, { source: 'Font of Life', effectId: rid(8463), ally: true });
      },
    },
  },
  // Shield Bash: "Whenever you gain a shield, your next attack against an enemy champion is
  // empowered to deal 5–30 (+2.5% bonus health) (+15% shield amount) bonus adaptive damage on-hit."
  8401: {
    options: [
      { id: 'charged', label: 'Shielded at fight start', type: 'boolean', default: true, affects: ['damage'] },
      {
        id: 'interval',
        label: 'Gain a shield every (s)',
        type: 'number',
        default: 0,
        min: 0,
        max: 120,
        step: 1,
        affects: ['damage'],
        help: '0 = only the shield at fight start. Shields are not simulated: set how often your kit or items shield you.',
      },
      { id: 'shieldAmount', label: 'Shield amount', type: 'number', default: 0, min: 0, max: 2000, step: 10, affects: ['damage'] },
    ],
    notes: ['Shields are not simulated: the empowered attacks follow the options.'],
    hooks: {
      onAttack(sim, hit) {
        const st = sim.state(shieldBashState);
        if (sim.t < st.readyAt) return;
        const interval = sim.opt<number>(SHIELD_BASH, 'interval');
        st.readyAt = interval > 0 ? sim.t + interval : Infinity;
        hit.addOnHit({
          source: 'Shield Bash',
          effectId: SHIELD_BASH,
          type: adaptiveType(sim),
          raw:
            byLevel(5, 30, sim.level) + 0.025 * bonus(sim.sheet, 'health') + 0.15 * sim.opt<number>(SHIELD_BASH, 'shieldAmount'),
          tags: ['onHit', 'rune', 'proc'],
        });
      },
    },
  },
  // Conditioning: after 12 minutes, +8 armor and MR, and total armor/MR increased by 3%.
  8429: {
    assumptions: ['gameMinute'],
    modifiers: (ctx) =>
      ctx.gameMinute >= 12
        ? [
            { stat: 'armor', op: 'add', value: 8, kind: 'rune' },
            { stat: 'mr', op: 'add', value: 8, kind: 'rune' },
            { stat: 'armor', op: 'mul', value: 1.03 },
            { stat: 'mr', op: 'mul', value: 1.03 },
          ]
        : [],
  },
  8444: notesOnly('Health regeneration after taking damage: healing is not part of any metric.'),
  // Bone Plating: "After taking damage from an enemy champion, the next 3 spells or attacks you
  // receive from that champion within 1.5 seconds deal 30–60 less damage (including true damage)."
  // 55 s cooldown.
  8473: {
    options: [{ id: 'inEhp', label: 'Counts in eHP', type: 'boolean', default: true, affects: ['ehp'] }],
    notes: [
      'Counted once in eHP as 3 × the flat reduction of extra health (each of the 3 hits is assumed to deal at least that much).',
    ],
    defense(ctx) {
      if (!ctx.opt<boolean>('inEhp')) return undefined;
      const per = byLevel(30, 60, ctx.sheet.level);
      const shield = 3 * per;
      return { shield, describe: () => [`Bone Plating: 3 × ${fmt(per)} damage blocked`] };
    },
  },
  // Overgrowth: 3 bonus health per stack; at 15 stacks base and bonus health +3.5%.
  8451: {
    options: [
      {
        id: 'stacks',
        label: 'Overgrowth stacks (3 health each; +3.5% max health from 15)',
        type: 'number',
        default: 25,
        min: 0,
        max: 100,
        step: 1,
        affects: ['damage', 'ehp'],
        help: 'One stack per 8 minions or monsters absorbed (120 absorbed = 15 stacks). Its in-game tooltip shows the count. 0 for a fresh Practice Tool game.',
      },
    ],
    modifiers: (ctx) => {
      const stacks = ctx.opt<number>('stacks');
      return [
        { stat: 'health', op: 'add', value: 3 * stacks, kind: 'rune' },
        ...(stacks >= 15 ? [{ stat: 'health' as const, op: 'mulAll' as const, value: 1.035 }] : []),
      ];
    },
  },
  // Revitalize: "Grants 5% heal and shield power. Incoming healing and shielding are increased by
  // 10% while you are below 40% of your maximum health."
  8453: {
    assumptions: ['selfHealthPct'],
    notes: ['The +10% below 40% health is added as heal and shield power. Outgoing heals and shields on allies are not modeled.'],
    modifiers: (ctx) => [{ stat: 'healShieldPower', op: 'add', value: ctx.selfHealthPct < 40 ? 15 : 5, kind: 'rune' }],
  },
  // Unflinching: "While afflicted with crowd control from enemy champions, gain 10 bonus armor
  // and 10 bonus magic resistance, lingering for 2 seconds after the impairment ends."
  8242: {
    options: [{ id: 'activeInEhp', label: 'Crowd-controlled in eHP', type: 'boolean', default: false, affects: ['ehp'] }],
    defense(ctx) {
      if (!ctx.opt<boolean>('activeInEhp')) return undefined;
      return { armor: 10, mr: 10, describe: () => ['Unflinching: +10 armor, +10 MR'] };
    },
  },
};
