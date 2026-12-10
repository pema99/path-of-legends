import { useState } from 'react';
import { kits } from '../../content/champions';
import { itemEffect, itemInfo } from '../../content/items';
import { icons, runesById } from '../../data';
import type { BreakdownRow, SimResult } from '../../engine/sim';
import { attacksPerSecond, bonus, type AbilitySlot, type StatKey } from '../../engine/types';
import { optionValue, type Evaluation } from '../../model/evaluate';
import { METRIC_LIST } from '../../model/metrics';
import { useStore } from '../store';
import { Gold, Icon, OptionControl, Seg, Tip } from './common';
import { ItemIcon, ItemPicker } from './items';

const fmt = (n: number, d = 0) => (Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }) : '∞');

export function ItemSlots({ items, onChange }: { items: number[]; onChange: (items: number[]) => void }) {
  const [picking, setPicking] = useState<number | null>(null);
  return (
    <div className="slots">
      {Array.from({ length: 6 }, (_, i) => {
        const id = items[i];
        return id ? (
          <div key={i} className="slot filled" onClick={() => setPicking(i)}>
            <ItemIcon id={id} size={52} />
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

export function BuildTab({ ev }: { ev: Evaluation }) {
  const { input, setItems, optimizer } = useStore();
  const [mode, setMode] = useState<'combo' | 'sustained'>('combo');
  const sim = mode === 'combo' ? ev.combo : ev.sustained;

  return (
    <>
      <section className="card">
        <header>
          Items<span className="spacer" />
          <span style={{ textTransform: 'none', letterSpacing: 0 }}>
            <Gold amount={ev.cost} />
          </span>
        </header>
        <div className="body">
          <ItemSlots items={input.items} onChange={setItems} />
        </div>
      </section>

      <div className="tiles">
        {METRIC_LIST.map((m) => {
          const v = m.get(ev);
          return (
            <div key={m.id} className={`tile ${optimizer.metric === m.id ? 'active' : ''}`}>
              <div className="label">{m.label}</div>
              <div className="value num">{fmt(v, m.digits)}</div>
              <div className="sub num">{ev.cost > 0 ? `${fmt((v / ev.cost) * 1000, 1)} per 1000 gold` : '—'}</div>
            </div>
          );
        })}
      </div>

      <div className="grid2">
        <section className="card">
          <header>
            Damage breakdown<span className="spacer" />
            <Seg
              value={mode}
              onChange={setMode}
              options={[
                { value: 'combo', label: 'Combo' },
                { value: 'sustained', label: `Sustained ${input.scenario.duration}s` },
              ]}
            />
          </header>
          <div className="body">{sim && <Breakdown sim={sim} />}</div>
        </section>
        <div className="col" style={{ gap: 12 }}>
          <StatSheetCard ev={ev} />
          <EhpCard ev={ev} />
        </div>
      </div>

      <BuildOptions />
    </>
  );
}

function effectIcon(row: BreakdownRow): string | null {
  const [kind, id] = row.effectId.split(':');
  const kit = kits.TahmKench;
  if (kind === 'item') return icons.item(Number(id));
  if (kind === 'rune') return icons.rune(runesById[Number(id)]?.icon ?? '');
  if (kind === 'kit') {
    if (row.slot && row.slot !== 'P') return icons.kit(kit.abilities[row.slot as AbilitySlot].icon);
    return icons.kit(kit.passive.icon);
  }
  return null;
}

function Breakdown({ sim }: { sim: SimResult }) {
  const max = Math.max(1, ...sim.breakdown.map((r) => r.total));
  return (
    <>
      <div className="row">
        <span className="muted">Total</span>
        <b className="num" style={{ fontSize: 18 }}>
          {fmt(sim.total)}
        </b>
        <span className="muted right num">
          over {fmt(sim.duration, 2)}s · {fmt(sim.dps, 1)} DPS
        </span>
      </div>
      <table className="t">
        <thead>
          <tr>
            <th>Source</th>
            <th className="r">Hits</th>
            <th className="r">Pre-mit</th>
            <th className="r">Damage</th>
            <th className="r">%</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {sim.breakdown.map((r) => {
            const src = effectIcon(r);
            return (
              <tr key={r.source}>
                <td>
                  <span className="row">
                    {src ? (
                      <Icon src={src} size={20} round={r.effectId.startsWith('rune')} />
                    ) : (
                      <span className="icon" style={{ width: 20, height: 20, display: 'grid', placeItems: 'center', fontSize: 9, color: 'var(--phys)' }}>
                        AA
                      </span>
                    )}
                    <span className={`dmg-${r.type}`}>{r.source}</span>
                  </span>
                </td>
                <td className="r num dim">{r.count}</td>
                <td className="r num dim">{fmt(r.raw)}</td>
                <td className="r num">{fmt(r.total)}</td>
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
      {sim.timeline.length > 0 && (
        <div className="small dim">
          Timeline:{' '}
          {sim.timeline.slice(0, 40).map((x, i) => (
            <span key={i} className="num">
              {x.action}@{x.t.toFixed(1)}
              {i < Math.min(sim.timeline.length, 40) - 1 ? ' · ' : ''}
            </span>
          ))}
          {sim.timeline.length > 40 && ' …'}
        </div>
      )}
      {sim.notes.map((n) => (
        <div key={n} className="warn small">
          ⚠ {n}
        </div>
      ))}
    </>
  );
}

const SHEET_ROWS: { key: StatKey; label: string; digits?: number }[] = [
  { key: 'health', label: 'Health' },
  { key: 'ap', label: 'Ability Power', digits: 1 },
  { key: 'ad', label: 'Attack Damage', digits: 1 },
  { key: 'armor', label: 'Armor', digits: 1 },
  { key: 'mr', label: 'Magic Resist', digits: 1 },
  { key: 'abilityHaste', label: 'Ability Haste' },
  { key: 'attackSpeed', label: 'Bonus Attack Speed %', digits: 1 },
  { key: 'magicPenFlat', label: 'Magic Pen' },
  { key: 'magicPenPct', label: 'Magic Pen %' },
  { key: 'lethality', label: 'Lethality' },
  { key: 'tenacity', label: 'Tenacity %' },
  { key: 'moveSpeed', label: 'Move Speed (flat)' },
];

function StatSheetCard({ ev }: { ev: Evaluation }) {
  const s = ev.sheet;
  return (
    <section className="card">
      <header>Stat sheet · level {s.level}</header>
      <div className="body">
        <table className="t">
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
        {s.total.adaptiveForce > 0 && (
          <div className="small dim">
            Adaptive force {fmt(s.total.adaptiveForce, 1)} → {s.adaptiveAs === 'ap' ? 'Ability Power' : 'Attack Damage'}
          </div>
        )}
      </div>
    </section>
  );
}

function EhpCard({ ev }: { ev: Evaluation }) {
  const split = useStore((s) => s.input.scenario.ehp);
  const e = ev.ehp;
  if (!e) return null;
  return (
    <section className="card">
      <header>
        Effective HP<span className="spacer" />
        <span className="num" style={{ color: 'var(--ink)', fontSize: 13 }}>
          {fmt(e.ehp)}
        </span>
      </header>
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
                <td className="muted">Magic-only shield</td>
                <td className="r num">{fmt(e.magicShield)}</td>
              </tr>
            )}
            <tr>
              <td className="muted">Armor → effective</td>
              <td className="r num">
                {fmt(e.armor, 1)} → {fmt(e.effArmor, 1)} <span className="dim">(takes {fmt(e.takenPhysical * 100, 1)}%)</span>
              </td>
            </tr>
            <tr>
              <td className="muted">MR → effective</td>
              <td className="r num">
                {fmt(e.mr, 1)} → {fmt(e.effMr, 1)} <span className="dim">(takes {fmt(e.takenMagic * 100, 1)}%)</span>
              </td>
            </tr>
            <tr>
              <td className="dmg-physical">vs 100% physical</td>
              <td className="r num">{fmt(e.ehpPhysical)}</td>
            </tr>
            <tr>
              <td className="dmg-magic">vs 100% magic</td>
              <td className="r num">{fmt(e.ehpMagic)}</td>
            </tr>
            <tr>
              <td>
                vs split {split.physicalPct}/{split.magicPct}/{split.truePct}
              </td>
              <td className="r num">
                <b>{fmt(e.ehp)}</b>
              </td>
            </tr>
          </tbody>
        </table>
        {e.lines.map((l) => (
          <div key={l} className="small muted">
            • {l}
          </div>
        ))}
      </div>
    </section>
  );
}

/** Options for the items and champion in the current build. */
function BuildOptions() {
  const { input, setOption } = useStore();
  const kit = kits[input.champion];
  const effects = [kit.effect, ...input.items.map(itemEffect)].filter((e) => e.options?.length || e.notes?.length);
  if (!effects.length) return null;
  return (
    <section className="card">
      <header>Build settings & modeling notes</header>
      <div className="body">
        <div className="grid2">
          {effects.map((e) => {
            const id = Number(e.id.split(':')[1]);
            const info = itemInfo.get(id);
            return (
              <div key={e.id} className="col" style={{ border: '1px solid var(--line)', borderRadius: 6, padding: 8 }}>
                <div className="row">
                  {info ? <ItemIcon id={id} size={24} /> : <Icon src={icons.champion(input.champion)} size={24} />}
                  <b>{e.name}</b>
                </div>
                {e.options?.map((o) => (
                  <OptionControl key={o.id} def={o} value={optionValue(input, e, o.id)} onChange={(v) => setOption(e.id, o.id, v)} />
                ))}
                {e.notes?.map((n) => (
                  <Tip key={n} tip={n}>
                    <div className="small dim" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>
                      ⓘ {n}
                    </div>
                  </Tip>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
