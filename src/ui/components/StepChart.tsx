import { useEffect, useRef, useState } from 'react';
import { itemInfo } from '../../content/items';
import { icons } from '../../data';

const fmt = (n: number, d = 0) => (Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }) : '∞');
export const sortBootsFirst = (ids: number[]) => [...ids].sort((a, b) => Number(itemInfo.get(b)?.isBoots) - Number(itemInfo.get(a)?.isBoots));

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

export interface ChartPoint {
  x: number;
  value: number;
  items: number[];
}

/** Bar chart of the best build's value per step (champion level, item count…). */
export function StepChart({ points, digits, xLabel }: { points: ChartPoint[]; digits: number; xLabel: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(760);
  useEffect(() => {
    if (!wrap.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(320, Math.floor(e.contentRect.width))));
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);
  const data = points;
  const H = 260;
  const pad = { l: 56, r: 12, t: 12, b: 36 };
  const ticks = niceTicks(Math.max(...data.map((d) => d.value)));
  const yMax = ticks[ticks.length - 1] || 1;
  const bw = (W - pad.l - pad.r) / data.length;
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / yMax);
  const h = hover != null ? data[hover] : null;

  return (
    <div className="chart-wrap" ref={wrap} onMouseLeave={() => setHover(null)}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Best build value by ${xLabel.toLowerCase()}`}>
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
            <text key={d.x} x={pad.l + bw * i + bw / 2} y={H - pad.b + 16} textAnchor="middle">
              {d.x}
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
            <g key={d.x}>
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
          {xLabel}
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
          <div className="tip-sub">
            {xLabel} {h.x}
          </div>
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

