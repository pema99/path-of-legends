import { isMeleeAt } from '../../content/champions';
import { useEffect, useMemo, useRef, useState } from 'react';
import { buildableItems, buyableBy, canBuyBoots, defaultPool, matchesItemQuery, PSEUDO_ITEMS, recommendedPool } from '../../content/items';
import { icons } from '../../data';
import { groupLabel } from '../../content/items/groups';
import { metricDef, RESULT_VAR_IDS, type MetricId } from '../../model/metrics';
import { MetricPicker } from './MetricPicker';
import { countSearchSpace, EXHAUSTIVE_LIMIT, groupConflict, type BuildResult } from '../../model/optimizer';
import { itemCountSweep, levelSweep, optimizeItemsAndRunes, optimizeParallel, pool, runeSearchParallel } from '../../model/workerPool';
import { useStore } from '../store';
import { Gold, Icon, NumberInput, Seg, Tip, useWidth } from './common';
import { ItemIcon } from './items';
import { sortBootsFirst, StepChart } from './StepChart';
import { MetricConfig } from './MetricConfig';
import { BestPageBanner, RuneLocksCard, RuneResultsTable } from './RunesOpt';

const fmt = (n: number, d = 0) =>
  Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }) : '∞';

/**
 * Run generation, shared by every mount: a run left over from an earlier mount (switching tabs
 * mid-run) goes stale when a new one starts, so its "Cancelled" result is never shown.
 */
let generation = 0;

export function OptimizeView() {
  const s = useStore();
  const { input, optimizer, setOptimizer, optimizeMode, setOptimizeMode, sweep, setSweep, running, set, maxOrder } = s;
  const target = optimizer.target;
  // Runes (alone or with items) are searched for the best overall result only.
  const view = target === 'items' ? optimizeMode : target;
  const space = useMemo(() => countSearchSpace({ input, ...optimizer }), [input, optimizer]);
  // Approximate when the pool is screened to the top items or the search falls back to beam search.
  const exhaustive = space.total <= EXHAUSTIVE_LIMIT && space.screened === 0;

  // Re-run automatically whenever anything the results depend on changes. A change
  // during a run cancels it; results carry the key of the settings they came from.
  // The Simulate build (input.items) isn't an optimizer input: loading a result must not restart the search.
  const key = useMemo(() => {
    // Rune search keeps the Simulate build; everything else ignores it.
    const { items: _items, ...rest } = input;
    // The level sweep sets level and ranks per row (and the enemy level if it follows ours).
    const { level: _level, ranks: _ranks, ...swept } = rest;
    const sweptInput = sweep.enemyFollows ? { ...swept, enemy: { ...swept.enemy, level: 0 } } : swept;
    return JSON.stringify(
      view === 'levels'
        ? { view, input: sweptInput, optimizer, sweep, maxOrder }
        : view === 'runes'
          ? { view, input, optimizer: { ...optimizer, pool: [], locked: [], slots: 0 } }
          : { view, input: rest, optimizer },
    );
  }, [view, input, optimizer, sweep, maxOrder]);
  useEffect(() => {
    const st = useStore.getState();
    // Any change invalidates the run in flight first, even when the results on screen already match
    // (switching A → B → A while B runs must not let B finish and overwrite A).
    const gen = ++generation;
    if (st.running) {
      pool.cancel();
      set({ running: null });
    }
    const current = { builds: st.optResult, levels: st.sweepResult, order: st.orderResult, runes: st.runeResult, both: st.bothResult }[view]?.key;
    if (current === key) return;
    const stale = () => gen !== generation;
    const timer = setTimeout(async () => {
      if (stale()) return;
      const kind = ({ builds: 'optimize', levels: 'sweep', order: 'order', runes: 'runes', both: 'both' } as const)[view];
      let shown = 0;
      const progress = (p: number) => {
        if (stale() || (p < shown && p > 0)) return;
        shown = p;
        set({ running: { kind, progress: p } });
      };
      progress(0);
      const started = performance.now();
      if (view === 'runes') {
        const res = await runeSearchParallel(
          { input, items: input.items, metric: optimizer.metric, perGold: optimizer.perGold, mode: optimizer.mode, locks: optimizer.runeLocks, topK: 300 },
          progress,
        );
        if (!stale()) set({ running: null, runeResult: { ...res, metric: optimizer.metric, perGold: optimizer.perGold, ms: performance.now() - started, key } });
      } else if (view === 'both') {
        const config = { ...optimizer };
        const res = await optimizeItemsAndRunes({ input, ...config }, optimizer.runeLocks, progress);
        if (!stale()) set({ running: null, bothResult: { ...res, config, ms: performance.now() - started, key } });
      } else if (view === 'builds') {
        const config = { ...optimizer };
        const res = await optimizeParallel({ input, ...config }, progress);
        if (!stale()) set({ running: null, optResult: { ...res, config, ms: performance.now() - started, key } });
      } else if (view === 'order') {
        const counts = await itemCountSweep({ input, ...optimizer, topK: 3 }, progress);
        if (!stale()) set({ running: null, orderResult: { counts, metric: optimizer.metric, perGold: optimizer.perGold, key } });
      } else {
        const levels = Array.from({ length: sweep.to - sweep.from + 1 }, (_, i) => sweep.from + i);
        const res = await levelSweep({ input, ...optimizer, topK: 3 }, levels, { maxOrder, enemyFollows: sweep.enemyFollows }, progress);
        if (!stale()) set({ running: null, sweepResult: { levels: res, metric: optimizer.metric, perGold: optimizer.perGold, key } });
      }
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return (
    <>
      <section className="card">
        <div className="body">
          <div className="controls">
            <Seg
              value={target}
              onChange={(t) => setOptimizer({ target: t })}
              options={[
                { value: 'items', label: 'Items' },
                { value: 'runes', label: 'Runes' },
                { value: 'both', label: 'Items + runes' },
              ]}
            />
            {target === 'items' && (
              <Seg
                value={optimizeMode}
                onChange={setOptimizeMode}
                options={[
                  { value: 'builds', label: 'Best overall' },
                  { value: 'levels', label: 'By level' },
                  { value: 'order', label: 'By item count' },
                ]}
              />
            )}
            <MetricPicker />
              <Seg
                value={optimizer.perGold ? 'gold' : 'raw'}
                onChange={(v) => setOptimizer({ perGold: v === 'gold' })}
                options={[
                  { value: 'raw', label: 'Total' },
                  { value: 'gold', label: 'Per gold' },
                ]}
              />
            {target !== 'runes' && (
              <label className="group">
                <span className="muted">Item slots</span>
                <NumberInput value={optimizer.slots} min={1} max={6} width={60} onChange={(slots) => setOptimizer({ slots })} />
              </label>
            )}
            {view === 'levels' && (
              <>
                <label className="group">
                  <span className="muted">Levels</span>
                  <NumberInput value={sweep.from} min={1} max={sweep.to} width={60} onChange={(from) => setSweep({ from })} />
                  <span className="muted">–</span>
                  <NumberInput value={sweep.to} min={sweep.from} max={18} width={60} onChange={(to) => setSweep({ to })} />
                </label>
                <label className="group">
                  <input type="checkbox" checked={sweep.enemyFollows} onChange={(e) => setSweep({ enemyFollows: e.target.checked })} />
                  <span className="muted">Enemy same level</span>
                </label>
              </>
            )}
            <div className="group grow" style={{ justifyContent: 'flex-end', minWidth: 220 }}>
              {!exhaustive && target !== 'runes' && <span className="warn small">approximate</span>}
              {running && (
                <>
                  <div className="progress grow" style={{ maxWidth: 260 }}>
                    <div style={{ width: `${running.progress * 100}%` }} />
                  </div>
                  <span className="num small" style={{ width: 36, textAlign: 'right' }}>
                    {fmt(running.progress * 100)}%
                  </span>
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      <div className="layout opt">
        <div className="stack" style={{ opacity: running ? 0.55 : 1, transition: 'opacity 0.15s' }}>
          {view === 'builds' ? <BuildResults /> : view === 'levels' ? <LevelResults /> : view === 'order' ? <OrderResults /> : view === 'runes' ? <RuneResults /> : <BothResults />}
        </div>
        <div className="stack">
          <MetricConfig metric={optimizer.metric} />
          {target !== 'items' && <RuneLocksCard />}
          {target !== 'runes' && <PoolEditor />}
        </div>
      </div>
    </>
  );
}

function EmptyResults() {
  return (
    <section className="card">
      <div className="empty">No results yet</div>
    </section>
  );
}

function BuildResults() {
  const { input, optResult, setItems, setTab } = useStore();
  if (!optResult) return <EmptyResults />;
  const { config } = optResult;
  return (
    <ResultsTable
      results={optResult.results}
      metric={config.metric}
      perGold={config.perGold}
      footer={`${fmt(optResult.ms / 1000, 1)}s`}
      error={optResult.error}
      current={input.items}
      onLoad={(items) => {
        setItems(items);
        setTab('simulate');
      }}
    />
  );
}

function RuneResults() {
  const runeResult = useStore((s) => s.runeResult);
  if (!runeResult) return <EmptyResults />;
  return (
    <RuneResultsTable
      results={runeResult.results}
      metric={runeResult.metric}
      perGold={runeResult.perGold}
      error={runeResult.error}
      footer={`${fmt(runeResult.evaluated)} pages · ${fmt(runeResult.ms / 1000, 1)}s`}
    />
  );
}

function BothResults() {
  const { input, bothResult, setItems, setRunes, setTab } = useStore();
  if (!bothResult) return <EmptyResults />;
  const { config } = bothResult;
  return (
    <>
      {!bothResult.error && <BestPageBanner page={bothResult.page} />}
      <ResultsTable
        results={bothResult.results}
        metric={config.metric}
        perGold={config.perGold}
        footer={`${fmt(bothResult.ms / 1000, 1)}s`}
        error={bothResult.error}
        current={input.items}
        onLoad={(items) => {
          setItems(items);
          setRunes(bothResult.page);
          setTab('simulate');
        }}
      />
    </>
  );
}

/** Context columns: the base values the metric is built from, else two others (combo, DPS, eHP). */
function contextFor(metric: MetricId): MetricId[] {
  const used = metricDef(metric).vars.filter((v) => RESULT_VAR_IDS.includes(v));
  if (used.length >= 2) return used.slice(0, 2);
  return ['combo', 'dps', 'ehp'].filter((v) => v !== metricDef(metric).id).slice(0, 2);
}

function ResultsTable({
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
  const same = (a: number[]) => a.length === current.length && a.every((x) => current.includes(x));
  // Narrow card: drop the context metric columns rather than squeezing the builds.
  const [cardRef, cardWidth] = useWidth<HTMLElement>();
  const context = cardWidth < 760 ? [] : contextFor(metric).map((id) => metricDef(id));
  // Infinite scroll: render a page of rows, add another when the sentinel scrolls into view.
  const PAGE = 50;
  const [shown, setShown] = useState(PAGE);
  useEffect(() => setShown(PAGE), [results]);
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setShown((n) => Math.min(results.length, n + PAGE)), {
      rootMargin: '400px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, [results, shown]);
  return (
    <section className="card" ref={cardRef}>
      <header>
        Results<span className="spacer" />
        <span className="meta num">{footer}</span>
      </header>
      <div className="body">
        {error && <div className="bad">⚠ {error}</div>}
        {!error && results.length === 0 && <div className="empty">No valid builds.</div>}
        {results.length > 0 && (
          // Fixed layout and column widths, so switching metric / per gold doesn't reflow the table.
          <div className="table-scroll">
            <table className="t fixed" style={{ minWidth: 544 + context.length * 70 }}>
              <colgroup>
                <col style={{ width: 32 }} />
                <col />
                <col style={{ width: 156 }} />
                <col style={{ width: 78 }} />
                {context.map((m) => (
                  <col key={m.id} style={{ width: 70 }} />
                ))}
                <col style={{ width: 62 }} />
              </colgroup>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Build</th>
                  <th>{perGold ? `${metricDef(metric).short} / 1000 g` : metricDef(metric).short}</th>
                  <th className="r">Cost</th>
                  {context.map((m) => (
                    <th key={m.id} className="r">
                      {m.short}
                    </th>
                  ))}
                  <th />
                </tr>
              </thead>
              <tbody>
                {results.slice(0, shown).map((r, i) => (
                  <tr key={r.items.join(',')} className={same(r.items) ? 'sel' : ''}>
                    <td className="dim num">{i + 1}</td>
                    <td>
                      <div className="result-items">
                        {sortBootsFirst(r.items).map((id) => (
                          <ItemIcon key={id} id={id} size={46} />
                        ))}
                      </div>
                    </td>
                    <td className="valbar">
                      <div className="bar" style={{ width: `${Math.max(0, (r.value / best) * 100)}%` }} />
                      <span className="v num">{fmt(r.value, perGold ? 2 : metricDef(metric).digits)}</span>
                      {i > 0 && <span className="vs num">{fmt(((r.value - best) / best) * 100, 1)}%</span>}
                    </td>
                    <td className="r">
                      <Gold amount={r.cost} />
                    </td>
                    {context.map((m) => (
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
          </div>
        )}
        {shown < results.length && <div ref={sentinel} style={{ height: 1 }} />}
      </div>
    </section>
  );
}

function LevelResults() {
  const { sweepResult, sweep, setItems, setLevel, setInput, setEnemy, setTab } = useStore();
  const [cardRef, cardWidth] = useWidth<HTMLElement>();
  const wide = cardWidth >= 720;
  if (!sweepResult) return <EmptyResults />;
  const digits = sweepResult.perGold ? 2 : metricDef(sweepResult.metric).digits;
  return (
    <section className="card" ref={cardRef}>
      <header>
        {metricDef(sweepResult.metric).label}
        {sweepResult.perGold ? ' / 1000 g' : ''} by level
      </header>
      <div className="body">
        <StepChart
          points={sweepResult.levels.map((l) => ({ x: l.level, value: l.response.results[0]?.value ?? 0, items: l.response.results[0]?.items ?? [] }))}
          digits={digits}
          xLabel="Champion level"
        />
        <div className="table-scroll">
          <table className="t fixed" style={{ minWidth: wide ? 672 : 512 }}>
            <colgroup>
              <col style={{ width: 44 }} />
              <col style={{ width: 56 }} />
              <col />
              <col style={{ width: 90 }} />
              <col style={{ width: 80 }} />
              {wide && <col style={{ width: 160 }} />}
              <col style={{ width: 62 }} />
            </colgroup>
            <thead>
              <tr>
                <th>Lvl</th>
                <th>Q/W/E/R</th>
                <th>Best build</th>
                <th className="r">Value</th>
                <th className="r">Cost</th>
                {wide && <th>Runner-ups</th>}
                <th />
              </tr>
            </thead>
            <tbody>
              {sweepResult.levels.map((l) => {
                const best = l.response.results[0];
                return (
                  <tr key={l.level}>
                    <td className="num">{l.level}</td>
                    <td className="num dim small">
                      {l.ranks.Q}/{l.ranks.W}/{l.ranks.E}/{l.ranks.R}
                    </td>
                    <td>
                      <div className="result-items">
                        {best ? sortBootsFirst(best.items).map((id) => <ItemIcon key={id} id={id} size={28} />) : <span className="bad">{l.response.error}</span>}
                      </div>
                    </td>
                    <td className="r num">{best ? fmt(best.value, digits) : ''}</td>
                    <td className="r">{best && <Gold amount={best.cost} />}</td>
                    {wide && (
                      <td>
                        <div className="col" style={{ gap: 2 }}>
                          {l.response.results.slice(1).map((r) => (
                            <div key={r.items.join()} className="row" style={{ gap: 2 }}>
                              {sortBootsFirst(r.items).map((id) => (
                                <ItemIcon key={id} id={id} size={22} />
                              ))}
                              <span className="dim small num" style={{ marginLeft: 4 }}>
                                {fmt(((r.value - best.value) / best.value) * 100, 1)}%
                              </span>
                            </div>
                          ))}
                        </div>
                      </td>
                    )}
                    <td>
                      {best && (
                        <button
                          className="btn small"
                          onClick={() => {
                            // Reproduce the row exactly: its level, ranks and (if it followed ours) enemy level.
                            setItems(best.items);
                            setLevel(l.level);
                            setInput({ ranks: l.ranks });
                            if (sweep.enemyFollows) setEnemy({ level: l.level });
                            setTab('simulate');
                          }}
                        >
                          Load
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

function PoolEditor() {
  const { optimizer, setOptimizer } = useStore();
  const [q, setQ] = useState('');
  const { pool: inPool, locked } = optimizer;

  const cycle = (id: number) => {
    // excluded → candidate → locked → excluded
    if (locked.includes(id)) setOptimizer({ locked: locked.filter((x) => x !== id), pool: inPool.filter((x) => x !== id) });
    else if (inPool.includes(id)) setOptimizer({ locked: [...locked, id] });
    else setOptimizer({ pool: [...inPool, id] });
  };

  const champion = useStore((s) => s.input.champion);
  const level = useStore((s) => s.input.level);
  const isMelee = isMeleeAt(champion, level);
  const visible = buildableItems.filter(
    (i) => i.behavior && buyableBy(i.id, isMelee, champion) && matchesItemQuery(i, q),
  );
  const conflict = groupConflict(locked);

  return (
    <section className="card pool-card">
      <header>
        Item pool<span className="spacer" />
        <button className="btn small" onClick={() => setOptimizer({ pool: recommendedPool(champion, isMelee) })}>
          Recommended
        </button>
        <button className="btn small" onClick={() => setOptimizer({ pool: [...defaultPool] })}>
          All
        </button>
        <button className="btn small" onClick={() => setOptimizer({ pool: [...locked] })}>
          None
        </button>
      </header>
      <div className="body">
        <input type="search" placeholder="Filter: name, mage, tank, lifeline…" value={q} onChange={(e) => setQ(e.target.value)} />
        {conflict && <div className="bad small">⚠ Two locked items share the “{groupLabel(conflict)}” unique group.</div>}
        <div className="item-grid" title="Click: include → lock → exclude">
          {PSEUDO_ITEMS.filter((p) => p.group !== 'boots' || canBuyBoots(champion)).map((p) => {
            const isLocked = locked.includes(p.id);
            return (
              <Tip key={p.id} tip={p.label}>
                <Icon
                  src={icons.item(p.icon)}
                  size={46}
                  badge="?"
                  className={'pseudo ' + (isLocked ? 'teal' : 'off')}
                  lock={isLocked}
                  onClick={() => setOptimizer({ locked: isLocked ? locked.filter((x) => x !== p.id) : [...locked, p.id] })}
                />
              </Tip>
            );
          })}
          {visible.map((i) => {
            const isLocked = locked.includes(i.id);
            const on = isLocked || inPool.includes(i.id);
            return (
              <ItemIcon
                key={i.id}
                id={i.id}
                size={46}
                className={isLocked ? 'teal' : on ? 'gold' : 'off'}
                lock={isLocked}
                onClick={() => cycle(i.id)}
              />
            );
          })}
        </div>
      </div>
    </section>
  );
}

function OrderResults() {
  const { orderResult, setItems, setTab } = useStore();
  const [cardRef, cardWidth] = useWidth<HTMLElement>();
  const wide = cardWidth >= 720;
  if (!orderResult) return <EmptyResults />;
  const digits = orderResult.perGold ? 2 : metricDef(orderResult.metric).digits;
  return (
    <section className="card" ref={cardRef}>
      <header>
        {metricDef(orderResult.metric).label}
        {orderResult.perGold ? ' / 1000 g' : ''} by item count
      </header>
      <div className="body">
        <StepChart
          points={orderResult.counts.map((c) => ({ x: c.count, value: c.response.results[0]?.value ?? 0, items: c.response.results[0]?.items ?? [] }))}
          digits={digits}
          xLabel="Items"
        />
        <div className="table-scroll">
          <table className="t fixed" style={{ minWidth: wide ? 660 : 500 }}>
            <colgroup>
              <col style={{ width: 52 }} />
              <col />
              <col style={{ width: 90 }} />
              <col style={{ width: 80 }} />
              {wide && <col style={{ width: 160 }} />}
              <col style={{ width: 62 }} />
            </colgroup>
            <thead>
              <tr>
                <th>Items</th>
                <th>Best build</th>
                <th className="r">Value</th>
                <th className="r">Cost</th>
                {wide && <th>Runner-ups</th>}
                <th />
              </tr>
            </thead>
            <tbody>
              {orderResult.counts.map((c, idx) => {
                const best = c.response.results[0];
                const prev = idx > 0 ? (orderResult.counts[idx - 1].response.results[0]?.items ?? []) : [];
                return (
                  <tr key={c.count}>
                    <td className="num">{c.count}</td>
                    <td>
                      <div className="result-items">
                        {best ? (
                          sortBootsFirst(best.items).map((id) => (
                            // Items new at this count are highlighted.
                            <ItemIcon key={id} id={id} size={46} className={prev.includes(id) ? '' : 'gold'} />
                          ))
                        ) : (
                          <span className="bad">{c.response.error}</span>
                        )}
                      </div>
                    </td>
                    <td className="r num">{best ? fmt(best.value, digits) : ''}</td>
                    <td className="r">{best && <Gold amount={best.cost} />}</td>
                    {wide && (
                      <td>
                        <div className="col" style={{ gap: 2 }}>
                          {c.response.results.slice(1).map((r) => (
                            <div key={r.items.join()} className="row" style={{ gap: 2 }}>
                              {sortBootsFirst(r.items).map((id) => (
                                <ItemIcon key={id} id={id} size={22} />
                              ))}
                              <span className="dim small num" style={{ marginLeft: 4 }}>
                                {fmt(((r.value - best.value) / best.value) * 100, 1)}%
                              </span>
                            </div>
                          ))}
                        </div>
                      </td>
                    )}
                    <td>
                      {best && (
                        <button
                          className="btn small"
                          onClick={() => {
                            setItems(best.items);
                            setTab('simulate');
                          }}
                        >
                          Load
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
