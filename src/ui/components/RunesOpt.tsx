import { useMemo, useState, type ReactNode } from 'react';
import { SHARDS } from '../../content/runes';
import { icons, runesById, runeTrees } from '../../data';
import { makeEvaluator } from '../../model/evaluate';
import { METRICS, metricValue, type MetricId } from '../../model/metrics';
import { effectiveLocks, noRuneLocks, runeHasEffect, samePage, anyRuneLock, type RuneLocks, type RuneResult } from '../../model/runeSearch';
import type { RunePage } from '../../model/types';
import { useStore } from '../store';
import { Icon, Tip } from './common';
import { ItemIcon } from './items';
import { RuneModal } from './Sidebar';

const fmt = (n: number, d = 0) =>
  Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }) : '∞';

const treeOf = (id: number) => runeTrees.find((t) => t.id === id);

function runeTip(id: number) {
  const r = runesById[id];
  return (
    <div>
      <div className="tip-title">{r?.name}</div>
      <div className="tip-section">{r?.shortDesc}</div>
      {!runeHasEffect(id) && <div className="tip-section dim">Not modeled: doesn't change the numbers, so any rune in its row does the same here.</div>}
    </div>
  );
}

/** A rune page in one line: keystone, primary runes, secondary tree and runes, shards. */
export function RunePageIcons({ page, size = 30 }: { page: RunePage; size?: number }) {
  const small = Math.round(size * 0.7);
  const rune = (id: number, s: number) => (
    <Tip key={id} tip={runeTip(id)}>
      <Icon src={icons.rune(runesById[id]?.icon ?? '')} size={s} round className={runeHasEffect(id) ? '' : 'dimmed'} />
    </Tip>
  );
  const secondary = treeOf(page.secondaryTree);
  return (
    <div className="rune-line">
      {rune(page.keystone, size)}
      {page.primary.map((id) => rune(id, small))}
      <span className="rune-sep" />
      {secondary && (
        <Tip tip={<div className="tip-title">{secondary.name}</div>}>
          <img src={icons.rune(secondary.icon)} width={small - 4} height={small - 4} alt="" />
        </Tip>
      )}
      {page.secondary.map((id) => rune(id, small))}
      <span className="rune-sep" />
      {page.shards.map((s, i) => (
        <Tip key={i} tip={<div className="tip-title">{SHARDS[s]?.name}</div>}>
          <img src={SHARDS[s]?.icon} width={Math.round(small * 0.75)} height={Math.round(small * 0.75)} alt="" />
        </Tip>
      ))}
    </div>
  );
}

/**
 * The current rune page, each part clickable to lock it: locked parts stay, the rune search
 * picks the rest. Locking a rune locks its tree.
 */
export function RuneLocksCard() {
  const { input, optimizer, setOptimizer } = useStore();
  const [editing, setEditing] = useState(false);
  const page = input.runes;
  const locks = optimizer.runeLocks;
  const eff = effectiveLocks(locks);
  const set = (patch: Partial<RuneLocks>) => setOptimizer({ runeLocks: { ...locks, ...patch } });
  const toggleAt = (key: 'primary' | 'secondary' | 'shards', i: number) => {
    const next = [...locks[key]];
    next[i] = !next[i];
    set({ [key]: next });
  };

  const lockable = (on: boolean, implied: boolean, onClick: () => void, child: ReactNode, tip: ReactNode) => (
    <Tip tip={<div>{tip}<div className="tip-section dim">{on ? 'Locked: click to unlock' : implied ? 'Locked by a locked rune' : 'Click to lock'}</div></div>}>
      <button className={`lockable ${on ? 'locked' : implied ? 'implied' : ''}`} onClick={onClick}>
        {child}
        {(on || implied) && <span className="lock">🔒</span>}
      </button>
    </Tip>
  );
  const runeImg = (id: number, size: number) => <img src={icons.rune(runesById[id]?.icon ?? '')} width={size} height={size} alt="" />;
  const tree = (id: number, on: boolean, implied: boolean, onClick: () => void) => {
    const t = treeOf(id);
    return lockable(on, implied && !on, onClick, t && <img src={icons.rune(t.icon)} width={26} height={26} alt="" />, <div className="tip-title">{t?.name}</div>);
  };

  return (
    <section className="card">
      <header>
        Runes<span className="spacer" />
        <button className="btn small" onClick={() => setEditing(true)}>
          Edit page
        </button>
        <button className="btn small" disabled={!anyRuneLock(locks)} onClick={() => set(noRuneLocks())}>
          Unlock all
        </button>
      </header>
      <div className="body">
        <div className="rune-locks">
          <span className="dim small">Primary</span>
          <div className="row" style={{ gap: 6 }}>
            {tree(page.primaryTree, locks.primaryTree, eff.primaryTree, () => set({ primaryTree: !locks.primaryTree }))}
            {lockable(locks.keystone, false, () => set({ keystone: !locks.keystone }), runeImg(page.keystone, 36), runeTip(page.keystone))}
            {page.primary.map((id, i) => (
              <span key={i}>{lockable(locks.primary[i], false, () => toggleAt('primary', i), runeImg(id, 28), runeTip(id))}</span>
            ))}
          </div>
          <span className="dim small">Secondary</span>
          <div className="row" style={{ gap: 6 }}>
            {tree(page.secondaryTree, locks.secondaryTree, eff.secondaryTree, () => set({ secondaryTree: !locks.secondaryTree }))}
            {page.secondary.map((id, i) => (
              <span key={i}>{lockable(locks.secondary[i], false, () => toggleAt('secondary', i), runeImg(id, 28), runeTip(id))}</span>
            ))}
          </div>
          <span className="dim small">Shards</span>
          <div className="row" style={{ gap: 6 }}>
            {page.shards.map((s, i) => (
              <span key={i}>
                {lockable(locks.shards[i], false, () => toggleAt('shards', i), <img src={SHARDS[s]?.icon} width={22} height={22} alt="" />, <div className="tip-title">{SHARDS[s]?.describe(input.level)}</div>)}
              </span>
            ))}
          </div>
        </div>
        <div className="small dim">Click a tree, rune or shard to keep it. The optimizer picks the rest.</div>
      </div>
      {editing && <RuneModal onClose={() => setEditing(false)} />}
    </section>
  );
}

/** Rune names that appear in `alts` but not in `page` (what else would do as well). */
function alternatives(page: RunePage, alts: RunePage[]) {
  const own = new Set<number | string>([page.keystone, ...page.primary, ...page.secondary, ...page.shards]);
  const names = new Set<string>();
  for (const a of alts)
    for (const x of [a.keystone, ...a.primary, ...a.secondary, ...a.shards])
      if (!own.has(x)) names.add(typeof x === 'string' ? (SHARDS[x]?.name ?? x) : (runesById[x]?.name ?? String(x)));
  return [...names];
}

interface RuneGroup extends RuneResult {
  /** Other pages with exactly the same value. */
  alts: RunePage[];
}

/** Pages with the same value differ only in runes that don't matter here: show them as one row. */
function groupTies(results: RuneResult[]): RuneGroup[] {
  const groups: RuneGroup[] = [];
  for (const r of results) {
    const last = groups.at(-1);
    if (last && Math.abs(last.value - r.value) <= 1e-9 * Math.max(1, Math.abs(r.value))) last.alts.push(r.page);
    else groups.push({ ...r, alts: [] });
  }
  return groups;
}

/** Best rune pages for the current build. */
export function RuneResultsTable({ results, metric, perGold, footer, error }: { results: RuneResult[]; metric: MetricId; perGold: boolean; footer?: string; error?: string }) {
  const { input, setRunes, setTab } = useStore();
  const mode = useStore((s) => s.optimizer.mode);
  const groups = useMemo(() => groupTies(results), [results]);
  const best = groups[0]?.value ?? 1;
  const current = input.runes;
  // The current page's value, for reference.
  const mine = useMemo(
    () => metricValue(makeEvaluator(input)(input.items, { ...METRICS[metric].want, mode }), metric, perGold),
    [input, metric, perGold, mode],
  );
  const digits = perGold ? 2 : METRICS[metric].digits;
  return (
    <section className="card">
      <header>
        Best rune pages<span className="spacer" />
        <span className="meta num">{footer}</span>
      </header>
      <div className="body">
        <div className="row wrap small dim" style={{ gap: 6 }}>
          For your current build:
          {input.items.length ? input.items.map((id) => <ItemIcon key={id} id={id} size={22} />) : <span>no items</span>}
          <span className="grow" />
          {groups.length > 0 && (
            <span>
              Your page: <span className="num">{fmt(mine, digits)}</span>
              {best > mine * (1 + 1e-9) ? (
                <>
                  {' '}
                  · best <span style={{ color: 'var(--teal)' }}>+{fmt(((best - mine) / Math.max(1e-9, mine)) * 100, 1)}%</span>
                </>
              ) : (
                ' · already the best'
              )}
            </span>
          )}
        </div>
        {error && <div className="bad">⚠ {error}</div>}
        {results.length > 0 && (
          <table className="t fixed">
            <colgroup>
              <col style={{ width: 36 }} />
              <col />
              <col style={{ width: 190 }} />
              <col style={{ width: 66 }} />
            </colgroup>
            <thead>
              <tr>
                <th>#</th>
                <th>Runes</th>
                <th>{perGold ? `${METRICS[metric].short} / 1000 g` : METRICS[metric].short}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {groups.slice(0, 50).map((r, i) => (
                <tr key={JSON.stringify(r.page)} className={[r.page, ...r.alts].some((p) => samePage(p, current)) ? 'sel' : ''}>
                  <td className="dim num">{i + 1}</td>
                  <td>
                    <div className="row" style={{ gap: 8 }}>
                      <RunePageIcons page={r.page} size={28} />
                      {r.alts.length > 0 && (
                        <Tip
                          tip={
                            <div>
                              <div className="tip-title">{r.alts.length + 1} pages, same value</div>
                              <div className="tip-section">Also as good here: {alternatives(r.page, r.alts).join(', ')}.</div>
                            </div>
                          }
                        >
                          <span className="tie-badge">+{r.alts.length} equal</span>
                        </Tip>
                      )}
                    </div>
                  </td>
                  <td className="valbar">
                    <div className="bar" style={{ width: `${Math.max(0, (r.value / best) * 100)}%` }} />
                    <span className="v num">{fmt(r.value, digits)}</span>
                    {i > 0 && <span className="vs num">{fmt(((r.value - best) / best) * 100, 1)}%</span>}
                  </td>
                  <td>
                    <button
                      className="btn small"
                      onClick={() => {
                        setRunes(r.page);
                        setTab('simulate');
                      }}
                    >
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

/** The rune page an items + runes search settled on, above its build list. */
export function BestPageBanner({ page, rounds }: { page: RunePage; rounds: number }) {
  const { input, setRunes } = useStore();
  const current = samePage(page, input.runes);
  return (
    <section className="card">
      <header>
        Best rune page<span className="spacer" />
        <span className="meta">
          {rounds > 1 ? `${rounds} rounds of items ⇄ runes` : 'found in one round'}
        </span>
      </header>
      <div className="body">
        <div className="row wrap" style={{ gap: 12 }}>
          <RunePageIcons page={page} size={34} />
          <span className="grow" />
          <button className="btn small" disabled={current} onClick={() => setRunes(page)}>
            {current ? 'Your page ✓' : 'Use these runes'}
          </button>
        </div>
        <div className="small dim">Every build below is ranked with this page. Load sets both the items and the runes.</div>
      </div>
    </section>
  );
}

