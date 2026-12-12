# Path of Legends: Design Document

A League of Legends build calculator and optimizer, aiming for Path of Building–level
fidelity: every number traceable to a source, every mechanic modeled explicitly, and
every simplification visible to the user.

## 1. Goals

The user specifies:

- **My champion**: level and ability ranks.
- **Enemy champion**: level, plus extra armor/MR/HP standing in for enemy items.
- **Runes**: primary and secondary tree plus stat shards.
- **Scenario**: which abilities are used, as a combo or as a DPS rotation.

The app then:

1. Computes a full **stat sheet** and a **damage breakdown** for the current build.
2. **Ranks item builds** by a selected metric:
   - Combo damage (one execution of a sequence such as `AA Q AA W R`)
   - DPS in the limit (long-run average), using a priority list
   - Effective HP with a configurable physical/magic/true split
   - Any of the above per 1000 gold
3. Shows the **best build at each champion level** (1–18) for the selected metric.
4. Supports **locked items** (always included) and a configurable **candidate pool**.

Non-goals for now: laning and gold simulation, simulated ally champions (allies only lend
items and buffs, §4.5), minion and monster damage, and mana as a constraint on the combo and
DPS rotation (only "Damage until out of mana" spends it). These are listed in §9.

## 2. Staging

| Stage | Scope |
|------|-------|
| **1 (this version)** | Tahm Kench kit. ~35 items with modeled passives, plus stats-only data for all SR items. ~20 modeled runes plus shards. Combo and steady-state DPS sim. eHP. Optimizer with locks, pool and unique groups. Level sweep. Settings for every assumption. |
| 2 | More champion kits; enemy kits (enemy damage profile for eHP); remaining item passives. |
| 3 | Rune optimization (same optimizer over rune pages; see §7.4). |
| 4 | Gold-budget and build-order optimization; enemy item presets; patch diffing. |

## 3. Data pipeline

`npm run sync-data` (`scripts/sync-data.mjs`) writes a snapshot into
`src/data/generated/`. The snapshot is committed, so the app is reproducible and
works offline (icons excepted).

| File | Source | Contents |
|------|--------|----------|
| `champions.json` | Wiki `Module:ChampionData/data` + Data Dragon keys | Base stats and per-level growth for every champion |
| `items.json` | Wiki `Module:ItemData/data` | SR items: stats, cost, passive text, recipe |
| `runes.json` | Data Dragon `runesReforged.json` | Rune tree structure and icons |
| `kit-icons.json` | Data Dragon champion detail | Ability icons for champions that have kit modules |
| `popular-items.json` | Lolalytics (`npm run sync-popular`) | Per champion and role: games analysed and the % of games each item is built in (ranked solo, Emerald+, current patch). Drives the Recommended pool. |

**Why the wiki over Data Dragon for numbers?** Data Dragon item stats are incomplete
(no ability haste or lethality on many items) and its ability tooltips are often stale.
The wiki's Lua modules are maintained per patch. Ability numbers are cross-checked
against CommunityDragon's raw game data (`*.bin.json`). For example, Tahm's passive
level scaling is `ByCharLevelBreakpoints` (5 + 5/level, flat from 12), which the wiki's
`{{pp|5 to 60 for 12}}` notation leaves ambiguous.

Icons are loaded from the Data Dragon CDN (items, champions, abilities, runes) and from
CommunityDragon (stat shards).

**Numbers that drive calculations are transcribed into content modules by hand**, with
the wiki text kept next to them as a comment. Passive text is prose, so it can't be
executed. The generated JSON supplies base stats, item stats and costs automatically.

## 4. Architecture

```
src/
  data/        typed access to generated JSON, icon URLs
  engine/      game-agnostic math: stats, damage, simulation, metrics, optimizer
  content/     game-specific behavior: champion kits, item and rune effects
  ui/          React components and state
```

The core rule: **the engine knows no item or champion names.** Everything specific
lives in `content/` and plugs in through a small set of interfaces. Adding a champion
or item means adding a module, not editing the engine.

### 4.1 Effects: the unit of extensibility

Items, runes, shards, champion passives and (later) buffs such as Baron are all `Effect`s:

```ts
interface Effect {
  id: string;                          // 'item:3084', 'rune:8437', 'kit:TahmKench'
  options?: OptionDef[];               // user-configurable: stacks, toggles
  notes?: string[];                    // simplifications, shown in the UI
  modifiers?(ctx): Modifier[];         // stat contributions
  hooks?: SimHooks;                    // combat behavior
  defense?(ctx): DefenseContribution;  // eHP: shields, damage reduction
}
```

Item stats from the wiki are added automatically. An item module only implements
what its passive does. Only items with a module (a modeled passive, or a passive that
is irrelevant to every metric) are offered in the UI. Items without one exist in the
data but are hidden until a module is written.

### 4.2 Stat resolution (PoB-style modifier stages)

A stat sheet is the result of applying `Modifier`s in ordered **stages**. Each
modifier is `{ stat, op: 'add' | 'mul', value: number | (sheet) => number, stage }`.
Within a stage, all `add`s are applied before all `mul`s. A function-valued modifier
reads the sheet as it stood at the end of the previous stage. This handles
conversions and dependency order deterministically.

| Stage | Contents | Examples |
|------:|----------|----------|
| 0 | Base stats from level: `base + growth × (n−1) × (0.7025 + 0.0175 × (n−1))` | |
| 1 | Flat stats from items, runes and shards; configured stacks | Mejai's, Heartsteel stacks |
| 2 | Percentage increases to HP and resists | Overgrowth, Warmog's, Jak'Sho, Conditioning |
| 2.5 | Adaptive force resolves to AD or AP (by bonus AD vs AP at this point) | Shards, Gathering Storm |
| 3 | Conversions | Riftmaker (AP from bonus HP) |
| 4 | Final AP/AD multipliers | Rabadon's |

The sheet keeps `base` and `total`; `bonus = total − base`. This matters because many
of Tahm's ratios scale on **bonus** health.

During simulation, temporary buffs (Conqueror stacks, Bandlepipes attack speed) are
modifiers too. The sim re-resolves the sheet when its buff set changes, so a
Conqueror AP stack is still amplified by Rabadon's.

### 4.3 Damage pipeline

Every hit is a `DamageInstance`:
`{ source, type: physical|magic|true, raw, tags: basic|onHit|ability|dot|proc|item|rune, abilitySlot? }`

1. **Raw damage**, computed by the emitting effect from the current sheet.
2. **Amplifiers**: the product of `(1 + amp)` from all `damageAmp` hooks. Examples:
   Liandry's Suffering, Riftmaker, Abyssal Mask, Expose Weakness, Cut Down,
   Coup de Grace, Press the Attack.
3. **Mitigation**: effective resist is computed in wiki order. Flat reduction, then %
   reduction, then % penetration, then flat penetration and lethality. Reductions can
   go negative; penetration cannot. The multiplier is `100/(100+R)` for `R ≥ 0` and
   `2 − 100/(100−R)` otherwise.
4. **Apply**: reduce target HP, record in the breakdown by source, fire `onDamageDealt`
   hooks (Bloodletter stacks, Liandry's burn, Conqueror, Scorch, Comet).

### 4.4 Combat simulator

A deterministic discrete-event simulation (`engine/sim`). It tracks:

- Time, ability cooldowns (with ability haste) and the attack timer (`1/AS`).
- Lockouts: cast times and channels (Tahm W is 1.5 s to impact, 2 s total).
- Target state: HP, stacks (An Acquired Taste, Vile Decay, PTA), debuffs, untargetability (Devour).
- A scheduled event queue for DoTs, delayed hits (Regurgitate, Comet, Scorch) and periodic effects (Sunfire ticks).

Two modes share the same engine:

- **Combo**: run an explicit action list in order. An action waits for its cooldown
  if needed. DoTs may finish after the last action (an assumption setting).
- **Steady state (DPS in the limit)**: repeatedly cast the first ready ability from the
  priority list, auto-attacking when nothing is ready (if AA is selected). DPS is the
  long-run average:
  - After a 5 s warm-up, so openers don't count, damage is averaged over a window with
    a Hann (sin²) taper. With a hard-edged window, the error from cooldowns caught
    mid-cycle shrinks only linearly with window length; with the taper it shrinks
    roughly with the square.
  - The window must outlast the slow "beat" between the attack timer and ability
    cooldowns. Autos fill the gaps between casts, so the auto-attack rate drifts over
    roughly 200 s. The window is therefore at least 240 s, and at least 4 cycles of
    the longest cooldown, capped at 600 s.
  - Checked against 3000 s runs (test): within about 1%, usually under 0.2%.
  - The cost is about 0.23 ms per evaluation in Node, versus about 0.015 ms for a combo.

Champion kits implement `AbilityDef.cast(sim, rank)`. The ability emits damage,
applies stacks and schedules follow-ups through the sim API. Items react via hooks,
so Liandry's never needs to know about Tahm Kench.

### 4.5 Metrics

A metric is an **expression** over metric variables (`model/metrics.ts`,
`model/metricExpr.ts`): `combo`, `dps * ehp`, `pow(combo, 0.6) * pow(ehp, 0.4)`,
`sehp + 2 * allyHps`, `armor + mr`. Presets are just named expressions (Combo, DPS, eHP,
eHP+ (with sustain), Healing & shielding / s, DPS × eHP, Combo × eHP). **Per gold** divides any
metric by build cost (× 1000).

- **Variables.** Results: `combo`, `dps`, `ehp`, `sehp` (eHP+ with sustain), `hps` /
  `selfHps` / `allyHps` (healing and shielding per second in the DPS rotation),
  `comboHeal` (healing and shielding in the combo). Stats: every stat-sheet key (`ap`,
  `armor`, `mr`, `moveSpeed`…), `aps` (attacks per second) and `ms` (final movement speed
  with the game's soft caps).
- **Language.** `+ - * / ^`, parentheses, `pow sqrt log exp abs min max`. A hand-written
  parser (no eval) compiles to closures over the evaluation: a bare variable compiles to its
  own getter and `a * b` to one multiplication, so presets cost nothing extra; only custom
  expressions get a finite-value guard.
- **What gets computed.** Each variable declares what it needs (combo sim, DPS sim, eHP, or
  only the stat sheet); an expression computes only those. Stat-only metrics skip simulation.
- **Pruning.** Dominance pruning is exact only for metrics that never decrease as a variable
  grows. A monotonicity analysis of the expression tree (sign tracking through `+ - * /`,
  powers with constant exponents, monotone functions) decides it; otherwise pruning is off
  for that search. Variables also add their stats to the relevant set (life steal and omnivamp
  for healing; a stat variable its own stat), and combo variables add the combo's exact timing
  stats.
- **Healing and shielding.** The simulator records heals and shields (`sim.heal`,
  `sim.shield`) as breakdown rows typed `heal` / `shield`, on yourself or an ally; damage
  totals skip them. Heal and shield power scales effect heals, drains included (Conqueror,
  Trundle's Subjugate: the wiki's Healing page lists them as heals, apart from vamp), but not
  life steal, omnivamp, physical vamp (Aatrox E, Ambessa R) or regeneration;
  healing and shielding received (Spirit Visage) scales what you receive. Life steal (basic
  attacks and their on-hits) and omnivamp (all damage) heal from damage dealt. Your own health
  isn't simulated, so there's no overheal cap. Modeled sources: life steal, omnivamp, Grasp,
  Conqueror, Fleet Footwork, Taste of Blood, Font of Life (self and ally), Sundered Sky, Dusk and
  Dawn, Eclipse, Redemption (ally), Locket's Devotion (self and ally), Mikael's Purify (ally),
  Echoes of Helia and Moonstone Renewer (on ally heals and shields), Unending Despair, Riftmaker,
  Immortal Path (received below half health), Diadem of Songs (ally, every second), Axiom Arcanist
  (+12% to ultimate heals on allies and shields), and every champion kit's heals and
  shields (kit helpers `heal()` / `shield()`). Conventions: a restore is recorded when the
  ability lands; missing-health heals read the health setting; an ally-targeted heal or shield
  counts on the ally, an area one on yourself and one ally; a self-shield already in the kit's
  eHP defense is marked `inEhp` under the same option. Pure heal or shield abilities are castable
  and sit at the end of the default rotation (Udyr's Mantle Stance too), except Meditate (a
  channel that costs damage), Lamb's Respite and Stand United. Sett's missing-health
  regeneration (Heart of the Half-Beast) is modeled, at the health setting: it's his passive and
  large at low health. Yuumi attached to her Best Friend gains 4–8% heal and shield power, and
  the Best Friend's attacks heal them (attack rate option). Not modeled:
  heals on takedowns or kills, other health regeneration, out-of-combat regeneration, health costs and refunds, grey health,
  Lifeline shields (conditional on dropping low; they stay eHP contributions).
- **eHP+ (with sustain)** = eHP with the health pool raised by your own healing and shielding per
  second (DPS rotation) × the fight length setting: each restored point of health is worth
  eHP / pool. Shields already counted as eHP defense contributions (Eclipse with its eHP
  option on) are marked `inEhp` and left out, so they aren't counted twice.
- **Nearby enemies** (global setting, 0–4): damage tagged `aoe` also lands on that many enemies
  with the target's resists, as breakdown rows marked `nearby` (`isSideRow`), outside the
  target's totals. `teamCombo` / `teamDps` add them. Damage to them triggers no hooks; omnivamp
  heals from it (it isn't reduced against champions).
- **Out of mana** (`oomDamage`, `oomTime`, preset "Damage until out of mana"): the DPS rotation
  from full mana (`Simulator.runUntilOom`) until the next ability costs more than is left, at
  most 180 s. Costs per rank come from Data Dragon (`scripts/gen-costs.mjs` →
  `costs.json`, mana champions only); regeneration is the champion's base mana regen at the
  level × (1 + bonus mana regen %). Recasts and item actives are free; damage still in flight
  when mana runs out isn't counted. Champions without mana never run out.
- **UI.** One metric picker (Simulate and Optimize): presets, a damage-vs-tankiness balance
  slider (`pow(damage, w) * pow(tank, 1 − w)`), a multiply builder (an exponent per result
  variable) and the expression box. Simulate shows the chosen metric's value and the base
  values (Combo, DPS, eHP, eHP+, HPS), and only the config and breakdown cards the metric's
  variables use.

**Damage model: Simulated or Analytical** (global toggle; it applies to Simulate and Optimize).

- *Simulated* runs the combo or rotation through the combat simulator, so every
  interaction is modeled.
- *Analytical* (`engine/analytic.ts`): closed-form expected values, no simulation. Every
  ability, kit passive, item and rune declares its contribution (`analytic` on abilities and
  effects), from which:
  - **The window.** In a rotation, casts per second at the hasted cooldown (or an ability's own
    period: charges, refunds, resources, post-effect cooldowns), attacks in the time left
    (lockouts, attack-timer resets), item actives on their cooldowns. In a combo, a timeline of
    the presses: cooldowns and charges, an attack starting when the attack timer allows, the
    next action after its windup; attacks within abilities (strikes) join the attack timeline.
  - **Stats** from buffs are averaged over the window (uptimes), resolved once, and the window
    is counted again at that sheet.
  - **Damage** per cast and per window: proc counts under internal cooldowns, stacks, uptimes,
    empowered attacks. Where order matters (stacks consumed by the next hit, marks, charges),
    formulas walk the combo timeline; in a rotation they use steady-state rates.
  - **Mitigation** as in the simulation: shred and penetration, amplifiers, life steal and
    omnivamp, heal and shield power. Effects reading the damage dealt (Stormsurge, Death Mark,
    Soul Unbound) come last.
  - **Target health**: a rotation's target respawns (health uniform over the fight) unless the
    setting freezes it; a combo's falls along the timeline, so formulas reading it (executes,
    missing-health damage) get a second pass, only when one reads it.
  - Cast conditions are ignored (Devour without stacks still counts).
  - Accuracy: against the simulation at level 18 without items, a mean error of 2.5% (DPS) and
    2.2% (combo); 144 and 141 of 173 champions within 5%. Speed: about 0.2–0.3 ms per DPS
    evaluation against 1.3–6.6 ms simulated; a combo, a short sequence, is cheap to simulate
    either way (0.3 ms against 0.2 ms).
  - Content without formulas falls back to the measured model (`model/expression.ts`: the
    simulation over a short steady-state window).

**eHP**: with incoming split `p/m/t` and effective resists after enemy penetration,
`raw damage to kill = (HP + shields) / (p·mulA·(1−DRphys) + m·mulM·(1−DRmag) + t·(1−DRtrue))`.
Physical damage splits further into abilities, basic attacks and crits (settings: basic-attack
share of physical, crit share of attacks; defaults 50% / 50%): `basic` reductions (Plated
Steelcaps −10%, Frozen Heart's −20% attack speed) and `crit` reductions (Randuin's −30%) apply
to their shares.

**Allies** (scenario): allies' items (Ardent Censer, Staff of Flowing Water, Black Cleaver,
Bloodletter's Curse, Abyssal Mask, Locket, Mikael's, Knight's Vow) and allied champions' buffs
(Lulu W, Yuumi E, Janna E, Renata W, Jarvan IV E as stats; Nami E and Sona Q as empowered
attacks on their cooldowns), at max rank without the ally's AP. Buffs count as always up and
shred at full stacks; Locket and Mikael's count once in eHP (`content/allies.ts`), scaled by your
healing and shielding received but not by your heal and shield power (it's the ally's). An ally's
item you also own adds nothing (the same buff or debuff doesn't stack with itself; Knight's Vow
tethers exclude each other), except Mikael's Blessing (yours heals the ally, theirs heals you).
Type-restricted shields (Kaenic Rookern) count only while the incoming damage of that
type would break them. Tahm's Thick Skin grey health is an assumption setting.

### 4.6 Optimizer

Input: base loadout, candidate pool, locked items, slot count, metric.

- Builds are **combinations**; order doesn't affect final stats.
- Tier 3 boots (Feats of Strength upgrades, same gold as their tier 2) are buildable and in the
  All pool, not in Recommended pools (the popularity data has none).
- **Pseudo-items** (pool editor, lock only): *Any boots* (locked by default) and *Any support item*
  require one item of that group: the search runs once per choice in the pool (that item locked,
  the group's other items out of the pool) and merges the results. Met already by a locked real item;
  boots are dropped for Cassiopeia, who can't buy them (she never gets boots at all).
- Constraints: at most one boots, plus unique groups (Immolate, Spellblade, Hydra,
  Support, Lifeline…), which are maintained in `content/items/groups.ts`.
- **Recommended pool (default):** the items players actually build on the champion.
  These are items built in ≥2% of games in any role with ≥100 games, or across all
  roles combined (`recommendedPool`). The data is a committed snapshot of Lolalytics
  stats (`npm run sync-popular`); the app never contacts the site. "All" and "None"
  are alternatives. For Tahm Kench this gives 29 items.
- **Screening:** a pool with more than 30 candidates after pruning is screened down to
  30 (`screenCandidates`). Each item is scored alone, and also in context: swapped into
  a greedy reference build, so synergy items like Rabadon's survive. The top 20 in
  context are kept, then the top alone up to 25, then more in context up to 30. This
  costs about candidates × (2 × free slots + 1) evaluations.
  - Screening is approximate.
  - Tests check that 4-item searches over the full pool find the same best build as an
    unscreened exhaustive search for combo and eHP. A manual check matched the top 3
    for DPS, 11× faster.
  - With 30 candidates, a 6-item search is at most C(30, 5) = 142,506 builds, so it
    stays exhaustive.
- **Exhaustive search** when the combination count is at most 250k; otherwise a
  **beam search**, adding one item per step and keeping the best partial builds. Beam
  search can't find the optimum reliably, since it judges builds before they're
  complete; with screening it's only a fallback.
- **Dominance pruning** (exact). Item A dominates item B for a metric when swapping
  B → A can never lower the result:
  - B is *linear*: its only effect on the metric is a fixed stat vector.
  - A has at least as much of every stat the metric reads.
  - A fits wherever B fits (A's unique groups ⊆ B's).
  - For per-gold ranking, A costs no more.

  Each metric declares the stats it reads (`relevantStats`) and the ones that must be
  *equal* rather than greater (`exactStats`). For combo damage that is ability haste
  and attack speed, since a faster combo gives immolate ticks less time.
  Pruning works at two levels. An item with ≥ k dominators (k = free slots) is dropped
  up front. Inside the search, candidates are ordered so dominators come first, and a
  branch that adds B after skipping one of its dominators is cut.
  The best build is unchanged; a test checks this against brute force. The top-K list
  ranks the non-dominated builds. Pruning is disabled when Jack of All Trades is
  selected, because that rune rewards stat *variety*.
  This relies on one assumption: modeled behaviors never lower a metric.
- **Precomputed evaluator** (`makeEvaluator`). The base sheet, target, options and
  kit/shard modifiers are computed once per search. Item modifiers are cached per item.
  Sim hooks are indexed by type. Display strings (eHP breakdown lines) are built lazily.
- A top-K heap holds the results. Every result carries all metrics, so the table can
  show secondary columns.
- Runs in a **Web Worker pool** with progress reporting. Exhaustive searches are sharded
  across workers, so the UI never blocks.
- **Level sweep**: rerun for levels 1–18. Ability ranks come from a configurable skill
  order (R at 6/11/16, otherwise max order such as Q > W > E).
- **Rune search** (`model/runeSearch.ts`), for a fixed build, one worker per primary tree:
  - Runes with no modeled effect give identical numbers, so each row keeps one of them
    (the current pick if it is one). That leaves about 13k keystone × rows × secondary
    pages over all trees.
  - Every such page is evaluated with the current shards, then all 27 shard
    combinations for the 30 best pages; if the shards changed, both steps run again.
  - Locks keep parts of the current page (tree, keystone, a row, a secondary rune, a shard
    row); a locked rune locks its tree.
  - Pages with equal value are shown as one row (a "+2" badge listing the alternatives): they differ only in runes
    that don't matter for the metric.
- **Items + runes** alternates: best builds for the page, best page for the top build,
  best builds for that page… until neither changes (at most 3 item searches).
- **Build order** (`model/buildOrder.ts`): for a build of n items, the metric of all 2^n
  subsets, then a dynamic program over subsets. It picks the order that maximizes the
  metric averaged over gold spent (items owned count until the next purchase), which
  equals the time average at a steady gold income. Exact; 64 evaluations for 6 items.
  With **components** on, each step from one set of finished items to the next also picks
  the best way to buy that item's components (recipe tree from the item data, a dynamic
  program over which parts are bought; parts' stats count while held), with what's held
  capped at 6 inventory slots; the item can always be bought outright for its remaining price,
  as the shop does when parts don't fit. Buying an item uses up the owned parts it's built from.
  The same dynamic program keeps the five best orders: the next four are listed with their loss.
  **By level**: each owned set is valued at the level you'd have halfway to the next purchase
  (gold from minute 1.5 at 450/min, a typical solo-lane level curve reaching 18 at ~31 min),
  with ranks auto-leveled in the max order and the enemy at the same level; still exact, as
  the level depends only on the gold spent.
- **Stat values** (`model/statValue.ts`): the metric gain from 1000 gold of each stat
  added to the build as item stats. Gold per point comes from the basic items (Long
  Sword, Amplifying Tome…); mixed items pay for their other stats first (Serrated Dirk).

### 4.7 Assumptions and simplifications (first-class)

Two kinds of modeling uncertainty:

- **Assumptions** are choices with more than one defensible answer. They are exposed
  as **settings**, each with an id, label, default, and the effects that use it.
  Examples: "Bloodletter's: pre-applied at max stacks vs. simulated" and
  "Regurgitate at 1 s vs. 3 s".
- **Simplifications** are known deviations from the game that aren't worth a setting
  yet. They are static `notes` on the effect and document the code. The UI shows only
  the champion's notes, in a collapsed section in Settings, to keep it uncluttered.

## 5. Content

**Champions:** all 173 have a kit (`src/content/champions/<key>.ts`), written per
`docs/KITS.md` from CommunityDragon game data and the wiki. Every kit passes a shared contract
test (finite numbers, each damaging ability deals damage alone, tooltips render, all metrics
evaluate at levels 1/6/11/18), a cooldown check against Data Dragon, and 2–5 exact-number
tests of its own. Situational mechanics (stacks over a game, hits that land, forms, pet
uptime) are options with the common in-game case as default. Data rules learned on the way:
cooldowns come from Data Dragon (the game data's base cooldown field can be stale), and base
crit damage is 200% (since V26.01).

### Tahm Kench, the first kit (V26.20; values verified against wiki and CDragon)

| Ability | Model |
|---------|-------|
| **Passive** | On-hit and Q: `5×min(L,12) + 4% bonus HP + AP × 1.25% per 100 bonus HP`, bonus magic damage. Applies An Acquired Taste stacks (max 3, 5 s). On Q it is a **separate instance**, so it applies Bloodletter's twice, matching in-game behavior. |
| **Q** | 75–255 (+100% AP) magic. Cooldown 7–5. 0.25 s cast. At 3 stacks: stuns, consumes stacks, and enables R. |
| **W** | 100–240 (+150% AP) magic, AoE. 1.5 s to impact, 2.0 s lockout. Cooldown 21–17, with 40–50% refunded on champion hit (assumption). |
| **E** | No damage. Grey health 15–47% (42–50% enhanced) feeds eHP (assumption). |
| **R** | Needs 3 stacks (or the empowered-Q window). Target is untargetable for 1–3 s (assumption), then Regurgitate deals 100/250/400 + (15% + 7% per 100 AP) of target max HP. |

### Items with modeled passives

Heartsteel, Sunfire Aegis, Hollow Radiance, Unending Despair, Bloodletter's Curse,
Mejai's Soulstealer, Liandry's Torment, Riftmaker, Rabadon's Deathcap, Abyssal Mask,
Titanic Hydra, Nashor's Tooth, Iceborn Gauntlet, Dead Man's Plate, Bloodsong,
Bandlepipes, Warmog's Armor, Kaenic Rookern, Jak'Sho, Force of Nature, Plated Steelcaps,
Celestial Opposition, Protoplasm Harness.

The following are "complete as stats", meaning their passive does not affect any
current metric: Thornmail, Spirit Visage, Randuin's, Frozen Heart, Void Staff,
Cryptbloom, Rylai's, boots.

### Runes with modeled effects

Grasp, Aftershock, Conqueror, Press the Attack, Arcane Comet, Conditioning, Overgrowth,
Legend: Haste/Alacrity, Coup de Grace, Cut Down, Last Stand, Transcendence,
Absolute Focus, Gathering Storm, Scorch, Biscuit Delivery, Jack of All Trades,
Cosmic Insight, and all stat shards.

## 6. UI

A PoB-like layout with a dark theme and game iconography. Principle: show only controls
and results. No explanatory prose, no "not modeled" markers, and no config for metrics
that aren't on screen.

- **Top bar:** the Simulated / Analytical damage-model toggle, the three views, and
  **Share**, which copies a link with the whole setup in the URL hash (`#b=`, deflated
  JSON, `model/share.ts`). Opening it loads that setup, then clears the hash.
- **Layout:** two-column views (a main column for results, and a side column for config
  and stats or the item pool) that collapse to one column below 1300 px. Base font
  14 px. Item grids use fixed-size cells with no captions; the hover tooltip shows
  the item's details.
- **Left sidebar: setup.** My champion (level, ability ranks), enemy (icon picker, level,
  bonus armor/MR/HP, starting HP %), and the rune page.
- **Simulate**: item slots plus the settings of the items in the build. The metric picker
  with the chosen metric's value and the base values (Combo, DPS, eHP, eHP+, HPS); below, the
  config the metric uses (combo sequence / DPS rotation priority / incoming damage split and
  fight length) and its detail (damage, eHP and healing breakdowns). The stat sheet sits alongside, with a Totals / Value
  switch (Value: what 1000 gold of each stat adds to the selected metric). The Items
  card's **Build order** button shows the best purchase order (optionally through
  components) and can reorder the slots.
- **Optimize**: what to choose (Items, Runes for the current build, or Items + runes),
  then mode, metric, total or per gold, item slots. Rune targets add a Runes card to the
  side column: the current page, where clicking a part locks it. There are three item
  modes:
  - *Best overall*: the top builds.
  - *By level*: the best build at each champion level.
  - *By item count*: the best build at each item count. Each count is an independent
    search, so builds need not be nested.

  The view **re-runs automatically** (300 ms debounce) whenever an input changes. A change
  mid-run cancels the run, and results are keyed by the settings they came from, so a
  stale run never overwrites a newer one. Previous results stay visible, dimmed, while
  re-running.
  The side column holds the selected metric's config and the item pool (click cycles
  include → lock → exclude). The selected metric is shared with Simulate. Result tables
  use a fixed column set and widths, so toggles don't reflow them.
- **Settings**: global settings, champion options (modeling notes on hover of an ⓘ), and
  item/rune options as one card each. Only effects that have options appear.

## 7. Extensibility notes

### 7.1 Adding an item
Create `content/items/<name>.ts` exporting an `ItemBehavior` keyed by item id, and
register it in `content/items/index.ts`. Stats and cost come from data.

Per-fight state (cooldowns, stacks, armed flags) uses typed state keys, declared once at
module level with their initial value:

```ts
const procState = simState((sim) => ({ readyAt: sim.opt<boolean>(ID, 'charged') ? 0 : 3 }));
// in a hook:
const st = sim.state(procState); // fresh per simulation, array slot lookup (no strings)
```

Keep per-hit hook code allocation-free where practical. Hooks run for every damage
instance in long DPS simulations.

An effect with hooks or an active also needs `analytic` (its closed form, §4.5): damage, stats
from its buffs as uptimes, shred, amplifiers, restores. Without it, Analytical mode falls back
to the measured model for builds containing it.

### 7.2 Adding a champion kit
See `docs/KITS.md`. A kit is one module in `content/champions/`, registered automatically;
every ability (and the passive, if it has hooks) declares its `analytic` closed form, checked
against the simulation per champion;
`npm run sync-kits` refreshes the reference data it is written from. Any champion (or the
Practice Tool target dummy) can be the **enemy**, since enemies only need base stats.

### 7.3 Enemy kits (future)
Enemy damage profiles for eHP ("survive Zed's combo") will reuse `ChampionKit` with
the roles swapped. The sim already models both sides as stat sheets.

### 7.4 Rune optimization
See §4.6 (Rune search, Items + runes). A newly modeled rune joins the search
automatically: the search treats any rune with modifiers, hooks or a defense
contribution as distinct.

## 8. Ambiguities register

Decisions taken in Stage 1 that we may want to revisit. **Bold** items are exposed
as settings.

1. **Bloodletter's Curse**: pre-applied at 4 stacks (default) or simulated from 0.
2. **Heartsteel**: charged at fight start (default) or needs 3 s. Accumulated bonus HP
   is a number setting. Does Warmog's "bonus health from items" include Heartsteel
   stacks? Assumed **yes** (fixed).
3. **Regurgitate timing**: earliest at 1 s (default) or the full 3 s.
4. **Abyssal Dive refund**: assume it hits a champion (default on).
5. **Grasp** charged at fight start (default on).
6. **DoT tail in combo**: count the remainder of burns after the last action (default on).
7. **DPS is the long-run average**: start-of-fight effects (pre-charged Heartsteel or Grasp, Dead Man's Plate momentum, Conqueror starting stacks) only affect combo damage (fixed).
8. **Thick Skin in eHP**: off / one grey-health→shield conversion (default) /
   continuous. Plus the 2+ nearby champions toggle.
9. **Plated Steelcaps** in eHP: share of physical damage that comes from basic attacks (default 50%).
10. **Celestial Opposition** Blessed active in eHP (default on).
11. **Jak'Sho** max stacks, **Force of Nature** max stacks, **Kaenic Rookern** shield up, **Protoplasm Harness** Lifeline, **Aftershock** resists. Each is an eHP toggle.
12. **Arcane Comet** distance bonus (0–100%, default 0%).
13. **Target health.**
    - **Combos:** the target starts at a configurable HP % (default 100%) and health is
      not clamped at 0, so overkill counts and builds stay comparable.
    - **Long-run DPS:** a setting chooses between *respawn* (default) and *frozen*.
      Respawn resets health to full whenever it reaches 0. Frozen keeps health at the
      starting HP % for the whole run.
    - On respawn only health resets, not stacks or debuffs. Resetting those on every
      kill made the long-run rate never converge, and health is the only thing that
      matters for health-dependent effects (Coup de Grace, Cut Down, Kraken, BotRK,
      Shadowflame…).
14. **Immolate/aura range**: the target is always in range (fixed). Ticks pause while the target is untargetable (Devour).
15. **Q vs. passive stack order**: Q checks for 3 stacks *before* applying its own stack (fixed).
16. **Unending Despair**: first drain at 4 s into combat; this only matters for combos (fixed).
17. **Titanic Hydra active**: used on cooldown on the next auto (fixed).
18. **Level sweep**: item count stays fixed across levels rather than following an expected gold curve (fixed for now; a candidate for gold-budget mode).
19. Mana is not a constraint on combos and the DPS rotation; only the out-of-mana metrics spend it (fixed).
20. Auto-attack resets and animation cancelling are perfect: abilities can be cast during the attack timer after windup (fixed).
21. **Item actives** (Gunblade, Rocketbelt, Hydra actives, Stridebreaker…). In combos they are
    explicit actions the user adds, like AA/Q/W/R. In the DPS rotation, a global setting
    decides between used automatically on cooldown and ignored.
22. **Energized** (Statikk Shiv, Rapid Firecannon, Voltaic Cyclosword) is charged at fight
    start. A global setting, *standing still* (default) or *moving*, decides whether movement
    also builds charge or only attacks do.
23. **Low-health shields** (Immortal Shieldbow, Sterak's Gage, Maw of Malmortius,
    Bloodthirster's overheal) count toward eHP, each with an on/off setting. **Guardian
    Angel's revive does not** count: it's a second life, not extra health in one fight.
24. Effects that need kills, takedowns or structures (Axiom Arc refunds, Collector's
    execute gold, Hullbreaker's and Bastionbreaker's structure damage) are ignored in a
    single-target fight (fixed). Their champion-damaging parts (Hullbreaker's Skipper,
    Bastionbreaker's Shaped Charge) are modeled.
25. Ranged-only items (Runaan's Hurricane) are hidden for melee champions (fixed).
26. **Ally-dependent effects** (Ardent Censer's Sanctify, Solstice Sleigh's Going Sledding)
    are options that default to *off*, since the fight has no allies.
27. **Zeke's Convergence** storm: the target is assumed inside the radius after you cast R.
    Ticks are skipped while the target is untargetable, and the storm counts as one slow
    application (fixed).
28. **Redemption** (active): the target is assumed to stay in the beam, which lands 2.5 s
    after use (fixed).
29. **Locket of the Iron Solari's** Devotion is an active used on cooldown in the rotation (self and
    ally shield); it isn't counted in eHP.
30. **Black Cleaver** Carve stacks are pre-applied (5 stacks) by default, matching
    Bloodletter's Curse; "simulated from 0" is an option.
31. **Death's Dance** in eHP: damage is assumed to arrive evenly over a configurable time
    to die (default 3 s). The share of damage still pending as a bleed when you die is
    avoided: 20% at 3 s for melee, 30% for pure burst.
32. **Eclipse** shield counts once in eHP (toggle, default on), although it is a combat
    shield rather than a low-health one.
33. **"Cast instance"** (Black Cleaver, Eclipse stacking) is approximated as all damage
    landing at the same simulation time.
34. **Sundered Sky's** guaranteed crit never lowers damage relative to the expected-crit
    auto (fixed).
35. **Hydra actives'** cast time (the attack windup) is ignored (fixed).
36. Item procs triggered *by* a hit (Eclipse, Voltaic Galvanize) land just after that
    hit, not just before (fixed).
37. **Guinsoo's Phantom Hit** fully re-applies marksman on-hit items (with their stacks).
    Other on-hit damage is repeated as dealt, without side effects such as champion
    passive stacks. One-shot procs (Spellblade, Energized, Grasp) are not repeated.
38. **Kraken Slayer's** missing-health bonus, **Lord Dominik's** Giant Slayer and
    **Hexoptics'** distance bonus are continuous, not stepped (fixed).
39. **Hexoptics C44** distance is an option, default 500 units (full bonus); melee
    champions are capped at 175.
40. **Lord Dominik's Regards** reads the enemy's bonus health from the Enemy panel, so it
    adds nothing unless enemy bonus health is set.
41. **Fiendhunter Bolts**: the wiki's two descriptions disagree on crit damage. Non-crits
    deal 80% of the crit bonus; natural crits deal normal crit damage plus 15% true damage.
42. **Yun Tal Wildarrows**: crit already gained is an option (default 25%, maxed).
    Flurry's cooldown cut uses expected crits.
43. **The Collector's** execute is treated as a kill effect and ignored.
44. **Terminus** Juxtaposition starts with Light. Light stacks count in eHP (toggle).
45. **Manaflow items** (Archangel's, Winter's Approach, Whispering Circlet): stacked mana
    is an option, default fully stacked (transformed). The transformed form's bonuses
    (Seraph's, Fimbulwinter, Diadem) are modeled on the base item. The Lifeline and
    Everlasting shields count in eHP (toggles).
46. **Horizon Focus**: whether abilities land from 600+ units is a setting:
    *always for ranged champions* (default), *always*, or *never*.
47. **Malignance** Hatefog: the target stays in the zone. **Luden's**: every stack hits the
    one target, and it starts charged.
48. **Imperial Mandate**: re-immobilizing refreshes Vulnerable to 4 s (the wiki's
    "extend" is ambiguous).
49. **Analytical mode** is closed-form expected values (§4.5): buff uptimes, proc rates and
    stacks are averages, and a combo's timeline approximates the simulation's (effects at the
    edge of a window can land on either side).
50. **% penetration from several sources** combines multiplicatively, as in the game:
    1 − (1 − a)(1 − b), e.g. 40% + 40% = 64% (fixed).
51. **Dark Harvest** checks the target's health *after* the triggering hit, using simulated
    health (see #13). Souls are an option (default 10).
52. **Guardian** and **Bone Plating** each count once in eHP (toggles, default on). Bone
    Plating assumes each of its 3 hits deals at least its reduction.
53. **Sudden Impact** is triggered by simulated dashes and blinks by default. Kits report
    them with `sim.dash()`; Tahm Kench's Abyssal Dive is a blink. Alternatives for dashes
    outside the rotation: once at the opener, on cooldown, or never. **Shield Bash** arms on every shield the
    simulation gives you (kit, items, runes), sized by that shield; an option adds a shield at fight start from another source.
54. **First Strike** applies only from fight start, so it is effectively combo-only;
    Analytical mode starts mid-combat. Its 7% bonus is amplified again by damage amps.
55. **Glacial Augment**: the target stays in the zone. Its slow is visible to Cheap Shot
    and slow-triggered items.
56. **Lethal Tempo**: the attack that reaches 6 stacks fires the bolt. Its attack speed
    drops all at once rather than one stack per 0.3 s.
57. **Electrocute**: DoT ticks and crowd control alone don't add stacks; one cast = one stack.
58. **Revitalize's** low-health bonus uses "My current health" and is added as heal and
    shield power.
59. **Hail of Blades'** attack speed applies from the attack after the trigger: the attack
    timer is fixed when each attack starts (engine limitation).
60. Rune settings default off where they need a situation the fight can't infer:
    Waterwalking (in river), Triple Tonic (Elixir of Force), and Unflinching's resists in eHP.
61. **Recommended pool** = Lolalytics Emerald+ ranked solo build rates, all roles
    (≥2% of games in a role with ≥100 games, or ≥2% across all roles combined).
62. **Default rune page** = Lolalytics' most-played page in the champion's most-played role
    (same snapshot). It applies to new setups and "Reset to defaults"; tests keep a fixed page.
63. **Dark Seal** is the one non-legendary buildable item (a starter kept for its Glory
    stacks). Its stacks are an option, default 10 (max), and it shares the Glory limit with
    Mejai's. Un-upgraded Boots are not buildable at all.

## 9. Known gaps (later stages)

Enemy-side mechanics (enemy items' passives, enemy damage profiles), simulated allies (their
attacks and damage: Knight's Vow's heal, Dream Maker's bubbles), tenacity/CC metrics,
summoner spells (Ignite), elixirs, and Baron/Elder buffs.
