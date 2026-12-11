import type { OrderResponse } from '../../model/buildOrder';
import { METRICS, type MetricId } from '../../model/metrics';
import type { StatValueRow } from '../../model/statValue';
import { useQuickJob } from '../useQuickJob';
import { useStore } from '../store';
import { Tip } from './common';
import { ItemIcon } from './items';

const fmt = (n: number, d = 0) =>
  Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }) : '∞';

/**
 * The purchase order that keeps the metric highest while building, as a row of numbered
 * items with the gold and metric at each step; "Use this order" reorders the slots.
 */
export function BuildOrder({ metric }: { metric: MetricId }) {
  const { input, setItems } = useStore();
  const mode = useStore((s) => s.optimizer.mode);
  const m = METRICS[metric];
  const job = input.items.length >= 2 ? ({ kind: 'order', req: { input, items: input.items, metric, mode } } as const) : null;
  const { data, loading } = useQuickJob<OrderResponse>(job);

  if (input.items.length < 2) return <div className="small dim">Add at least two items to see the best order to buy them in.</div>;
  if (!data || data.error) return <div className="small dim">{data?.error ?? 'Working out the order…'}</div>;
  const order = data.steps.map((s) => s.item);
  const inOrder = order.every((id, i) => input.items[i] === id);
  const gain = data.currentAverage > 0 ? (data.average / data.currentAverage - 1) * 100 : 0;
  const final = data.steps.at(-1)?.value || 1;
  return (
    <div className="build-order" style={{ opacity: loading ? 0.6 : 1 }}>
      <div className="order-steps">
        {data.steps.map((s, i) => {
          const before = i === 0 ? data.base : data.steps[i - 1].value;
          return (
            <Tip
              key={s.item}
              tip={
                <div>
                  <div className="tip-title">
                    {i + 1}. +{fmt(s.value - before, m.digits)} {m.short}
                  </div>
                  <div className="tip-sub">
                    {fmt(s.value, m.digits)} {m.short} after {fmt(s.gold)} g ({fmt((s.value / final) * 100)}% of the full build)
                  </div>
                </div>
              }
            >
              <div className="order-step">
                <span className="order-n">{i + 1}</span>
                <ItemIcon id={s.item} size={40} />
                <span className="num small dim">{fmt(s.gold / 1000, 1)}k</span>
              </div>
            </Tip>
          );
        })}
      </div>
      <div className="row wrap small">
        <span className="muted">
          Buys what adds the most {m.short} for its gold first, counting how items combine.
          {!inOrder && gain > 0.05 && (
            <>
              {' '}
              <span style={{ color: 'var(--teal)' }}>+{fmt(gain, 1)}%</span> {m.short} on average while building, vs your slot order.
            </>
          )}
        </span>
        <span className="grow" />
        <button className="btn small" disabled={inOrder} onClick={() => setItems(order)} title="Put the item slots in this order">
          {inOrder ? 'Slots in this order ✓' : 'Use this order'}
        </button>
      </div>
    </div>
  );
}

/** What 1000 gold of each stat would add to the selected metric, for the current build. */
export function StatValues({ metric }: { metric: MetricId }) {
  const input = useStore((s) => s.input);
  const mode = useStore((s) => s.optimizer.mode);
  const m = METRICS[metric];
  const { data, loading } = useQuickJob<{ base: number; gold: number; rows: StatValueRow[] }>({ kind: 'values', req: { input, metric, mode } });
  if (!data || data.error) return <div className="small dim">{data?.error ?? 'Working out stat values…'}</div>;
  const max = Math.max(1e-9, ...data.rows.map((r) => r.gain));
  return (
    <div style={{ opacity: loading ? 0.6 : 1 }}>
      <table className="t fixed">
        <colgroup>
          <col />
          <col style={{ width: 70 }} />
          <col style={{ width: 84 }} />
          <col style={{ width: 90 }} />
        </colgroup>
        <thead>
          <tr>
            <th>1000 g of</th>
            <th className="r">Amount</th>
            <th className="r">Gain</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.stat}>
              <td className="muted">{r.label}</td>
              <td className="r num dim">{fmt(r.amount, r.digits)}</td>
              <td className="r num">
                <Tip
                  tip={
                    <div className="tip-sub">
                      +{fmt(r.gain, m.digits)} {m.short} (now {fmt(data.base, m.digits)})
                    </div>
                  }
                >
                  {r.gain > 0 ? `+${fmt(r.pct * 100, r.pct < 0.1 ? 1 : 0)}%` : '–'}
                </Tip>
              </td>
              <td>
                <div className="share">
                  <div className="physical" style={{ width: `${Math.max(0, (r.gain / max) * 100)}%`, background: 'var(--teal)' }} />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="small dim" style={{ marginTop: 6 }}>
        {m.label} gained from 1000 gold of each stat on top of this build. Gold per point from the basic items (Long Sword, Amplifying Tome,
        Ruby Crystal…).
      </div>
    </div>
  );
}
