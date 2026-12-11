import { useEffect, useRef, useState } from 'react';
import { productExpression, productOfPowers } from '../../model/metricExpr';
import { METRIC_VAR_IDS, metricDef, PRESETS, STAT_VAR_IDS, type MetricId } from '../../model/metrics';
import { useStore } from '../store';
import { NumberInput, Seg, Tip } from './common';

/** Result values (not stats) usable in a metric. */
const RESULT_VARS = METRIC_VAR_IDS.filter((v) => !STAT_VAR_IDS.includes(v));
const DAMAGE = ['combo', 'dps'] as const;
const TANK = ['ehp', 'sehp'] as const;

/** Damage weight w in pow(damage, w) * pow(tank, 1 − w), if the metric has that shape. */
function balanceOf(metric: MetricId): { damage: string; tank: string; w: number } | null {
  const p = productOfPowers(metric, METRIC_VAR_IDS);
  if (!p) return null;
  const entries = [...p];
  const d = entries.find(([v]) => (DAMAGE as readonly string[]).includes(v));
  const t = entries.find(([v]) => (TANK as readonly string[]).includes(v));
  if (entries.length === 1 && d) return { damage: d[0], tank: 'ehp', w: 1 };
  if (entries.length === 1 && t) return { damage: 'combo', tank: t[0], w: 0 };
  if (entries.length === 2 && d && t && Math.abs(d[1] + t[1] - 1) < 1e-6) return { damage: d[0], tank: t[0], w: d[1] };
  return null;
}

/** The metric being ranked, and an editor for it (presets, balance, product, expression). */
export function MetricPicker() {
  const metric = useStore((s) => s.optimizer.metric);
  const setOptimizer = useStore((s) => s.setOptimizer);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  const def = metricDef(metric);
  return (
    <div className="metric-picker" ref={wrap}>
      <button className={`metric-button ${open ? 'on' : ''}`} onClick={() => setOpen(!open)}>
        <span className="metric-label">{def.label}</span>
        <span className="caret">▾</span>
      </button>
      {open && <MetricPanel metric={metric} onChange={(m) => setOptimizer({ metric: m })} />}
    </div>
  );
}

function MetricPanel({ metric, onChange }: { metric: MetricId; onChange: (m: MetricId) => void }) {
  const def = metricDef(metric);
  const balance = balanceOf(metric);
  const product = productOfPowers(metric, METRIC_VAR_IDS);
  const [text, setText] = useState(metric);
  useEffect(() => setText(metric), [metric]);
  const textDef = metricDef(text);
  const input = useRef<HTMLInputElement>(null);
  // Multiply and the expression stay folded away unless the metric needs them to be shown.
  const simple = PRESETS.some((p) => p.id === def.id);
  const [advanced, setAdvanced] = useState(!simple);

  const setBalance = (damage: string, tank: string, w: number) => {
    const r = Math.round(w * 20) / 20;
    onChange(productExpression([[damage, r], [tank, +(1 - r).toFixed(2)]]) || damage);
  };
  const b = balance ?? { damage: 'combo', tank: 'ehp', w: 0.5 };
  const insert = (name: string) => {
    const el = input.current;
    const at = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? at;
    const next = text.slice(0, at) + name + text.slice(end);
    setText(next);
    if (!metricDef(next).error) onChange(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + name.length, at + name.length);
    });
  };

  return (
    <div className="metric-panel">
      <div className="metric-section">
        <span className="metric-head">Presets</span>
        <div className="chips">
          {PRESETS.map((p) => (
            <button key={p.id} className={`chip ${def.id === p.id ? 'on' : ''}`} onClick={() => onChange(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
      </div>

      <button className={`metric-advanced ${advanced ? 'on' : ''}`} onClick={() => setAdvanced(!advanced)}>
        <span className="caret">{advanced ? '▾' : '▸'}</span> Advanced
      </button>

      {advanced && (
        <>
        <div className="metric-section">
          <span className="metric-head">Balance</span>
          <div className="row wrap" style={{ gap: 10 }}>
            <Seg value={b.damage} onChange={(d) => setBalance(d, b.tank, b.w)} options={DAMAGE.map((v) => ({ value: v, label: metricDef(v).short }))} />
            <input
              type="range"
              className="grow"
              min={0}
              max={1}
              step={0.05}
              value={b.w}
              style={{ minWidth: 140, opacity: balance ? 1 : 0.5 }}
              onChange={(e) => setBalance(b.damage, b.tank, Number(e.target.value))}
            />
            <Seg value={b.tank} onChange={(t) => setBalance(b.damage, t, b.w)} options={TANK.map((v) => ({ value: v, label: metricDef(v).short }))} />
            <span className="num small dim" style={{ width: 58, textAlign: 'right' }}>
              {balance ? `${Math.round(b.w * 100)} / ${Math.round((1 - b.w) * 100)}` : ''}
            </span>
          </div>
          </div>

        <div className="metric-section">
          <span className="metric-head">Multiply</span>
          <div className="product-grid">
            {RESULT_VARS.map((v) => {
              const e = product?.get(v) ?? 0;
              return (
                <label key={v} className={`product-cell ${e ? 'on' : ''}`}>
                  <Tip tip={<div className="tip-title">{metricDef(v).label}</div>}>
                    <span>{metricDef(v).short}</span>
                  </Tip>
                  <span className="dim small">^</span>
                  <NumberInput
                    value={e}
                    min={0}
                    max={10}
                    step={0.5}
                    width={52}
                    onChange={(x) => {
                      const next = new Map(product ?? []);
                      next.set(v, x);
                      const expr = productExpression([...next]);
                      if (expr) onChange(expr);
                    }}
                  />
                </label>
              );
            })}
          </div>
        </div>

        <div className="metric-section">
          <span className="metric-head">Expression</span>
          <input
            type="text"
            ref={input}
            className={`expr-input ${textDef.error ? 'invalid' : ''}`}
            value={text}
            spellCheck={false}
            onChange={(e) => {
              setText(e.target.value);
              if (!metricDef(e.target.value).error) onChange(e.target.value);
            }}
          />
          {(textDef.error || !textDef.monotone) && (
            <div className="small">{textDef.error ? <span className="bad">{textDef.error}</span> : <span className="warn">Slower search</span>}</div>
          )}
          <div className="var-chips">
            {RESULT_VARS.map((v) => (
              <Tip key={v} tip={<div className="tip-title">{metricDef(v).label}</div>}>
                <button className="chip small" onClick={() => insert(v)}>
                  {v}
                </button>
              </Tip>
            ))}
          </div>
          <div className="var-chips">
            {STAT_VAR_IDS.map((v) => (
              <Tip key={v} tip={<div className="tip-title">{metricDef(v).label}</div>}>
                <button className="chip small dim-chip" onClick={() => insert(v)}>
                  {v}
                </button>
              </Tip>
            ))}
          </div>
        </div>
        </>
      )}
    </div>
  );
}
