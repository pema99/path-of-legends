import { useRef } from 'react';

export interface SplitPart {
  key: string;
  label: string;
  color: string;
  /** Share in percent; the parts sum to 100. */
  value: number;
}

/**
 * Percent shares as one stacked bar: drag a divider (or focus it and use the arrow keys) to move
 * share between the parts on either side.
 */
export function SplitBar({ parts, onChange, height = 26 }: { parts: SplitPart[]; onChange: (values: number[]) => void; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  // Divider i sits between part i and part i + 1, at the running total.
  const bounds = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).reduce((s, p) => s + p.value, 0));
  // A drag outlives renders: read the latest dividers, not the ones from when it started.
  const latest = useRef(bounds);
  latest.current = bounds;

  const moveTo = (i: number, at: number, snap = false) => {
    const cur = latest.current;
    const lo = i > 0 ? cur[i - 1] : 0;
    const hi = i < cur.length - 1 ? cur[i + 1] : 100;
    let v = Math.round(at);
    // Dragging: within 1.5% of a multiple of 5, take it.
    if (snap && Math.abs(at - Math.round(at / 5) * 5) < 1.5) v = Math.round(at / 5) * 5;
    const b = [...cur];
    b[i] = Math.min(hi, Math.max(lo, v));
    if (b[i] === cur[i]) return;
    latest.current = b;
    onChange(parts.map((_, k) => (k < b.length ? b[k] : 100) - (k > 0 ? b[k - 1] : 0)));
  };
  const pct = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return ((clientX - r.left) / r.width) * 100;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!bounds.length) return;
    const x = pct(e.clientX);
    const d = Math.min(...bounds.map((b) => Math.abs(b - x)));
    // Dividers on top of each other (a part at 0%): the first move picks the one that can go there.
    const near = bounds.map((b, i) => (Math.abs(b - x) - d < 1e-9 ? i : -1)).filter((i) => i >= 0);
    let which = near.length === 1 ? near[0] : -1;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const at = pct(ev.clientX);
      if (which < 0) {
        if (Math.abs(at - x) < 0.5) return;
        which = at < x ? near[0] : near[near.length - 1];
      }
      moveTo(which, at, true);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    // A touch the browser takes over (scrolling) ends with pointercancel, not pointerup.
    el.addEventListener('pointercancel', up);
    if (which >= 0) moveTo(which, x, true);
  };

  return (
    <div ref={ref} className="split-bar" style={{ height }} onPointerDown={onPointerDown}>
      {parts.map((p) => (
        <div key={p.key} className="split-part" style={{ width: `${p.value}%`, background: p.color }} title={`${p.label} ${p.value}%`}>
          {p.value >= 22 ? `${p.label} ${p.value}%` : p.value >= 9 ? `${p.value}%` : ''}
        </div>
      ))}
      {bounds.map((b, i) => (
        <div
          key={i}
          className="split-handle"
          style={{ left: `${b}%` }}
          role="slider"
          tabIndex={0}
          aria-valuenow={b}
          aria-label={`${parts[i].label} / ${parts[i + 1].label}`}
          onKeyDown={(e) => {
            const step = e.shiftKey ? 10 : 1;
            if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') moveTo(i, b - step);
            else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') moveTo(i, b + step);
            else return;
            e.preventDefault();
          }}
        />
      ))}
    </div>
  );
}
