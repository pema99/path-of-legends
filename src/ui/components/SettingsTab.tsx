import { kits } from '../../content/champions';
import { buildableItems, itemEffect } from '../../content/items';
import { isRuneModeled, runeEffect } from '../../content/runes';
import { icons, runeTrees } from '../../data';
import type { Effect } from '../../engine/types';
import { optionValue, settingValue } from '../../model/evaluate';
import { GLOBAL_SETTINGS, GLOBAL_SIMPLIFICATIONS } from '../../model/settings';
import { useStore } from '../store';
import { Icon, OptionControl } from './common';
import { ItemIcon } from './items';

function EffectBlock({ effect, icon }: { effect: Effect; icon: React.ReactNode }) {
  const { input, setOption } = useStore();
  return (
    <div className="col" style={{ border: '1px solid var(--line)', borderRadius: 6, padding: 8 }}>
      <div className="row">
        {icon}
        <b>{effect.name}</b>
      </div>
      {effect.options?.map((o) => (
        <OptionControl key={o.id} def={o} value={optionValue(input, effect, o.id)} onChange={(v) => setOption(effect.id, o.id, v)} />
      ))}
      {effect.notes && (
        <ul className="notes">
          {effect.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SettingsTab() {
  const { input, setSetting, reset } = useStore();
  const kit = kits[input.champion];
  const modeledItems = buildableItems.filter((i) => i.behavior && (i.behavior.options?.length || i.behavior.notes?.length));
  const allRunes = runeTrees.flatMap((t) => t.slots.flat()).filter((r) => isRuneModeled(r.id));
  const runesWithDetails = allRunes.map((r) => ({ r, e: runeEffect(r.id) })).filter(({ e }) => e.options?.length || e.notes?.length);
  const unmodeledRunes = runeTrees.flatMap((t) => t.slots.flat()).filter((r) => !isRuneModeled(r.id));

  return (
    <>
      <div className="grid2">
        <section className="card">
          <header>Global assumptions</header>
          <div className="body">
            {GLOBAL_SETTINGS.map((s) => (
              <OptionControl key={s.id} def={s} value={settingValue(input, s.id)} onChange={(v) => setSetting(s.id, v)} />
            ))}
            <div className="row">
              <span className="grow" />
              <button className="btn small" onClick={() => confirmReset(reset)}>
                Reset everything to defaults
              </button>
            </div>
          </div>
        </section>
        <section className="card">
          <header>Fixed simplifications</header>
          <div className="body">
            <ul className="notes">
              {GLOBAL_SIMPLIFICATIONS.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </div>
        </section>
      </div>

      <section className="card">
        <header>Champion</header>
        <div className="body">
          <EffectBlock effect={kit.effect} icon={<Icon src={icons.champion(input.champion)} size={24} />} />
        </div>
      </section>

      <section className="card">
        <header>Items · settings apply in the optimizer too</header>
        <div className="body">
          <div className="grid3">
            {modeledItems.map((i) => (
              <EffectBlock key={i.id} effect={itemEffect(i.id)} icon={<ItemIcon id={i.id} size={24} />} />
            ))}
          </div>
        </div>
      </section>

      <section className="card">
        <header>Runes</header>
        <div className="body">
          <div className="grid3">
            {runesWithDetails.map(({ r, e }) => (
              <EffectBlock key={r.id} effect={e} icon={<Icon src={icons.rune(r.icon)} size={24} round />} />
            ))}
          </div>
          <div className="small muted">Not modeled yet (no effect on any metric):</div>
          <div className="row wrap" style={{ gap: 4 }}>
            {unmodeledRunes.map((r) => (
              <span key={r.id} title={r.name}>
                <Icon src={icons.rune(r.icon)} size={22} round className="off" />
              </span>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}

// Reset is destructive; avoid browser confirm() dialogs by using a two-click pattern.
let armedAt = 0;
function confirmReset(reset: () => void) {
  const now = Date.now();
  if (now - armedAt < 3000) {
    reset();
    armedAt = 0;
  } else {
    armedAt = now;
    const btn = document.activeElement as HTMLButtonElement | null;
    if (btn) {
      const text = btn.textContent;
      btn.textContent = 'Click again to confirm';
      setTimeout(() => (btn.textContent = text), 3000);
    }
  }
}
