import { kits } from '../../content/champions';
import { icons } from '../../data';
import type { SimResult } from '../../engine/sim';
import { itemEffect } from '../../content/items';
import { isItemAction, type AbilitySlot, type ActionId, type ItemActionId } from '../../engine/types';
import { metricDef, type MetricId } from '../../model/metrics';
import { settingValue } from '../../model/evaluate';
import { useStore } from '../store';
import { Icon, NumberInput, Tip } from './common';
import { SplitBar } from './SplitBar';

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
  return ['AA', ...((['Q', 'W', 'E', 'R'] as AbilitySlot[]).filter((s) => !never(s)))];
};

export function ActionIcon({ action, size = 24 }: { action: ActionId; size?: number }) {
  const kit = kits[useStore.getState().input.champion];
  if (action === 'AA')
    return (
      <span
        className="icon"
        style={{ width: size, height: size, display: 'grid', placeItems: 'center', fontSize: size * 0.42, color: 'var(--phys)', fontWeight: 700 }}
      >
        AA
      </span>
    );
  if (isItemAction(action)) return <Icon src={icons.item(itemIdOf(action))} size={size} />;
  return <Icon src={icons.kit(kit.abilities[action].icon)} size={size} badge={action} />;
}

const itemIdOf = (a: ItemActionId) => Number(a.slice('item:'.length));

const actionName = (champion: string, a: ActionId) => {
  if (a === 'AA') return 'Basic attack';
  if (isItemAction(a)) {
    const e = itemEffect(itemIdOf(a));
    return `${e.name}: ${e.active?.name ?? 'active'}`;
  }
  return kits[champion].abilities[a].name;
};

/** Item actives available with the current build, as combo actions. */
const buildActives = (items: number[]): ItemActionId[] =>
  items.filter((id) => itemEffect(id).active).map((id) => `item:${id}` as ItemActionId);

/** The scenario settings for one metric. */
export function MetricConfig({ metric, combo }: { metric: MetricId; combo?: SimResult }) {
  const vars = metricDef(metric).vars;
  const uses = (...v: string[]) => vars.some((x) => v.includes(x));
  return (
    <>
      {uses('combo', 'comboHeal') && <ComboConfig combo={combo} />}
      {uses('dps', 'hps', 'selfHps', 'allyHps', 'sehp') && <SustainedConfig />}
      {uses('ehp', 'sehp') && <EhpConfig sustain={uses('sehp')} />}
    </>
  );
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
        Combo<span className="spacer" />
        {[...actionsOf(input.champion), ...buildActives(input.items)].map((a) => (
          <Tip key={a} tip={`Add ${actionName(input.champion, a)}`}>
            <button className="icon-btn" onClick={() => setScenario({ combo: [...seq, a] })}>
              <ActionIcon action={a} size={26} />
            </button>
          </Tip>
        ))}
        <span className="header-divider" />
        <button className="btn small" onClick={() => setScenario({ combo: [...kit.defaultCombo] })}>
          Reset
        </button>
        <button className="btn small" onClick={() => setScenario({ combo: [] })}>
          Clear
        </button>
      </header>
      <div className="body">
        {/* Fixed-size steps (icon + time) in a grid, so the sequence always lines up. */}
        <div className="combo-seq">
          {seq.length === 0 && <span className="combo-step empty" />}
          {seq.map((a, i) => (
            <Tip key={i} tip={`${actionName(input.champion, a)} · click to remove`}>
              <button className="combo-step" onClick={() => setScenario({ combo: seq.filter((_, j) => j !== i) })}>
                <ActionIcon action={a} size={36} />
                <span className="t num">{times[i] == null ? (combo ? '–' : '') : `${times[i]!.toFixed(1)}s`}</span>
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
  const rows: ActionId[] = [...prio, ...actionsOf(input.champion).filter((a) => !prio.includes(a))];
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
                onChange={(e) => setScenario({ priority: e.target.checked ? [...prio, a] : prio.filter((x) => x !== a) })}
              />
              <ActionIcon action={a} size={28} />
              <span className="grow">{actionName(input.champion, a)}</span>
              <button className="btn small ghost" disabled={!on || idx === 0} onClick={() => move(a, -1)}>
                ▲
              </button>
              <button className="btn small ghost" disabled={!on || idx === prio.length - 1} onClick={() => move(a, 1)}>
                ▼
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function EhpConfig({ sustain }: { sustain?: boolean }) {
  const { input, setEhp, setSetting } = useStore();
  const ehp = input.scenario.ehp;
  // Physical damage as abilities / attacks / crits (attacks and crits are the basic-attack share).
  const attacks = Math.round(ehp.basicPct * (1 - ehp.critPct / 100));
  const crits = ehp.basicPct - attacks;
  return (
    <section className="card ehp-card">
      <header>Incoming damage</header>
      <div className="body">
        <SplitBar
          parts={[
            { key: 'p', label: 'Physical', color: 'var(--phys-bg)', value: ehp.physicalPct },
            { key: 'm', label: 'Magic', color: 'var(--magic-bg)', value: ehp.magicPct },
            { key: 't', label: 'True', color: 'var(--true-bg)', value: ehp.truePct },
          ]}
          onChange={([p, m, t]) => setEhp({ physicalPct: p, magicPct: m, truePct: t })}
        />
        {ehp.physicalPct > 0 && (
          <SplitBar
            height={20}
            parts={[
              { key: 'a', label: 'Abilities', color: 'var(--phys-bg-2)', value: 100 - ehp.basicPct },
              { key: 'b', label: 'Attacks', color: 'var(--phys-bg-3)', value: attacks },
              { key: 'c', label: 'Crits', color: 'var(--phys-bg-4)', value: crits },
            ]}
            onChange={([, b, c]) => {
              const basic = b + c;
              setEhp({ basicPct: basic, critPct: basic > 0 ? Math.round((c / basic) * 1000) / 10 : ehp.critPct });
            }}
          />
        )}
        <div className="pen-grid small">
          <label className="pen-cell">
            <span className="dmg-physical">Lethality</span>
            <NumberInput value={ehp.enemyLethality} min={0} max={200} width={56} onChange={(v) => setEhp({ enemyLethality: v })} />
          </label>
          <label className="pen-cell">
            <span className="dmg-physical">Armor pen %</span>
            <NumberInput value={ehp.enemyArmorPenPct} min={0} max={100} width={56} onChange={(v) => setEhp({ enemyArmorPenPct: v })} />
          </label>
          <label className="pen-cell">
            <span className="dmg-magic">Magic pen</span>
            <NumberInput value={ehp.enemyMagicPenFlat} min={0} max={200} width={56} onChange={(v) => setEhp({ enemyMagicPenFlat: v })} />
          </label>
          <label className="pen-cell">
            <span className="dmg-magic">Magic pen %</span>
            <NumberInput value={ehp.enemyMagicPenPct} min={0} max={100} width={56} onChange={(v) => setEhp({ enemyMagicPenPct: v })} />
          </label>
          {sustain && (
            <label className="pen-cell">
              <span>Fight length (s)</span>
              <NumberInput value={Number(settingValue(input, 'fightLength'))} min={1} max={60} width={56} onChange={(v) => setSetting('fightLength', v)} />
            </label>
          )}
        </div>
      </div>
    </section>
  );
}
