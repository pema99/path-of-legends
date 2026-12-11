import { useMemo } from 'react';
import { icons, meta } from '../data';
import { evaluate } from '../model/evaluate';
import { ALL_METRICS_WANT, metricDef } from '../model/metrics';
import { Seg, TooltipProvider } from './components/common';
import { OptimizeView } from './components/OptimizeView';
import { SettingsView } from './components/SettingsView';
import { ShareButton, useSharedLink } from './components/Share';
import { AlliesPanel, ChampionPanel, EnemyPanel } from './components/Sidebar';
import { SimulateView } from './components/SimulateView';
import { useStore, type Tab } from './store';

const TABS: { id: Tab; label: string }[] = [
  { id: 'simulate', label: 'Simulate' },
  { id: 'optimize', label: 'Optimize' },
  { id: 'settings', label: 'Settings' },
];

export function App() {
  const { input, tab, setTab, setOptimizer } = useStore();
  const mode = useStore((s) => s.optimizer.mode);
  // The selected metric may need more than the base results (out-of-mana runs).
  const metricWant = metricDef(useStore((s) => s.optimizer.metric)).want;
  useSharedLink();
  const ev = useMemo(() => {
    try {
      return { ok: evaluate(input, { ...ALL_METRICS_WANT, ...metricWant, mode }) } as const;
    } catch (err) {
      return { error: String(err) } as const;
    }
  }, [input, mode, metricWant]);

  return (
    <TooltipProvider>
      <div className="app">
        <div className="topbar">
          <div className="brand">
            <img src={icons.champion('TahmKench')} alt="" />
            <div>
              <h1>Path of Legends</h1>
              <small>Patch {meta.ddragonVersion.split('.').slice(0, 2).join('.')}</small>
            </div>
          </div>
          <div className="spacer" />
          <div className="row">
            <span className="muted small">Damage</span>
            <Seg
              value={mode}
              onChange={(m) => setOptimizer({ mode: m })}
              options={[
                { value: 'sim', label: 'Simulated' },
                { value: 'expr', label: 'Analytical' },
              ]}
            />
          </div>
          <nav className="tabs" style={{ borderBottom: 'none' }}>
            {TABS.map((t) => (
              <button key={t.id} className={`tab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>
                {t.label}
              </button>
            ))}
          </nav>
          <ShareButton />
        </div>
        {'error' in ev ? (
          <div className="empty bad">
            Calculation error: {ev.error}
            <div>
              <button className="btn" onClick={() => useStore.getState().reset()}>
                Reset to defaults
              </button>
            </div>
          </div>
        ) : (
          <div className="main">
            <aside className="sidebar">
              <ChampionPanel ev={ev.ok} />
              <div className="side-stack">
                <EnemyPanel ev={ev.ok} />
                <AlliesPanel />
              </div>
            </aside>
            <main className="content">
              {tab === 'simulate' && <SimulateView ev={ev.ok} />}
              {tab === 'optimize' && <OptimizeView />}
              {tab === 'settings' && <SettingsView />}
            </main>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}
