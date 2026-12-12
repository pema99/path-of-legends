# Writing a champion kit

A kit is one TypeScript module per champion, `src/content/champions/<camelKey>.ts`, exporting a
`ChampionKit` (see `src/engine/types.ts`). Any such export in that folder is registered
automatically (`index.ts` globs the folder); there is no list to edit.
`tahmKench.ts` is the reference example. The engine never names champions; everything about a
champion lives in its kit.

## Sources

1. **`reference/kits/<Key>.json`** (from `npm run sync-kits`, CommunityDragon game data): per
   ability, its spells with cooldowns, costs, cast times, missile speeds, per-rank `values`, and
   the game's own damage `formulas` rendered readably, e.g.
   `"TotalDamage": "BaseDamage + 0.8 × AP"`, `"0.04 × bonus max health"`. Ranks are listed
   1..maxRank; a single number means constant across ranks. `otherSpells` holds spells not tied
   to a slot (other forms, empowered variants). This is the numeric ground truth.
2. **The League Wiki** (`https://wiki.leagueoflegends.com/en-us/<Champion>`; ability data at
   `Template:Data_<Champion>/<Ability name>?action=raw`): mechanics, interactions, notes, cast
   times. Use it to understand *how* an ability works and to cross-check numbers. When the wiki
   and game data disagree on a number, use game data and mention it in a code comment,
   except for **cooldowns**: use `ddragonCooldown` (it matches the wiki; the game data base
   cooldown field is sometimes stale). `cooldowns.test.ts` checks every kit against it.

Quote the wiki's ability text (shortened) in a comment above each ability, as `tahmKench.ts`
does, so the numbers can be checked against it.

## Structure

```ts
const ID = 'kit:<Key>';                // effect id; options are stored under it
const Q_BASE = [80, 115, 150, 185, 220];  // per-rank arrays, read with rankValue(arr, rank)

const effect: Effect = {               // passive + always-on behaviour
  id: ID, name: '<Name>', kind: 'kit',
  options: [...],                      // user-facing choices (see below)
  notes: [...],                        // ≤ 3 short, genuine simplifications
  modifiers: (ctx) => [...],           // stat changes (passive AD per level, stacks...)
  hooks: { onAttack, onCast, onDamage, amp, init, periodic, ... },
  defense: (ctx) => ({ shield, reduction, healthPoolMultiplier, ... }),   // eHP
};

export const <camelKey>: ChampionKit = {
  key: '<Key>', effect,
  passive: { name, icon: kitIcon('<Key>', 'P'), describe(sheet, level) { return [...]; } },
  defaultMaxOrder: ['Q', 'E', 'W'],    // most common max order
  defaultCombo: [...],                 // a typical all-in, using AA where autos weave
  defaultPriority: [...],              // long-run DPS priority: usually R, then basics, then 'AA'
  abilities: { Q: {...}, W: {...}, E: {...}, R: {...} },
};
```

Each `AbilityDef`:

- `cooldown(rank, sheet?)`: base cooldown before haste. Use `sheet` when it scales with stats
  (Yasuo Q with attack speed). `lockout(rank, sheet?)`: how long the champion can't act
  (cast time; channel duration). Use 0 for instant casts and toggles.
- `targetsEnemy`: true if it damages the target (then it needs the target to be targetable,
  and the contract test requires it to deal damage when cast alone).
- `canCast(sim, rank)`: cast conditions (stacks, forms, a recast window). Analytical mode
  ignores them.
- `cast(sim, rank)`: apply the ability. Delays and travel time go through `sim.schedule`.
- `describe(rank, sheet, target)`: 1–3 tooltip lines with the computed numbers.
- Abilities that deal no damage (pure shields, movement) still need a def: `targetsEnemy:
  false`, `canCast: () => false` if casting them can never matter for damage, or apply their
  buff (e.g. an attack-speed steroid via `sim.setBuff`).

Helpers in `src/content/champions/shared.ts`: `kitIcon`, `hit(...)` for damage instances,
`dot(...)` for damage over time. In `src/content/util.ts`: `rankValue`, `byLevel` (linear), `byLevelGrowth` (the stat-growth curve: reference formulas print `byLevelGrowth(...)` when the game data sets mScaleByStatProgressionMultiplier), `fmt`.

## Simulation API (`SimApi`)

- `sim.deal(inst)`: deal damage now. Tags: `'ability'` for champion ability damage (it triggers
  Liandry's, Electrocute...), plus `'aoe'`, `'dot'`, `'onHit'` where true. `slot` = 'Q'/'W'/'E'/
  'R'/'P' for the breakdown. Raw damage before resists; the engine applies mitigation.
- `sim.strike(inst)`: damage that applies on-hit effects (Gangplank Q, Jayce W). Runs every
  on-hit (items, runes, your own passive on-hit) then deals `inst`.
- `sim.critMultiplier(critDamage?)`: expected crit multiplier for abilities that can crit.
  Base crit damage is **200%** (`BASE_CRIT_DAMAGE`; it was 175% until V26.01). Never hard-code
  175/200: use `totalCritDamage(sheet)` (e.g. 2.3 with Infinity Edge) and scale from it, e.g. a
  "crits for 60% damage" modifier is `1 + 0.6 × (totalCritDamage(sheet) − 1)`.
- Basic attacks: hook `onAttack(sim, hit)` to add on-hit damage (`hit.addOnHit`) or change the
  attack itself via `hit.basic` (`multiplier`, `flat`, `type`, `canCrit`, `source`).
  `sim.resetAttack()` resets the attack timer (auto-attack resets).
- Cooldowns: `sim.refundCooldown(slot, fraction)`, `sim.setCooldown(slot, baseSeconds)` (start
  it now, with haste; for recasts whose cooldown starts on the last cast, or forms),
  `sim.setCooldownRemaining(slot, s)`, `sim.cooldownRemaining(slot)`.
- Buffs: `sim.setBuff(id, modifiers, duration)` / `clearBuff` / `hasBuff` (stat steroids).
- Target: `sim.target.hp`, `.maxHp`, stacks (`addStacks`, `getStacks`, `clearStacks`),
  debuffs, `untargetableUntil`. `sim.applyCC(kind, duration)` for CC (Aftershock etc. listen).
  `sim.dash()` whenever the champion dashes, blinks or leaps.
- Per-run state: declare `const st = simState(() => ({ ... }))` at module level and read
  `sim.state(st)`; never keep state in module variables.
- `sim.opt(ID, 'optionId')` reads the kit's options; `sim.rank(slot)`, `sim.level`, `sim.sheet`.

## Forms, recasts and special cast rules

- **Recasts** (Lee Sin Q2, Akali E2, Zed W2…): `recast: { window, cast, canRecast?, lockout?,
  cooldownOnRecast? }` on the AbilityDef. Pressing the slot again inside the window performs
  the recast (no cooldown wait); it counts as an ability cast. `cooldownOnRecast` starts the
  cooldown at the recast (or when the window closes). `sim.recastReady(slot)` tells whether the
  window is open. Analytical mode counts one use as both casts.
- **Forms** (Jayce, Nidalee, Elise, Gnar…): keep the current form in `simState`, dispatch in
  `cast`, and read it in `cooldown(rank, sheet, sim)` / `lockout(rank, sheet, sim)`, which get
  `sim` in simulation. Save and restore the other form's cooldowns with `cooldownRemaining` /
  `setCooldownRemaining`. Call `sim.setMelee(bool)` when the form changes range. Mark the
  transform `isCast: false` so it doesn't count as casting an ability (no Spellblade). Give
  `forms: [{ name, icon }, …]` so the UI shows both forms. Second-form icons aren't in Data Dragon:
  use `formIcon('<Key>', stem)` with the stem listed as `icon` on that spell in
  `reference/kits/<Key>.json` (e.g. `formIcon('Jayce', 'JayceQ_Ranged')`).
- **Static cooldowns** not reduced by ability haste: `noHaste: true`.
- **Can cast but not attack** (Garen's spin, channels you can weave abilities into): lockout 0
  plus `sim.blockAttacks(seconds)`.
- **Rank-based passive stats**: `modifiers(ctx)` can read `ctx.rank(slot)`.
- **Attack-speed cap** above 2.5: add to the `attackSpeedCap` stat (attacks per second).
- **Crowd control kinds**: slow, silence, stun, knockup, suppress, root, fear, charm, taunt,
  sleep. All but slow and silence count as immobilizing (Aftershock, Glacial, Mandate).
- **Pets and clones applying on-hits**: `sim.strike(inst, { onHitScale: 0.6 })`.

## Analytical formulas (`analytic`)

Analytical mode doesn't run `cast()` or the hooks: each ability has an `analytic` closed form,
and so does the passive effect when it has hooks (`engine/analytic.ts`, DESIGN §4.5).

- `damage(rank, ctx, w)`: per use, `{ physical, magic, true }` or labelled parts (label them
  like the simulation's rows; a passive's part labelled `Q · …` belongs to Q). `w` is the
  window: casts per second in a rotation, or a combo's timeline (`castTimes`, `autoTimes`,
  `attackTimes` with `attackWeights` and `attackHits`, `presses`).
- Counts for other effects: `hits`, `attacks` (strikes with on-hit; `onHitScale`,
  `attackSpacing`, `attackDelay` place them on a combo's timeline), `cc`, `immobilize`,
  `dash`. Timing: `lockout`, `blocksAttacks`, `cycleExtra` (cooldown starting late), `period`
  (refunds, resets, resources), `charges`, `presses` (per use; default 2 with a recast),
  `resets`. Combos only: `comboCooldown` (by use and cast time: stacks, marks),
  `comboPresses` (each press's gap, lockout and attack block), `resetsCooldowns`,
  `refundsCooldown` (a cooldown cut when something lands).
- The passive: `stats` (buffs as uptimes), `damage`, `restore`, `shred`, `amp`,
  `cooldownRate`, `autoAttack` (an attack's damage when the kit changes it), `adjust`,
  `meleeShare` (form swappers: items and runes blend melee and ranged values), and `late` to
  read the damage dealt. Items: `armedAttackSpeed` (Spellblade's attack speed while armed).
- Use helpers from `engine/analytic.ts` (`procs`, `attackProcs`, `castProcs`, `uptime`,
  `hitShare`, `stacksOf`, `critFactor`, `unfollowed`, `autoHits`, `addStrikes`). Where order
  matters in a combo, walk its timeline (hits at `attackHits`: a ranged attack lands before the
  next step); in a rotation use steady-state rates. Cast conditions are ignored.
- Check against the simulation: `npx vite-node scripts/analytic-check.ts <Champion>` prints both
  breakdowns at level 18.

## Options and notes

Surface genuinely ambiguous or situational mechanics as **options** with the most common
in-game case as default: stacks gained over a game (Nasus Q, Veigar, Thresh souls), hit counts
for multi-hit abilities, whether a skillshot hits its sweet spot, which form or weapon is used.
Label them plainly; `help` only when the label can't say it. Mark `affects: ['damage']` or
`['ehp']`.

`notes` are for real simplifications a player would want to know, at most three, one line
each. No "not modelled" lists: utility (slows, movement, vision, healing) simply isn't part of
any metric. Mana and energy costs are not modelled.

## Out of scope (ignore)

Healing and lifesteal (no metric uses them), movement speed, ranges and positioning, minion
or monster damage, ally-targeted effects, resource costs. Shields and damage reduction on
yourself go in `defense()` because they change eHP.

## Non-standard rank rules

Set `ranks: { ultLevels: [1, 6, 11, 16], freeUlt: true }` on the kit for champions whose R
starts at level 1 and/or doesn't cost skill points (Jayce, Elise, Nidalee: free; Karma: R at 1).
Basic abilities with 6 ranks just set `maxRank: 6`.

## Tests

`src/content/champions/kits.test.ts` checks every registered kit automatically (finite
numbers, each damaging ability deals damage alone, tooltips render, all metrics evaluate at
levels 1/6/11/18). Add `<camelKey>.test.ts` with 2–4 checks of exact numbers against the wiki
(e.g. Q damage at rank 5 with 100 AP vs a 0-resist target) and any special mechanic.

Run `npx tsc -p .` and `npx vitest run src/content/champions`.
