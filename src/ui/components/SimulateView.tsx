import { useState } from 'react';
import { kits } from '../../content/champions';
import { itemEffect, itemInfo } from '../../content/items';
import { icons, runesById } from '../../data';
import { isRestore, isSideRow, nearbyTotal, rowKey, type BreakdownRow, type SimResult } from '../../engine/sim';
import { attacksPerSecond, bonus, type AbilitySlot, type StatKey } from '../../engine/types';
import type { Evaluation } from '../../model/evaluate';
import { BASE_METRICS, metricDef, type MetricId } from '../../model/metrics';
import { MetricPicker } from './MetricPicker';
import { useStore } from '../store';
import { groupLabel } from '../../content/items/groups';
import { groupConflict } from '../../model/optimizer';
import { getItem } from '../../data';
import { Gold, Icon, Seg } from './common';
import { BuildOrder, StatValues } from './Insights';
import { ItemIcon, ItemPicker } from './items';
import { Options } from './SettingsView';
import { MetricConfig } from './MetricConfig';

const fmt = (n: number, d = 0) =>
  Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }) : '∞';

export function SimulateView({ ev }: { ev: Evaluation }) {
  const { input, setItems, optimizer } = useStore();
  const metric = optimizer.metric;
  const def = metricDef(metric);
  const uses = (...v: string[]) => def.vars.some((x) => v.includes(x));
  const value = def.get(ev);
  const conflict = groupConflict(input.items);
  const [showOrder, setShowOrder] = useState(false);

  return (
    <>
      <section className="card">
        <header>
          Items<span className="spacer" />
          <button
            className={`btn small ${showOrder ? 'on' : ''}`}
            onClick={() => setShowOrder(!showOrder)}
          >
            Build order
          </button>
          <span className="meta">
            <Gold amount={ev.cost} />
          </span>
        </header>
        <div className="body">
          {conflict && (
            <div className="warn small">
              ⚠ Only one {groupLabel(conflict)} item can be built: {conflictNames(input.items, conflict)}.
            </div>
          )}
          <div className="build-row">
            <ItemSlots items={input.items} onChange={setItems} />
            <div className="item-options">
              <ItemOptions />
            </div>
          </div>
          {showOrder && <BuildOrder metric={metric} />}
        </div>
      </section>

      <section className="card">
        <div className="body">
          <div className="metric-bar">
            <div className="metric-main">
              <MetricPicker />
              <span className="value num">{fmt(value, def.digits)}</span>
              {ev.cost > 0 && <span className="sub num">{fmt((value / ev.cost) * 1000, 1)} / 1000 g</span>}
            </div>
            <div className="base-values">
              {BASE_METRICS.map((id) => {
                const m = metricDef(id);
                return (
                  <div key={id} className="base-value">
                    <span className="k">{m.short}</span>
                    <span className="v num">{fmt(m.get(ev), m.digits)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      <div className="layout sim">
        <div className="stack">
          <MetricConfig metric={metric} combo={ev.combo} />
          {uses('combo', 'teamCombo') && ev.combo && <Breakdown sim={ev.combo} />}
          {uses('dps', 'teamDps') && ev.dps && <Breakdown sim={ev.dps} perSecond />}
          {uses('oomDamage', 'oomTime') && ev.oom && <Breakdown sim={ev.oom} />}
          {uses('hps', 'selfHps', 'allyHps', 'sehp') && ev.dps && <HealingCard sim={ev.dps} perSecond />}
          {uses('comboHeal') && ev.combo && <HealingCard sim={ev.combo} />}
        </div>
        <div className="stack">
          <StatSheetCard ev={ev} metric={metric} />
          {uses('ehp', 'sehp') && <EhpCard ev={ev} />}
        </div>
      </div>
    </>
  );
}

export function ItemSlots({ items, onChange }: { items: number[]; onChange: (items: number[]) => void }) {
  const [picking, setPicking] = useState<number | null>(null);
  return (
    <div className="slots">
      {Array.from({ length: 6 }, (_, i) => {
        const id = items[i];
        return id ? (
          <div key={i} className="slot filled" onClick={() => setPicking(i)}>
            <ItemIcon id={id} size={60} />
            <span
              className="x"
              onClick={(e) => {
                e.stopPropagation();
                onChange(items.filter((_, j) => j !== i));
              }}
            >
              ✕
            </span>
          </div>
        ) : (
          <div key={i} className="slot" onClick={() => setPicking(items.length)}>
            +
          </div>
        );
      })}
      {picking != null && (
        <ItemPicker
          exclude={items.filter((_, j) => j !== picking)}
          onClose={() => setPicking(null)}
          onPick={(id) => {
            const next = [...items];
            next[picking] = id;
            onChange(next.filter(Boolean));
            setPicking(null);
          }}
        />
      )}
    </div>
  );
}

/** Settings for the items in the current build (only items that have any). */
function ItemOptions() {
  const input = useStore((s) => s.input);
  const effects = input.items.map(itemEffect).filter((e) => e.options?.length);
  if (!effects.length) return null;
  return (
    <div className="effect-grid">
      {effects.map((e) => (
        <Options key={e.id} effect={e} icon={<ItemIcon id={Number(e.id.split(':')[1])} size={32} />} />
      ))}
    </div>
  );
}

/** Names of the build's items in a unique group, e.g. "Dark Seal and Mejai's Soulstealer". */
function conflictNames(items: number[], group: string) {
  const names = items.filter((id) => itemInfo.get(id)?.groups.includes(group)).map((id) => getItem(id)?.name ?? String(id));
  return names.join(' and ');
}

function effectIcon(row: BreakdownRow): string | null {
  const [kind, id] = row.effectId.split(':');
  const kit = kits[id] ?? kits[useStore.getState().input.champion];
  if (kind === 'item') return icons.item(Number(id));
  if (kind === 'rune') return icons.rune(runesById[Number(id)]?.icon ?? '');
  if (kind === 'kit') {
    if (row.slot && row.slot !== 'P') return icons.kit(kit.abilities[row.slot as AbilitySlot].icon);
    return icons.kit(kit.passive.icon);
  }
  return null;
}

function Breakdown({ sim, perSecond }: { sim: SimResult; perSecond?: boolean }) {
  // DPS view: per-source damage per second and hits per second over the measurement window.
  const scale = perSecond ? 1 / sim.duration : 1;
  const rows = sim.breakdown.filter((r) => !isSideRow(r));
  const max = Math.max(1, ...rows.map((r) => r.total));
  const nearby = nearbyTotal(sim.breakdown) * scale;
  return (
    <section className="card">
      <header>
        {perSecond ? 'Damage per second' : 'Damage'}<span className="spacer" />
        <span className="num meta">
          {perSecond ? `${fmt(sim.dps, 1)} DPS` : Number.isFinite(sim.duration) ? `${fmt(sim.total)} in ${fmt(sim.duration, 2)}s` : fmt(sim.total)}
        </span>
        {nearby > 0 && <span className="num meta">+{fmt(nearby, perSecond ? 1 : 0)} nearby</span>}
      </header>
      <div className="body">
        <table className="t fixed">
          <colgroup>
            <col />
            <col style={{ width: 76 }} />
            <col style={{ width: 90 }} />
            <col style={{ width: 60 }} />
            <col style={{ width: 110 }} />
          </colgroup>
          <thead>
            <tr>
              <th>Source</th>
              <th className="r">{perSecond ? 'Hits/s' : 'Hits'}</th>
              <th className="r">{perSecond ? 'DPS' : 'Damage'}</th>
              <th className="r">%</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const src = effectIcon(r);
              return (
                <tr key={r.source}>
                  <td>
                    <span className="row">
                      {src ? (
                        <Icon src={src} size={26} round={r.effectId.startsWith('rune')} />
                      ) : (
                        <span className="icon" style={{ width: 26, height: 26, display: 'grid', placeItems: 'center', fontSize: 11, color: 'var(--phys)' }}>
                          AA
                        </span>
                      )}
                      <span className={`dmg-${r.type}`}>{r.source}</span>
                    </span>
                  </td>
                  <td className="r num dim">{perSecond ? fmt(r.count * scale, 2) : r.count}</td>
                  <td className="r num">{fmt(r.total * scale, perSecond ? 1 : 0)}</td>
                  <td className="r num dim">{fmt((r.total / sim.total) * 100, 1)}</td>
                  <td style={{ width: 90 }}>
                    <div className="share">
                      <div className={r.type} style={{ width: `${(r.total / max) * 100}%` }} />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {sim.notes.map((n) => (
          <div key={n} className="warn small">
            ⚠ {n}
          </div>
        ))}
      </div>
    </section>
  );
}

const SHEET_ROWS: { key: StatKey; label: string; digits?: number }[] = [
  { key: 'health', label: 'Health' },
  { key: 'ap', label: 'Ability Power', digits: 1 },
  { key: 'ad', label: 'Attack Damage', digits: 1 },
  { key: 'armor', label: 'Armor', digits: 1 },
  { key: 'mr', label: 'Magic Resist', digits: 1 },
  { key: 'abilityHaste', label: 'Ability Haste' },
  { key: 'basicAbilityHaste', label: 'Basic Ability Haste' },
  { key: 'ultimateHaste', label: 'Ultimate Haste' },
  { key: 'attackSpeed', label: 'Bonus Attack Speed %', digits: 1 },
  { key: 'magicPenFlat', label: 'Magic Pen' },
  { key: 'magicPenPct', label: 'Magic Pen %' },
  { key: 'lethality', label: 'Lethality' },
  { key: 'tenacity', label: 'Tenacity %' },
  { key: 'moveSpeed', label: 'Move Speed (flat)' },
];

function StatSheetCard({ ev, metric }: { ev: Evaluation; metric: MetricId }) {
  const s = ev.sheet;
  const [view, setView] = useState<'stats' | 'value'>('stats');
  return (
    <section className="card">
      <header>
        Stats<span className="spacer" />
        <Seg
          value={view}
          onChange={setView}
          options={[
            { value: 'stats', label: 'Totals' },
            { value: 'value', label: 'Value' },
          ]}
        />
      </header>
      <div className="body">
        {view === 'value' ? (
          <StatValues metric={metric} />
        ) : (
          <table className="t fixed">
            <colgroup>
              <col />
              <col style={{ width: 84 }} />
              <col style={{ width: 84 }} />
              <col style={{ width: 84 }} />
            </colgroup>
            <thead>
              <tr>
                <th>Stat</th>
                <th className="r">Base</th>
                <th className="r">Bonus</th>
                <th className="r">Total</th>
              </tr>
            </thead>
            <tbody>
              {SHEET_ROWS.filter((r) => s.total[r.key] !== 0 || ['health', 'ap', 'ad', 'armor', 'mr'].includes(r.key)).map((r) => (
                <tr key={r.key}>
                  <td className="muted">{r.label}</td>
                  <td className="r num dim">{fmt(s.base[r.key], r.digits)}</td>
                  <td className="r num" style={{ color: 'var(--teal)' }}>
                    {bonus(s, r.key) ? `+${fmt(bonus(s, r.key), r.digits)}` : ''}
                  </td>
                  <td className="r num">{fmt(s.total[r.key], r.digits)}</td>
                </tr>
              ))}
              <tr>
                <td className="muted">Attacks / second</td>
                <td />
                <td />
                <td className="r num">{fmt(attacksPerSecond(s), 3)}</td>
              </tr>
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

function EhpCard({ ev }: { ev: Evaluation }) {
  const e = ev.ehp;
  if (!e) return null;
  return (
    <section className="card">
      <header>eHP</header>
      <div className="body">
        <table className="t">
          <tbody>
            <tr>
              <td className="muted">Health pool</td>
              <td className="r num">
                {fmt(e.health)}
                {e.poolMultiplier !== 1 && <span className="dim"> × {fmt(e.poolMultiplier, 3)}</span>}
                {e.shield > 0 && <span className="dim"> + {fmt(e.shield)}</span>}
              </td>
            </tr>
            {e.magicShield > 0 && (
              <tr>
                <td className="muted">Magic shield</td>
                <td className="r num">{fmt(e.magicShield)}</td>
              </tr>
            )}
            <tr>
              <td className="muted">Armor</td>
              <td className="r num">
                {fmt(e.armor, 1)} → {fmt(e.effArmor, 1)} <span className="dim">(takes {fmt(e.takenPhysical * 100, 1)}%)</span>
              </td>
            </tr>
            <tr>
              <td className="muted">Magic resist</td>
              <td className="r num">
                {fmt(e.mr, 1)} → {fmt(e.effMr, 1)} <span className="dim">(takes {fmt(e.takenMagic * 100, 1)}%)</span>
              </td>
            </tr>
            <tr>
              <td className="dmg-physical">vs physical</td>
              <td className="r num">{fmt(e.ehpPhysical)}</td>
            </tr>
            <tr>
              <td className="dmg-magic">vs magic</td>
              <td className="r num">{fmt(e.ehpMagic)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Healing and shielding per source, on you and on allies. */
function HealingCard({ sim, perSecond }: { sim: SimResult; perSecond?: boolean }) {
  const scale = perSecond ? 1 / (sim.duration || 1) : 1;
  const rows = sim.breakdown.filter(isRestore);
  const total = rows.reduce((s, r) => s + r.total, 0);
  const max = Math.max(1e-9, ...rows.map((r) => r.total));
  return (
    <section className="card">
      <header>
        {perSecond ? 'Healing & shielding per second' : 'Healing & shielding'}
        <span className="spacer" />
        <span className="num meta">{fmt(total * scale, perSecond ? 1 : 0)}</span>
      </header>
      <div className="body">
        {rows.length === 0 ? (
          <div className="empty" style={{ padding: 16 }}>
            –
          </div>
        ) : (
          <table className="t fixed">
            <colgroup>
              <col />
              <col style={{ width: 64 }} />
              <col style={{ width: 90 }} />
              <col style={{ width: 60 }} />
              <col style={{ width: 110 }} />
            </colgroup>
            <tbody>
              {rows.map((r) => (
                <tr key={rowKey(r)}>
                  <td>
                    <span className="row">
                      <span>{r.source}</span>
                      <span className="dim small">{r.type === 'shield' ? 'shield' : 'heal'}</span>
                    </span>
                  </td>
                  <td className="small dim">{r.ally ? 'Ally' : 'Self'}</td>
                  <td className="r num">{fmt(r.total * scale, perSecond ? 1 : 0)}</td>
                  <td className="r num dim">{fmt((r.total / Math.max(1e-9, total)) * 100, 1)}</td>
                  <td>
                    <div className="share">
                      <div style={{ width: `${(r.total / max) * 100}%`, background: r.type === 'shield' ? 'var(--ink-2)' : 'var(--teal)' }} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
