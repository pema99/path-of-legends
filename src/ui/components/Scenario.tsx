import { kits } from '../../content/champions';
import { icons } from '../../data';
import type { ActionId } from '../../engine/types';
import type { SimResult } from '../../engine/sim';
import { settingValue } from '../../model/evaluate';
import { useStore } from '../store';
import { Icon, NumberInput, Tip } from './common';

export function ActionIcon({ action, size = 24, badge }: { action: ActionId; size?: number; badge?: React.ReactNode }) {
  const kit = kits[useStore.getState().input.champion];
  if (action === 'AA')
    return (
      <span className="icon" style={{ width: size, height: size, display: 'grid', placeItems: 'center', fontSize: size * 0.42, color: 'var(--phys)', fontWeight: 700 }}>
        AA{badge != null && <span className="badge">{badge}</span>}
      </span>
    );
  return <Icon src={icons.kit(kit.abilities[action].icon)} size={size} badge={badge ?? action} />;
}

const ACTIONS: ActionId[] = ['AA', 'Q', 'W', 'R'];

export function ScenarioPanel({ combo }: { combo?: SimResult }) {
  const { input, setScenario, setEhp, setSetting } = useStore();
  const kit = kits[input.champion];
  const sc = input.scenario;
  const ehp = sc.ehp;
  const label = (a: ActionId) => (a === 'AA' ? 'Basic attack' : `${a} · ${kit.abilities[a as 'Q'].name}`);
  const times = combo?.timeline ?? [];

  return (
    <div className="grid3">
      <section className="card">
        <header>
          Combo<span className="spacer" />
          <button className="btn small ghost" onClick={() => setScenario({ combo: [...kit.defaultCombo] })}>
            Reset
          </button>
          <button className="btn small ghost" onClick={() => setScenario({ combo: [] })}>
            Clear
          </button>
        </header>
        <div className="body">
          <div className="row">
            <span className="muted small">Add:</span>
            {ACTIONS.map((a) => (
              <Tip key={a} tip={label(a)}>
                <button className="btn small" style={{ padding: 2 }} onClick={() => setScenario({ combo: [...sc.combo, a] })}>
                  <ActionIcon action={a} size={22} />
                </button>
              </Tip>
            ))}
          </div>
          <div className="chips">
            {sc.combo.length === 0 && <span className="dim small">Empty combo: add actions above.</span>}
            {sc.combo.map((a, i) => (
              <span key={i} className="row" style={{ gap: 4 }}>
                {i > 0 && <span className="arrow">›</span>}
                <Tip tip={`${label(a)}${times[i] ? ` at ${times[i].t.toFixed(2)}s` : ''}. Click to remove.`}>
                  <span className="chip" onClick={() => setScenario({ combo: sc.combo.filter((_, j) => j !== i) })}>
                    <ActionIcon action={a} size={20} />
                    {times[i] && <span className="t num">{times[i].t.toFixed(1)}s</span>}
                  </span>
                </Tip>
              </span>
            ))}
          </div>
          <label className="row small">
            <input
              type="checkbox"
              checked={!!settingValue(input, 'dotTail')}
              onChange={(e) => setSetting('dotTail', e.target.checked)}
            />
            Count damage-over-time that finishes after the combo
          </label>
        </div>
      </section>

      <section className="card">
        <header>Sustained fight</header>
        <div className="body">
          <label className="field">
            <span>Fight window (seconds)</span>
            <NumberInput value={sc.duration} min={1} max={60} onChange={(duration) => setScenario({ duration })} />
          </label>
          <div className="muted small">Priority: cast the first ready action, top to bottom. Uncheck to exclude.</div>
          <PriorityList />
        </div>
      </section>

      <section className="card">
        <header>Effective HP</header>
        <div className="body">
          <div className="muted small">Incoming damage split (%)</div>
          <input
            type="range"
            min={0}
            max={100}
            value={ehp.physicalPct}
            onChange={(e) => {
              const p = Number(e.target.value);
              setEhp({ physicalPct: p, magicPct: Math.max(0, 100 - p - ehp.truePct), truePct: Math.min(ehp.truePct, 100 - p) });
            }}
          />
          <div className="row small">
            <span className="dmg-physical">Physical {ehp.physicalPct}%</span>
            <span className="dmg-magic">Magic {ehp.magicPct}%</span>
            <span className="row right">
              <span className="dmg-true">True</span>
              <NumberInput
                value={ehp.truePct}
                min={0}
                max={100}
                width={52}
                onChange={(t) => setEhp({ truePct: t, magicPct: Math.max(0, 100 - ehp.physicalPct - t), physicalPct: Math.min(ehp.physicalPct, 100 - t) })}
              />
            </span>
          </div>
          <div className="muted small">Enemy penetration</div>
          <div className="grid2" style={{ gap: 6 }}>
            <label className="field small">
              <span>Lethality</span>
              <NumberInput value={ehp.enemyLethality} min={0} max={200} width={56} onChange={(v) => setEhp({ enemyLethality: v })} />
            </label>
            <label className="field small">
              <span>Armor pen %</span>
              <NumberInput value={ehp.enemyArmorPenPct} min={0} max={100} width={56} onChange={(v) => setEhp({ enemyArmorPenPct: v })} />
            </label>
            <label className="field small">
              <span>Magic pen</span>
              <NumberInput value={ehp.enemyMagicPenFlat} min={0} max={200} width={56} onChange={(v) => setEhp({ enemyMagicPenFlat: v })} />
            </label>
            <label className="field small">
              <span>Magic pen %</span>
              <NumberInput value={ehp.enemyMagicPenPct} min={0} max={100} width={56} onChange={(v) => setEhp({ enemyMagicPenPct: v })} />
            </label>
          </div>
        </div>
      </section>
    </div>
  );
}

function PriorityList() {
  const { input, setScenario } = useStore();
  const kit = kits[input.champion];
  const prio = input.scenario.priority;
  // Show included actions in order, then excluded ones.
  const rows: ActionId[] = [...prio, ...ACTIONS.filter((a) => !prio.includes(a))];
  const move = (a: ActionId, dir: -1 | 1) => {
    const i = prio.indexOf(a);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= prio.length) return;
    const next = [...prio];
    [next[i], next[j]] = [next[j], next[i]];
    setScenario({ priority: next });
  };
  return (
    <div className="col" style={{ gap: 4 }}>
      {rows.map((a) => {
        const on = prio.includes(a);
        return (
          <div key={a} className="row" style={{ opacity: on ? 1 : 0.45 }}>
            <input
              type="checkbox"
              checked={on}
              onChange={(e) => setScenario({ priority: e.target.checked ? [...prio, a] : prio.filter((x) => x !== a) })}
            />
            <span className="num dim" style={{ width: 14 }}>
              {on ? prio.indexOf(a) + 1 : ''}
            </span>
            <ActionIcon action={a} size={22} />
            <span className="grow">{a === 'AA' ? 'Basic attack' : kit.abilities[a as 'Q'].name}</span>
            <button className="btn small ghost" disabled={!on || prio.indexOf(a) === 0} onClick={() => move(a, -1)}>
              ▲
            </button>
            <button className="btn small ghost" disabled={!on || prio.indexOf(a) === prio.length - 1} onClick={() => move(a, 1)}>
              ▼
            </button>
          </div>
        );
      })}
    </div>
  );
}
