import { useMemo } from 'react';
import { icons, meta } from '../data';
import { evaluate } from '../model/evaluate';
import { ALL_METRICS_WANT } from '../model/metrics';
import { BuildTab } from './components/BuildTab';
import { TooltipProvider } from './components/common';
import { LevelsTab } from './components/LevelsTab';
import { OptimizerTab } from './components/OptimizerTab';
import { ScenarioPanel } from './components/Scenario';
import { SettingsTab } from './components/SettingsTab';
import { ChampionPanel, ContextPanel, EnemyPanel, RunePanel } from './components/Sidebar';
import { useStore, type Tab } from './store';

const TABS: { id: Tab; label: string }[] = [
  { id: 'build', label: 'Build' },
  { id: 'optimizer', label: 'Optimizer' },
  { id: 'levels', label: 'By level' },
  { id: 'settings', label: 'Settings & assumptions' },
];

export function App() {
  const { input, tab, setTab } = useStore();
  const ev = useMemo(() => {
    try {
      return { ok: evaluate(input, ALL_METRICS_WANT) } as const;
    } catch (err) {
      return { error: String(err) } as const;
    }
  }, [input]);

  return (
    <TooltipProvider>
      <div className="app">
        <div className="topbar">
          <div className="brand">
            <img src={icons.champion('TahmKench')} alt="" />
            <div>
              <h1>Path of Legends</h1>
              <small>
                Patch data {meta.ddragonVersion} · League Wiki snapshot {meta.syncedAt}
              </small>
            </div>
          </div>
          <div className="spacer" />
          <nav className="tabs" style={{ borderBottom: 'none' }}>
            {TABS.map((t) => (
              <button key={t.id} className={`tab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>
                {t.label}
              </button>
            ))}
          </nav>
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
              <EnemyPanel ev={ev.ok} />
              <RunePanel />
              <ContextPanel />
            </aside>
            <main className="content">
              {tab !== 'settings' && <ScenarioPanel combo={ev.ok.combo} />}
              {tab === 'build' && <BuildTab ev={ev.ok} />}
              {tab === 'optimizer' && <OptimizerTab />}
              {tab === 'levels' && <LevelsTab />}
              {tab === 'settings' && <SettingsTab />}
            </main>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}
