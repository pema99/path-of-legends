import { kits } from "../../content/champions";
import { icons } from "../../data";
import type { SimResult } from "../../engine/sim";
import { itemEffect } from "../../content/items";
import {
  isItemAction,
  type AbilitySlot,
  type ActionId,
  type ItemActionId,
} from "../../engine/types";
import type { MetricId } from "../../model/metrics";
import { useStore } from "../store";
import { Icon, NumberInput, Tip } from "./common";

/**
 * Actions the champion can use: the basic attack and every ability that can ever be cast.
 * Kits mark abilities that never can (Tahm Kench's passive E, pure shields) with a
 * zero-argument `canCast: () => false`.
 */
const actionsOf = (champion: string): ActionId[] => {
  const kit = kits[champion];
  const never = (s: AbilitySlot) => {
    const c = kit.abilities[s].canCast;
    return !!c && c.length === 0 && (c as () => boolean)() === false;
  };
  return [
    "AA",
    ...(["Q", "W", "E", "R"] as AbilitySlot[]).filter((s) => !never(s)),
  ];
};

export function ActionIcon({
  action,
  size = 24,
}: {
  action: ActionId;
  size?: number;
}) {
  const kit = kits[useStore.getState().input.champion];
  if (action === "AA")
    return (
      <span
        className="icon"
        style={{
          width: size,
          height: size,
          display: "grid",
          placeItems: "center",
          fontSize: size * 0.42,
          color: "var(--phys)",
          fontWeight: 700,
        }}
      >
        AA
      </span>
    );
  if (isItemAction(action))
    return <Icon src={icons.item(itemIdOf(action))} size={size} />;
  return (
    <Icon
      src={icons.kit(kit.abilities[action].icon)}
      size={size}
      badge={action}
    />
  );
}

const itemIdOf = (a: ItemActionId) => Number(a.slice("item:".length));

const actionName = (champion: string, a: ActionId) => {
  if (a === "AA") return "Basic attack";
  if (isItemAction(a)) {
    const e = itemEffect(itemIdOf(a));
    return `${e.name}: ${e.active?.name ?? "active"}`;
  }
  return kits[champion].abilities[a].name;
};

/** Item actives available with the current build, as combo actions. */
const buildActives = (items: number[]): ItemActionId[] =>
  items
    .filter((id) => itemEffect(id).active)
    .map((id) => `item:${id}` as ItemActionId);

/** The scenario settings for one metric. */
export function MetricConfig({
  metric,
  combo,
}: {
  metric: MetricId;
  combo?: SimResult;
}) {
  if (metric === "combo") return <ComboConfig combo={combo} />;
  if (metric === "comboEhp")
    return (
      <>
        <ComboConfig combo={combo} />
        <EhpConfig />
      </>
    );
  if (metric === "dps") return <SustainedConfig />;
  if (metric === "dpsEhp")
    return (
      <>
        <SustainedConfig />
        <EhpConfig />
      </>
    );
  return <EhpConfig />;
}

function ComboConfig({ combo }: { combo?: SimResult }) {
  const { input, setScenario } = useStore();
  const kit = kits[input.champion];
  const seq = input.scenario.combo;
  // Per-step times (null = skipped), so a skipped step doesn't shift the times of later ones.
  const times = combo?.steps ?? [];
  return (
    <section className="card">
      <header>
        Combo
        <span className="spacer" />
        {[...actionsOf(input.champion), ...buildActives(input.items)].map(
          (a) => (
            <Tip key={a} tip={`Add ${actionName(input.champion, a)}`}>
              <button
                className="icon-btn"
                onClick={() => setScenario({ combo: [...seq, a] })}
              >
                <ActionIcon action={a} size={26} />
              </button>
            </Tip>
          ),
        )}
        <span className="header-divider" />
        <button
          className="btn small"
          onClick={() => setScenario({ combo: [...kit.defaultCombo] })}
        >
          Reset
        </button>
        <button
          className="btn small"
          onClick={() => setScenario({ combo: [] })}
        >
          Clear
        </button>
      </header>
      <div className="body">
        {/* Fixed-size steps (icon + time) in a grid, so the sequence always lines up. */}
        <div className="combo-seq">
          {seq.length === 0 && <span className="combo-step empty" />}
          {seq.map((a, i) => (
            <Tip
              key={i}
              tip={`${actionName(input.champion, a)} · click to remove`}
            >
              <button
                className="combo-step"
                onClick={() =>
                  setScenario({ combo: seq.filter((_, j) => j !== i) })
                }
              >
                <ActionIcon action={a} size={36} />
                <span className="t num">
                  {times[i] == null
                    ? combo
                      ? "–"
                      : ""
                    : `${times[i]!.toFixed(1)}s`}
                </span>
              </button>
            </Tip>
          ))}
        </div>
      </div>
    </section>
  );
}

function SustainedConfig() {
  const { input, setScenario } = useStore();
  const prio = input.scenario.priority;
  const rows: ActionId[] = [
    ...prio,
    ...actionsOf(input.champion).filter((a) => !prio.includes(a)),
  ];
  const move = (a: ActionId, dir: -1 | 1) => {
    const i = prio.indexOf(a);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= prio.length) return;
    const next = [...prio];
    [next[i], next[j]] = [next[j], next[i]];
    setScenario({ priority: next });
  };
  return (
    <section className="card">
      <header>DPS rotation</header>
      <div className="body" style={{ gap: 4 }}>
        {rows.map((a) => {
          const on = prio.includes(a);
          const idx = prio.indexOf(a);
          return (
            <div key={a} className="row" style={{ opacity: on ? 1 : 0.4 }}>
              <input
                type="checkbox"
                checked={on}
                onChange={(e) =>
                  setScenario({
                    priority: e.target.checked
                      ? [...prio, a]
                      : prio.filter((x) => x !== a),
                  })
                }
              />
              <ActionIcon action={a} size={28} />
              <span className="grow">{actionName(input.champion, a)}</span>
              <button
                className="btn small ghost"
                disabled={!on || idx === 0}
                onClick={() => move(a, -1)}
              >
                ▲
              </button>
              <button
                className="btn small ghost"
                disabled={!on || idx === prio.length - 1}
                onClick={() => move(a, 1)}
              >
                ▼
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function EhpConfig() {
  const { input, setEhp } = useStore();
  const ehp = input.scenario.ehp;
  return (
    <section className="card">
      <header>Incoming damage</header>
      <div className="body">
        <input
          type="range"
          min={0}
          max={100}
          value={ehp.physicalPct}
          onChange={(e) => {
            const p = Number(e.target.value);
            setEhp({
              physicalPct: p,
              magicPct: Math.max(0, 100 - p - ehp.truePct),
              truePct: Math.min(ehp.truePct, 100 - p),
            });
          }}
        />
        <div className="row small">
          <span className="dmg-physical">Physical {ehp.physicalPct}%</span>
          <span className="dmg-magic">Magic {ehp.magicPct}%</span>
          <span className="row right">
            <span className="dmg-true">True %</span>
            <NumberInput
              value={ehp.truePct}
              min={0}
              max={100}
              width={52}
              onChange={(t) =>
                setEhp({
                  truePct: t,
                  magicPct: Math.max(0, 100 - ehp.physicalPct - t),
                  physicalPct: Math.min(ehp.physicalPct, 100 - t),
                })
              }
            />
          </span>
        </div>
        <div className="grid2" style={{ gap: 6 }}>
          <label className="field small">
            <span>Enemy lethality</span>
            <NumberInput
              value={ehp.enemyLethality}
              min={0}
              max={200}
              width={56}
              onChange={(v) => setEhp({ enemyLethality: v })}
            />
          </label>
          <label className="field small">
            <span>Armor pen %</span>
            <NumberInput
              value={ehp.enemyArmorPenPct}
              min={0}
              max={100}
              width={56}
              onChange={(v) => setEhp({ enemyArmorPenPct: v })}
            />
          </label>
          <label className="field small">
            <span>Enemy magic pen</span>
            <NumberInput
              value={ehp.enemyMagicPenFlat}
              min={0}
              max={200}
              width={56}
              onChange={(v) => setEhp({ enemyMagicPenFlat: v })}
            />
          </label>
          <label className="field small">
            <span>Magic pen %</span>
            <NumberInput
              value={ehp.enemyMagicPenPct}
              min={0}
              max={100}
              width={56}
              onChange={(v) => setEhp({ enemyMagicPenPct: v })}
            />
          </label>
        </div>
      </div>
    </section>
  );
}
