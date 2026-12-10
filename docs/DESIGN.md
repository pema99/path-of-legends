# Path of Legends: Design Document

A League of Legends build calculator and optimizer, aiming for Path of Building–level
fidelity: every number traceable to a source, every mechanic modeled explicitly, and
every simplification visible to the user.

## 1. Goals

The user specifies:

- **My champion**: level and ability ranks.
- **Enemy champion**: level, plus extra armor/MR/HP standing in for enemy items.
- **Runes**: primary and secondary tree plus stat shards.
- **Scenario**: which abilities are used, as a combo or as sustained fighting.

The app then:

1. Computes a full **stat sheet** and a **damage breakdown** for the current build.
2. **Ranks item builds** by a selected metric:
   - Combo damage (one execution of a sequence such as `AA Q AA W R`)
   - Sustained DPS over a fight window, using a priority list
   - Sustained damage over the window
   - Effective HP with a configurable physical/magic/true split
   - Any of the above per 1000 gold
3. Shows the **best build at each champion level** (1–18) for the selected metric.
4. Supports **locked items** (always included) and a configurable **candidate pool**.

Non-goals for now: laning and gold simulation, ally champions, minion and monster damage,
and mana as a constraint. These are listed in §9.

## 2. Staging

| Stage | Scope |
|------|-------|
| **1 (this version)** | Tahm Kench kit. ~35 items with modeled passives, plus stats-only data for all SR items. ~20 modeled runes plus shards. Combo and sustained sim. eHP. Optimizer with locks, pool and unique groups. Level sweep. Assumptions panel. |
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
what its passive does. Items without a module are **stats-only**. They are flagged
"passive not modeled" in the UI and excluded from the optimizer pool by default.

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
| 3 | Conversions and adaptive force resolution | Riftmaker (AP from bonus HP) |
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
- **Sustained**: over a window of `T` seconds, repeatedly cast the first ready ability
  from the priority list. Auto-attack when nothing is ready, if AA is selected.

Champion kits implement `AbilityDef.cast(sim, rank)`. The ability emits damage,
applies stacks and schedules follow-ups through the sim API. Items react via hooks,
so Liandry's never needs to know about Tahm Kench.

### 4.5 Metrics

A registry of `{ id, label, evaluate(result) → number, format }`. Current metrics are
combo damage, sustained DPS, sustained damage, and eHP. **Per gold** is a toggle that
divides any metric by build cost (× 1000).

**eHP**: with incoming split `p/m/t` and effective resists after enemy penetration,
`raw damage to kill = (HP + shields) / (p·mulA·(1−DRphys) + m·mulM·(1−DRmag) + t·(1−DRtrue))`.
Type-restricted shields (Kaenic Rookern) count only while the incoming damage of that
type would break them. Tahm's Thick Skin grey health is an assumption setting.

### 4.6 Optimizer

Input: base loadout, candidate pool, locked items, slot count, metric.

- Builds are **combinations**; order doesn't affect final stats.
- Constraints: at most one boots, plus unique groups (Immolate, Spellblade, Hydra,
  Support, Lifeline…), which are maintained in `content/items/groups.ts`.
- **Exhaustive search** when the combination count is at most 250k; otherwise a
  **beam search**, adding one item per step and keeping the best partial builds.
- A top-K heap holds the results. Every result carries all metrics, so the table can
  show secondary columns.
- Runs in a **Web Worker** with progress reporting, so the UI never blocks.
- **Level sweep**: rerun for levels 1–18. Ability ranks come from a configurable skill
  order (R at 6/11/16, otherwise max order such as Q > W > E).

### 4.7 Assumptions and simplifications (first-class)

Two kinds of modeling uncertainty, both surfaced in the UI:

- **Assumptions** are choices with more than one defensible answer. They are exposed
  as **settings**, each with an id, label, default, and the effects that use it.
  Examples: "Bloodletter's: pre-applied at max stacks vs. simulated" and
  "Regurgitate at 1 s vs. 3 s".
- **Simplifications** are known deviations from the game that aren't worth a setting
  yet. They are static `notes` on the effect, shown as ⓘ on the item card and
  collected in the Assumptions tab.

## 5. Content in Stage 1

### Tahm Kench (V26.20; values verified against wiki and CDragon)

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

A PoB-like layout with a dark theme and game iconography.

- **Left sidebar: setup.** My champion (level, ability ranks with icons), enemy
  (searchable icon picker, level, bonus resists/HP), rune page editor (tree selector
  with icons; unmodeled runes dimmed), global context (game minute, my HP%).
- **Main tabs:**
  - **Build**: six item slots (click to pick), the stat sheet, and a damage breakdown
    by source and ability for the current scenario.
  - **Optimizer**: metric, per-gold toggle, slot count, item pool with lock and
    include toggles, and results with all metrics. Click a result to load it into Build.
  - **By level**: the best build per level, with a chart of the metric value against level.
  - **Assumptions**: every assumption setting, plus simplification notes from active effects.
- **Scenario panel** (shared by Build and Optimizer): combo sequence editor (click
  ability icons to append) and sustained priority/duration; eHP damage split.

## 7. Extensibility notes

### 7.1 Adding an item
Create `content/items/<name>.ts` exporting an `ItemBehavior` keyed by item id, and
register it in `content/items/index.ts`. Stats and cost come from data.

### 7.2 Adding a champion kit
Create `content/champions/<key>.ts` implementing `ChampionKit`, add the key to
`KIT_CHAMPIONS` in the sync script (for icons), and register it. Any champion can
already be an **enemy**, since enemies only need base stats.

### 7.3 Enemy kits (future)
Enemy damage profiles for eHP ("survive Zed's combo") will reuse `ChampionKit` with
the roles swapped. The sim already models both sides as stat sheets.

### 7.4 Rune optimization (future)
A rune page is a list of `Effect`s, exactly like items. The optimizer's search space
generalizes from "k items from a pool" to a product of independent choice groups
(item slots, keystone, rune rows, shard rows). Rune choices add few combinations
(keystone × rows ≈ low thousands), so a joint search is a nested loop over the same
evaluation function. `Loadout` already holds runes as data, not UI state, to allow this.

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
7. **Sustained window cut-off**: damage scheduled after `T` is dropped (fixed).
8. **Thick Skin in eHP**: off / one grey-health→shield conversion (default) /
   continuous. Plus the 2+ nearby champions toggle.
9. **Plated Steelcaps** in eHP: share of physical damage that comes from basic attacks (default 50%).
10. **Celestial Opposition** Blessed active in eHP (default on).
11. **Jak'Sho** max stacks, **Force of Nature** max stacks, **Kaenic Rookern** shield up, **Protoplasm Harness** Lifeline, **Aftershock** resists. Each is an eHP toggle.
12. **Arcane Comet** distance bonus (0–100%, default 0%).
13. **Target starting HP %** (default 100%). This drives Coup de Grace and Cut Down. Damage is not clamped at 0, so overkill counts and builds stay comparable.
14. **Immolate/aura range**: the target is always in range (fixed). Ticks pause while the target is untargetable (Devour).
15. **Q vs. passive stack order**: Q checks for 3 stacks *before* applying its own stack (fixed).
16. **Unending Despair**: first drain at 4 s (fixed).
17. **Titanic Hydra active**: used on cooldown on the next auto (fixed).
18. **Level sweep**: item count stays fixed across levels rather than following an expected gold curve (fixed for now; a candidate for gold-budget mode).
19. Mana is not a constraint (fixed).
20. Auto-attack resets and animation cancelling are perfect: abilities can be cast during the attack timer after windup (fixed).

## 9. Known gaps (later stages)

Enemy-side mechanics (enemy items' passives, enemy damage profiles), ally interactions
(Tahm R on an ally), healing metrics (Q heal, E heal, Grasp heal), tenacity/CC metrics,
summoner spells (Ignite), elixirs, and Baron/Elder buffs.
