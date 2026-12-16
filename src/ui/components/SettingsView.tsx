import { useState, type ReactNode } from 'react';
import { kits } from '../../content/champions';
import { buildableItems, itemEffect } from '../../content/items';
import { runeEffect } from '../../content/runes';
import { icons, runeTrees } from '../../data';
import type { Effect } from '../../engine/types';
import { optionValue, settingValue } from '../../model/evaluate';
import { GLOBAL_SETTINGS } from '../../model/settings';
import { useStore } from '../store';
import { Icon, OptionControl, Tip } from './common';
import { ItemIcon } from './items';

/** An effect's options; items and runes get a self-contained card with their icon and name. */
export function Options({ effect, icon }: { effect: Effect; icon: ReactNode }) {
  const { input, setOption } = useStore();
  const controls = (effect.options ?? []).map((o) => (
    <OptionControl key={o.id} def={o} value={optionValue(input, effect, o.id)} onChange={(v) => setOption(effect.id, o.id, v)} />
  ));
  if (effect.kind === 'kit') return <div className="col">{controls}</div>;
  // Items and runes: one self-contained block each, so neighbours don't run together.
  return (
    <div className="effect-card">
      <div className="effect-head">
        {icon}
        <span>{effect.name}</span>
      </div>
      {controls}
    </div>
  );
}

export function SettingsView() {
  const { input, setSetting } = useStore();
  const kit = kits[input.champion];
  const items = buildableItems.filter((i) => i.behavior?.options?.length);
  const runes = runeTrees
    .flatMap((t) => t.slots.flat())
    .map((r) => ({ r, e: runeEffect(r.id) }))
    .filter(({ e }) => e.options?.length);
  const notes = kit.effect.notes ?? [];

  return (
    <>
      <div className="grid2">
        <section className="card">
          <header>
            General<span className="spacer" />
            <ResetButton onReset={wipeSavedState} />
          </header>
          <div className="body">
            {GLOBAL_SETTINGS.map((s) => (
              <OptionControl key={s.id} def={s} value={settingValue(input, s.id)} onChange={(v) => setSetting(s.id, v)} />
            ))}
          </div>
        </section>
        <section className="card">
          <header>
            Champion<span className="spacer" />
            {notes.length > 0 && (
              <Tip
                tip={
                  <div>
                    <div className="tip-title">Modeling notes</div>
                    <ul className="notes tip-section">
                      {notes.map((n) => (
                        <li key={n}>{n}</li>
                      ))}
                    </ul>
                  </div>
                }
              >
                <span className="info-dot" tabIndex={0}>
                  i
                </span>
              </Tip>
            )}
          </header>
          <div className="body">
            <Options effect={kit.effect} icon={<Icon src={icons.champion(input.champion)} size={24} />} />
          </div>
        </section>
      </div>

      <section className="card">
        <header>Items</header>
        <div className="body">
          <div className="effect-grid">
            {items.map((i) => (
              <Options key={i.id} effect={itemEffect(i.id)} icon={<ItemIcon id={i.id} size={32} />} />
            ))}
          </div>
        </div>
      </section>

      <section className="card">
        <header>Runes</header>
        <div className="body">
          <div className="effect-grid">
            {runes.map(({ r, e }) => (
              <Options key={r.id} effect={e} icon={<Icon src={icons.rune(r.icon)} size={32} round />} />
            ))}
          </div>
        </div>
      </section>

    </>
  );
}

/** Forget everything saved (builds, settings, optimizer, tabs) and start fresh, without a share link. */
function wipeSavedState() {
  useStore.persist.clearStorage();
  window.location.replace(window.location.pathname);
}

function ResetButton({ onReset }: { onReset: () => void }) {
  const [armed, setArmed] = useState(false);
  return (
    <button
      className={'btn small' + (armed ? ' danger' : '')}
      onClick={() => {
        if (armed) onReset();
        setArmed(!armed);
      }}
      onBlur={() => setArmed(false)}
    >
      {armed ? 'Click again to reset everything' : 'Reset all settings'}
    </button>
  );
}
