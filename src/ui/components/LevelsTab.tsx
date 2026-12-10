import { useEffect, useRef, useState } from 'react';
import { itemInfo } from '../../content/items';
import { icons } from '../../data';
import { METRICS } from '../../model/metrics';
import { countSearchSpace, EXHAUSTIVE_LIMIT } from '../../model/optimizer';
import { levelSweep, pool, type LevelResult } from '../../model/workerPool';
import { useStore } from '../store';
import { Gold, NumberInput } from './common';
import { ItemIcon } from './items';
import { MetricPicker, PoolEditor } from './OptimizerTab';

const fmt = (n: number, d = 0) => (Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }) : '∞');
const sortBootsFirst = (ids: number[]) => [...ids].sort((a, b) => Number(itemInfo.get(b)?.isBoots) - Number(itemInfo.get(a)?.isBoots));

export function LevelsTab() {
  const { input, optimizer, sweep, setSweep, sweepResult, running, set, setItems, setLevel, setTab, maxOrder } = useStore();
  const space = countSearchSpace(optimizer);

  const run = async () => {
    set({ running: { kind: 'sweep', progress: 0 }, sweepResult: null });
    const levels = Array.from({ length: sweep.to - sweep.from + 1 }, (_, i) => sweep.from + i);
    const res = await levelSweep(
      { input, ...optimizer, topK: 3 },
      levels,
      { maxOrder, enemyFollows: sweep.enemyFollows },
      (p) => set({ running: { kind: 'sweep', progress: p } }),
    );
    set({ running: null, sweepResult: { levels: res, metric: optimizer.metric, perGold: optimizer.perGold } });
  };

  return (
    <>
      <section className="card">
        <header>Best build by level</header>
        <div className="body">
          <MetricPicker />
          <div className="row wrap">
            <span className="muted">Levels</span>
            <NumberInput value={sweep.from} min={1} max={sweep.to} width={48} onChange={(from) => setSweep({ from })} />
            <span className="muted">to</span>
            <NumberInput value={sweep.to} min={sweep.from} max={18} width={48} onChange={(to) => setSweep({ to })} />
            <label className="row">
              <input type="checkbox" checked={sweep.enemyFollows} onChange={(e) => setSweep({ enemyFollows: e.target.checked })} />
              Enemy level follows mine
            </label>
          </div>
          <div className="small muted">
            Ability ranks follow the max order ({maxOrder.join(' > ')}, R at 6/11/16). Item count, locks and pool come from the
            optimizer settings below. {space > EXHAUSTIVE_LIMIT && <span className="warn">Large pool: each level uses beam search.</span>}
          </div>
          <div className="row">
            {running?.kind === 'sweep' ? (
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
              <button className="btn primary" disabled={!!running} onClick={run}>
                ▶ Run level sweep
              </button>
            )}
          </div>
        </div>
      </section>

      {sweepResult && (
        <>
          <section className="card">
            <header>
              {METRICS[sweepResult.metric].label}
              {sweepResult.perGold ? ' per 1000 gold' : ''} of the best build, by level
            </header>
            <div className="body">
              <LevelChart levels={sweepResult.levels} digits={sweepResult.perGold ? 2 : METRICS[sweepResult.metric].digits} />
            </div>
          </section>
          <section className="card">
            <header>Per-level results</header>
            <div className="body">
              <table className="t">
                <thead>
                  <tr>
                    <th>Lvl</th>
                    <th>Ranks</th>
                    <th>Best build</th>
                    <th className="r">Value</th>
                    <th className="r">Cost</th>
                    <th>Runner-ups</th>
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
                        <td className="r num">{best ? fmt(best.value, sweepResult.perGold ? 2 : METRICS[sweepResult.metric].digits) : ''}</td>
                        <td className="r">{best && <Gold amount={best.cost} />}</td>
                        <td>
                          <div className="col" style={{ gap: 2 }}>
                            {l.response.results.slice(1).map((r) => (
                              <div key={r.items.join()} className="row" style={{ gap: 2 }}>
                                {sortBootsFirst(r.items).map((id) => (
                                  <ItemIcon key={id} id={id} size={18} />
                                ))}
                                <span className="dim small num" style={{ marginLeft: 4 }}>
                                  {fmt(((r.value - best.value) / best.value) * 100, 1)}%
                                </span>
                              </div>
                            ))}
                          </div>
                        </td>
                        <td>
                          {best && (
                            <button
                              className="btn small"
                              onClick={() => {
                                setItems(best.items);
                                setLevel(l.level);
                                setTab('build');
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
          </section>
        </>
      )}

      <PoolEditor />
    </>
  );
}

function niceTicks(max: number, count = 4) {
  if (max <= 0) return [0];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const ticks = [];
  for (let v = 0; v <= max + step * 0.001; v += step) ticks.push(v);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

function LevelChart({ levels, digits }: { levels: LevelResult[]; digits: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(760);
  useEffect(() => {
    if (!wrap.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(320, Math.floor(e.contentRect.width))));
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);
  const data = levels.map((l) => ({ level: l.level, value: l.response.results[0]?.value ?? 0, items: l.response.results[0]?.items ?? [] }));
  const H = 260;
  const pad = { l: 56, r: 12, t: 12, b: 36 };
  const ticks = niceTicks(Math.max(...data.map((d) => d.value)));
  const yMax = ticks[ticks.length - 1] || 1;
  const bw = (W - pad.l - pad.r) / data.length;
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / yMax);
  const h = hover != null ? data[hover] : null;

  return (
    <div className="chart-wrap" ref={wrap} onMouseLeave={() => setHover(null)}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Best build metric value by champion level">
        <g className="grid">
          {ticks.map((t) => (
            <line key={t} x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} />
          ))}
        </g>
        <g className="axis">
          {ticks.map((t) => (
            <text key={t} x={pad.l - 8} y={y(t) + 3} textAnchor="end">
              {fmt(t, t > 0 && t < 10 ? 1 : 0)}
            </text>
          ))}
          {data.map((d, i) => (
            <text key={d.level} x={pad.l + bw * i + bw / 2} y={H - pad.b + 16} textAnchor="middle">
              {d.level}
            </text>
          ))}
        </g>
        {data.map((d, i) => {
          const x = pad.l + bw * i + 1; // 2px gap between bars
          const top = y(d.value);
          const height = Math.max(0, H - pad.b - top);
          const r = Math.min(4, height / 2, (bw - 2) / 2);
          // Rounded data-end, square at the baseline.
          const path = `M${x},${H - pad.b} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - 2 - r} Q${x + bw - 2},${top} ${x + bw - 2},${top + r} V${H - pad.b} Z`;
          return (
            <g key={d.level}>
              <path d={path} className={`bar ${hover === i ? 'hover' : ''}`} />
              <rect
                x={pad.l + bw * i}
                y={pad.t}
                width={bw}
                height={H - pad.t - pad.b}
                fill="transparent"
                tabIndex={0}
                onMouseEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
              />
            </g>
          );
        })}
        <line className="baseline" x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} />
        <text x={pad.l} y={H - 2} className="axis" style={{ fill: 'var(--ink-3)', fontSize: 10 }}>
          Champion level
        </text>
      </svg>
      {h && hover != null && (
        <div
          className="tip-layer"
          style={{
            position: 'absolute',
            left: Math.min(W - 220, pad.l + bw * hover + bw + 6),
            top: 8,
          }}
        >
          <div className="num" style={{ fontSize: 16, fontWeight: 600 }}>
            {fmt(h.value, digits)}
          </div>
          <div className="tip-sub">Level {h.level}</div>
          <div className="row" style={{ gap: 3, marginTop: 6 }}>
            {sortBootsFirst(h.items).map((id) => (
              <img key={id} src={icons.item(id)} width={24} height={24} style={{ borderRadius: 3 }} alt="" />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

