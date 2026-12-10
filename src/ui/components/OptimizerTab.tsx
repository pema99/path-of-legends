import { useState } from 'react';
import { buildableItems, defaultPool, itemInfo } from '../../content/items';
import { METRIC_LIST, METRICS, type MetricId } from '../../model/metrics';
import { countSearchSpace, EXHAUSTIVE_LIMIT, groupConflict, type BuildResult } from '../../model/optimizer';
import { optimizeParallel, pool } from '../../model/workerPool';
import { useStore } from '../store';
import { Gold, NumberInput, Seg } from './common';
import { ItemIcon } from './items';

const fmt = (n: number, d = 0) => (Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }) : '∞');

export function MetricPicker() {
  const { optimizer, setOptimizer } = useStore();
  return (
    <div className="row wrap">
      <span className="muted">Rank by</span>
      <select value={optimizer.metric} onChange={(e) => setOptimizer({ metric: e.target.value as MetricId })}>
        {METRIC_LIST.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
      <Seg
        value={optimizer.perGold ? 'gold' : 'raw'}
        onChange={(v) => setOptimizer({ perGold: v === 'gold' })}
        options={[
          { value: 'raw', label: 'Total' },
          { value: 'gold', label: 'Per 1000 gold' },
        ]}
      />
      <span className="muted">Items</span>
      <NumberInput value={optimizer.slots} min={1} max={6} width={48} onChange={(slots) => setOptimizer({ slots })} />
    </div>
  );
}

export function PoolEditor() {
  const { optimizer, setOptimizer } = useStore();
  const [q, setQ] = useState('');
  const [showAll, setShowAll] = useState(false);
  const { pool: inPool, locked } = optimizer;

  const cycle = (id: number) => {
    // excluded → in pool → locked → excluded
    if (locked.includes(id)) setOptimizer({ locked: locked.filter((x) => x !== id), pool: inPool.filter((x) => x !== id) });
    else if (inPool.includes(id)) setOptimizer({ locked: [...locked, id] });
    else setOptimizer({ pool: [...inPool, id] });
  };

  const visible = buildableItems.filter(
    (i) => (showAll || i.status !== 'unmodeled' || inPool.includes(i.id)) && i.data.name.toLowerCase().includes(q.toLowerCase()),
  );
  const groups = [
    { title: 'Boots', items: visible.filter((i) => i.isBoots) },
    { title: 'Legendary & support', items: visible.filter((i) => !i.isBoots) },
  ];
  const conflict = groupConflict(locked);

  return (
    <section className="card">
      <header>
        Item pool<span className="spacer" />
        <span className="small" style={{ textTransform: 'none', letterSpacing: 0, color: 'var(--ink-2)' }}>
          {inPool.length} candidates · {locked.length} locked
        </span>
      </header>
      <div className="body">
        <div className="row wrap">
          <input type="search" placeholder="Filter…" value={q} onChange={(e) => setQ(e.target.value)} />
          <label className="row small">
            <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show unmodeled items
          </label>
          <span className="grow" />
          <button className="btn small" onClick={() => setOptimizer({ pool: [...defaultPool] })}>
            Default pool
          </button>
          <button className="btn small" onClick={() => setOptimizer({ pool: [...locked], locked })}>
            Clear
          </button>
        </div>
        <div className="legend-inline">
          <span>Click cycles: excluded → candidate → 🔒 locked (always in build)</span>
          <span>
            <span className="status-dot modeled" /> passive modeled
          </span>
          <span>
            <span className="status-dot stats" /> stats only (complete)
          </span>
          <span>
            <span className="status-dot unmodeled" /> passive not modeled
          </span>
        </div>
        {conflict && <div className="bad small">⚠ Locked items conflict: two items from the “{conflict}” unique group.</div>}
        {groups.map((g) => (
          <div key={g.title} className="col">
            <div className="small muted">{g.title}</div>
            <div className="pool-grid">
              {g.items.map((i) => {
                const isLocked = locked.includes(i.id);
                const on = isLocked || inPool.includes(i.id);
                return (
                  <ItemIcon
                    key={i.id}
                    id={i.id}
                    size={40}
                    className={isLocked ? 'teal' : on ? 'gold' : 'off'}
                    lock={isLocked}
                    badge={<span className={`status-dot ${i.status}`} />}
                    onClick={() => cycle(i.id)}
                  />
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function OptimizerTab() {
  const { input, optimizer, optResult, running, set, setItems, setTab } = useStore();
  const space = countSearchSpace(optimizer);
  const exhaustive = space <= EXHAUSTIVE_LIMIT;

  const run = async () => {
    set({ running: { kind: 'optimize', progress: 0 }, optResult: null });
    const started = performance.now();
    const config = { ...optimizer };
    const res = await optimizeParallel({ input, ...config }, (p) => set({ running: { kind: 'optimize', progress: p } }));
    set({ running: null, optResult: { ...res, config, ms: performance.now() - started } });
  };

  return (
    <>
      <section className="card">
        <header>Optimizer</header>
        <div className="body">
          <MetricPicker />
          <div className="row wrap small muted">
            <span>
              Search space: <b className="num">{fmt(space)}</b> builds →{' '}
              {exhaustive ? (
                <span>exhaustive search across {pool.size} workers</span>
              ) : (
                <span className="warn">beam search (approximate; shrink the pool or lock items for an exhaustive search)</span>
              )}
            </span>
          </div>
          <div className="row">
            {running?.kind === 'optimize' ? (
              <>
                <button className="btn" onClick={() => (pool.cancel(), set({ running: null }))}>
                  Cancel
                </button>
                <div className="progress grow">
                  <div style={{ width: `${running.progress * 100}%` }} />
                </div>
                <span className="num small">{fmt(running.progress * 100)}%</span>
              </>
            ) : (
              <button className="btn primary" disabled={!!running || optimizer.slots < optimizer.locked.length} onClick={run}>
                ▶ Find best builds
              </button>
            )}
          </div>
        </div>
      </section>

      {optResult && (
        <Results
          results={optResult.results}
          metric={optResult.config.metric}
          perGold={optResult.config.perGold}
          footer={`${fmt(optResult.evaluated)} builds evaluated (${optResult.method}) in ${fmt(optResult.ms / 1000, 2)}s`}
          error={optResult.error}
          onLoad={(items) => {
            setItems(items);
            setTab('build');
          }}
          current={input.items}
        />
      )}

      <PoolEditor />
    </>
  );
}

export function Results({
  results,
  metric,
  perGold,
  footer,
  error,
  onLoad,
  current,
}: {
  results: BuildResult[];
  metric: MetricId;
  perGold: boolean;
  footer?: string;
  error?: string;
  onLoad: (items: number[]) => void;
  current: number[];
}) {
  const best = results[0]?.value ?? 1;
  const sameBuild = (a: number[]) => a.length === current.length && a.every((x) => current.includes(x));
  return (
    <section className="card">
      <header>
        Top builds · {METRICS[metric].label}
        {perGold ? ' per 1000 gold' : ''}
        <span className="spacer" />
        <span className="small" style={{ textTransform: 'none', letterSpacing: 0, color: 'var(--ink-3)' }}>
          {footer}
        </span>
      </header>
      <div className="body">
        {error && <div className="bad">⚠ {error}</div>}
        {!error && results.length === 0 && <div className="empty">No valid builds.</div>}
        {results.length > 0 && (
          <table className="t">
            <thead>
              <tr>
                <th>#</th>
                <th>Build</th>
                <th>{perGold ? 'Per 1000 g' : METRICS[metric].short}</th>
                <th className="r">Δ best</th>
                <th className="r">Cost</th>
                {METRIC_LIST.filter((m) => m.id !== metric || perGold).map((m) => (
                  <th key={m.id} className="r">
                    {m.short}
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {results.map((r, i) => (
                <tr key={r.items.join(',')} className={sameBuild(r.items) ? 'sel' : ''}>
                  <td className="dim num">{i + 1}</td>
                  <td>
                    <div className="result-items">
                      {[...r.items]
                        .sort((a, b) => Number(itemInfo.get(b)?.isBoots) - Number(itemInfo.get(a)?.isBoots))
                        .map((id) => (
                          <ItemIcon key={id} id={id} size={30} />
                        ))}
                    </div>
                  </td>
                  <td className="valbar">
                    <div className="bar" style={{ width: `${Math.max(0, (r.value / best) * 100)}%` }} />
                    <span className="v num">{fmt(r.value, perGold ? 2 : METRICS[metric].digits)}</span>
                  </td>
                  <td className="r num dim">{i === 0 ? '—' : `${fmt(((r.value - best) / best) * 100, 1)}%`}</td>
                  <td className="r">
                    <Gold amount={r.cost} />
                  </td>
                  {METRIC_LIST.filter((m) => m.id !== metric || perGold).map((m) => (
                    <td key={m.id} className="r num muted">
                      {fmt(r.metrics[m.id], m.digits)}
                    </td>
                  ))}
                  <td>
                    <button className="btn small" onClick={() => onLoad(r.items)}>
                      Load
                    </button>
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
