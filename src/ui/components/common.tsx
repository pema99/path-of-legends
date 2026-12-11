import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { OptionDef, OptionValue } from '../../engine/types';

// ------------------------------------------------------------------ tooltips

type ShowTip = (content: ReactNode | null, anchor?: DOMRect) => void;
const TipCtx = createContext<ShowTip>(() => {});

export function TooltipProvider({ children }: { children: ReactNode }) {
  const [tip, setTip] = useState<{ content: ReactNode; anchor: DOMRect } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const show = useCallback<ShowTip>((content, anchor) => setTip(content && anchor ? { content, anchor } : null), []);

  useLayoutEffect(() => {
    if (!tip || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const a = tip.anchor;
    let left = a.right + 10;
    if (left + r.width > window.innerWidth - 8) left = Math.max(8, a.left - r.width - 10);
    let top = a.top;
    if (top + r.height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - r.height - 8);
    setPos({ left, top });
  }, [tip]);

  return (
    <TipCtx.Provider value={show}>
      {children}
      {tip && (
        <div className="tip-layer" ref={ref} style={pos}>
          {tip.content}
        </div>
      )}
    </TipCtx.Provider>
  );
}

/** Wrap children; show `tip` on hover/focus. */
export function Tip({ tip, children, className }: { tip: ReactNode | (() => ReactNode); children: ReactNode; className?: string }) {
  const show = useContext(TipCtx);
  const open = (el: HTMLElement) => show(typeof tip === 'function' ? tip() : tip, el.getBoundingClientRect());
  useEffect(() => () => show(null), [show]);
  return (
    <span
      className={className}
      style={{ display: 'inline-flex' }}
      onMouseEnter={(e) => open(e.currentTarget)}
      onMouseLeave={() => show(null)}
      onFocus={(e) => open(e.currentTarget)}
      onBlur={() => show(null)}
    >
      {children}
    </span>
  );
}

// --------------------------------------------------------------------- icon

export function Icon({
  src,
  size = 32,
  round,
  className = '',
  badge,
  lock,
  onClick,
  alt = '',
}: {
  src: string;
  size?: number;
  round?: boolean;
  className?: string;
  badge?: ReactNode;
  lock?: boolean;
  onClick?: (e: React.MouseEvent) => void;
  alt?: string;
}) {
  return (
    <span
      className={`icon ${round ? 'round' : ''} ${onClick ? 'clickable' : ''} ${className}`}
      style={{ width: size, height: size }}
      onClick={onClick}
    >
      <img src={src} alt={alt} loading="lazy" draggable={false} />
      {badge != null && <span className="badge">{badge}</span>}
      {lock && <span className="lock">🔒</span>}
    </span>
  );
}

// -------------------------------------------------------------------- modal

export function Modal({
  title,
  onClose,
  children,
  extra,
  width,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  extra?: ReactNode;
  /** Max width in px (default: the stylesheet's 1000px). */
  width?: number;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" style={width ? { width: `min(${width}px, 94vw)` } : undefined}>
        <header>
          <h3 style={{ color: 'var(--gold-2)' }}>{title}</h3>
          <div className="grow" />
          {extra}
          <button className="btn ghost" onClick={onClose}>
            ✕
          </button>
        </header>
        <div className="body">{children}</div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ options

export function OptionControl({ def, value, onChange }: { def: OptionDef; value: OptionValue; onChange: (v: OptionValue) => void }) {
  const label = (
    <span title={def.help} style={{ cursor: def.help ? 'help' : undefined }}>
      {def.label}
    </span>
  );
  if (def.type === 'boolean')
    return (
      <label className="field">
        {label}
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} />
      </label>
    );
  if (def.type === 'select')
    return (
      <label className="field">
        {label}
        <select value={String(value)} onChange={(e) => onChange(e.target.value)}>
          {def.choices?.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
    );
  return (
    <label className="field">
      {label}
      <NumberInput value={Number(value)} min={def.min} max={def.max} step={def.step} onChange={onChange} />
    </label>
  );
}

export function NumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  width,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  width?: number;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  // Keep the step's precision: an integer step (stacks, levels) takes whole numbers only.
  const decimals = (String(step).split('.')[1] ?? '').length;
  const round = (v: number) => Number(v.toFixed(decimals));
  const commit = (s: string) => {
    let v = round(Number(s));
    if (!Number.isFinite(v)) return setText(String(value));
    if (min != null) v = Math.max(min, v);
    if (max != null) v = Math.min(max, v);
    if (v !== value) onChange(v);
    setText(String(v));
  };
  return (
    <input
      type="number"
      value={text}
      min={min}
      max={max}
      step={step}
      style={width ? { width } : undefined}
      onChange={(e) => {
        setText(e.target.value);
        if (e.target.value !== '' && Number.isFinite(Number(e.target.value))) {
          const v = Number(e.target.value);
          if (v === round(v) && (min == null || v >= min) && (max == null || v <= max)) onChange(v);
        }
      }}
      onBlur={(e) => commit(e.target.value)}
    />
  );
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void }) {
  return (
    <div className="seg">
      {options.map((o) => (
        <button key={o.value} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export const Gold = ({ amount }: { amount: number }) => (
  <span className="num" style={{ color: 'var(--gold)' }}>
    {Math.round(amount).toLocaleString('en-US')}
    <span style={{ fontSize: '0.85em' }}> g</span>
  </span>
);

/** An element's width, tracked as it resizes: `<div ref={ref}>`, then `width` (Infinity until measured). */
export function useWidth<T extends HTMLElement>(): [(el: T | null) => void, number] {
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState(Infinity);
  useLayoutEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, width];
}
