import { useMemo, useState } from 'react';
import { kits } from '../../content/champions';
import { SHARD_ROWS, SHARDS } from '../../content/runes';
import { championList, champions, icons, runeTrees, runesById, TARGET_DUMMY } from '../../data';
import { statAtLevel } from '../../engine/stats';
import type { AbilitySlot } from '../../engine/types';
import type { Evaluation } from '../../model/evaluate';
import { recommendedRunes } from '../../model/defaults';
import { maxRank, rankIssues } from '../../model/ranks';
import { ALLY_BUFFS, ALLY_ITEMS } from '../../content/allies';
import { useStore } from '../store';
import { ItemIcon } from './items';
import { Icon, Modal, NumberInput, Tip } from './common';

const fmt = (n: number, d = 0) => n.toLocaleString('en-US', { maximumFractionDigits: d });

// ------------------------------------------------------------- my champion

export function ChampionPanel({ ev }: { ev: Evaluation }) {
  const { input, setLevel, setRank, autoRanks, setAutoRanks, maxOrder, setMaxOrder, setChampion } = useStore();
  const kit = kits[input.champion];
  const champ = champions[input.champion];
  const issues = rankIssues(input.level, input.ranks, kit);
  const [picking, setPicking] = useState(false);

  return (
    <section className="card">
      <header>My champion</header>
      <div className="body">
        {/* The portrait changes champion; the runes block opens the rune editor. */}
        <div className="row">
          <Tip tip={<div className="tip-title">Change champion</div>}>
            <Icon src={icons.champion(input.champion)} size={56} className="gold clickable" onClick={() => setPicking(true)} />
          </Tip>
          <div className="grow champ-head">
            <div style={{ fontWeight: 600, fontSize: 15 }}>{champ.name}</div>
          </div>
          <RuneSummary />
        </div>
        <LevelSlider value={input.level} onChange={setLevel} />
        {picking && (
          <ChampionPicker
            title="Choose your champion"
            only={Object.keys(kits)}
            onClose={() => setPicking(false)}
            onPick={(key) => (setChampion(key), setPicking(false))}
          />
        )}

        <div className="abil">
          <Tip tip={<AbilityTip name={kit.passive.name} lines={kit.passive.describe?.(ev.sheet, input.level) ?? []} />}>
            <Icon src={icons.kit(kit.passive.icon)} size={40} />
          </Tip>
          <div>
            <div>{kit.passive.name}</div>
            <div className="dim small">Passive</div>
          </div>
          <span />
        </div>
        {(['Q', 'W', 'E', 'R'] as AbilitySlot[]).map((slot) => {
          const ab = kit.abilities[slot];
          const rank = input.ranks[slot];
          const max = maxRank(input.level, slot, kit);
          const t = ev.sheet.total;
          const haste = t.abilityHaste + (slot === 'R' && !kit.ranks?.ultIsBasic ? t.ultimateHaste : t.basicAbilityHaste);
          const baseCd = ab.cooldown(Math.max(1, rank), ev.sheet);
          const cd = ab.noHaste ? baseCd : (baseCd * 100) / (100 + haste);
          return (
            <div className="abil" key={slot}>
              <Tip
                tip={
                  <AbilityTip
                    name={`${slot} · ${ab.name}`}
                    lines={[
                      ...(rank > 0 ? (ab.describe?.(rank, ev.sheet, ev.target) ?? []) : ['Not learned.']),
                      `Cooldown: ${fmt(cd, 2)}s (${fmt(baseCd, 1)}s base)`,
                    ]}
                  />
                }
              >
                <span className="abil-icon">
                  <Icon src={icons.kit(ab.forms?.[0]?.icon ?? ab.icon)} size={40} className={rank > 0 ? '' : 'off'} badge={slot} />
                  {ab.forms?.[1] && <img className="form2" src={icons.kit(ab.forms[1].icon)} width={20} height={20} alt="" />}
                </span>
              </Tip>
              <div>
                <div>{ab.forms ? ab.forms.map((f) => f.name).join(' / ') : ab.name}</div>
                <div className="pips">
                  {Array.from({ length: ab.maxRank }, (_, i) => (
                    <span key={i} className={`pip ${i < rank ? 'on' : ''}`} />
                  ))}
                </div>
              </div>
              <div className="row">
                <button className="btn small" disabled={rank <= 0} onClick={() => setRank(slot, rank - 1)}>
                  −
                </button>
                <button className="btn small" disabled={rank >= Math.min(ab.maxRank, max)} onClick={() => setRank(slot, rank + 1)}>
                  +
                </button>
              </div>
            </div>
          );
        })}
        <div className="row small">
          <label className="row">
            <input type="checkbox" checked={autoRanks} onChange={(e) => setAutoRanks(e.target.checked)} /> Auto-level
          </label>
          <span className="dim">max order</span>
          <MaxOrder order={maxOrder} onChange={setMaxOrder} withR={!!kit.ranks?.ultIsBasic} />
        </div>
        {issues.map((i) => (
          <div key={i} className="warn small">
            ⚠ {i}
          </div>
        ))}
      </div>
    </section>
  );
}

/** Every order of the abilities being maxed (Q/W/E, plus R for kits where it levels like a basic). */
const permutations = <T,>(xs: T[]): T[][] =>
  xs.length <= 1 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));

function MaxOrder({ order, onChange, withR }: { order: AbilitySlot[]; onChange: (o: AbilitySlot[]) => void; withR?: boolean }) {
  const options = permutations<AbilitySlot>(withR ? ['Q', 'W', 'E', 'R'] : ['Q', 'W', 'E']);
  return (
    <select value={order.join('')} onChange={(e) => onChange(e.target.value.split('') as AbilitySlot[])}>
      {options.map((o) => (
        <option key={o.join('')} value={o.join('')}>
          {o.join(' > ')}
        </option>
      ))}
    </select>
  );
}

function AbilityTip({ name, lines }: { name: string; lines: string[] }) {
  return (
    <div>
      <div className="tip-title">{name}</div>
      {lines.map((l) => (
        <div key={l} className="tip-section">
          {l}
        </div>
      ))}
    </div>
  );
}

function LevelSlider({ value, onChange, compact }: { value: number; onChange: (v: number) => void; compact?: boolean }) {
  return (
    <label className="row">
      <span className="muted" style={{ width: compact ? 22 : 40 }}>
        {compact ? 'Lv' : 'Level'}
      </span>
      <input type="range" min={1} max={18} value={value} className="grow" onChange={(e) => onChange(Number(e.target.value))} />
      <b className="num" style={{ width: 22, textAlign: 'right', color: 'var(--gold-2)' }}>
        {value}
      </b>
    </label>
  );
}

// -------------------------------------------------------------------- enemy

export function EnemyPanel({ ev }: { ev: Evaluation }) {
  const { input, setEnemy } = useStore();
  const e = input.enemy;
  const isDummy = e.champion === TARGET_DUMMY;
  const name = isDummy ? 'Target Dummy' : champions[e.champion]?.name ?? e.champion;
  const [picking, setPicking] = useState(false);
  return (
    <section className="card">
      <header>Enemy</header>
      <div className="body">
        <div className="row">
          <Tip tip={<div className="tip-title">Change enemy</div>}>
            <Icon src={icons.champion(e.champion)} size={56} className="clickable" onClick={() => setPicking(true)} />
          </Tip>
          <div className="grow champ-head">
            <div style={{ fontWeight: 600, fontSize: 15 }}>{name}</div>
            <div className="dim small">
              {fmt(ev.target.maxHealth)} HP · {fmt(ev.target.armor)} armor · {fmt(ev.target.mr)} MR
              {isDummy && ' · can\'t die'}
            </div>
          </div>
        </div>
        {!isDummy && <LevelSlider value={e.level} onChange={(level) => setEnemy({ level })} />}
        <div className="grid4">
          <label className="col small">
            <span className="muted">+Armor</span>
            <NumberInput value={e.bonusArmor} min={0} max={1000} onChange={(bonusArmor) => setEnemy({ bonusArmor })} />
          </label>
          <label className="col small">
            <span className="muted">+MR</span>
            <NumberInput value={e.bonusMr} min={0} max={1000} onChange={(bonusMr) => setEnemy({ bonusMr })} />
          </label>
          <label className="col small">
            <span className="muted">+Health</span>
            <NumberInput value={e.bonusHealth} min={0} max={10000} step={50} onChange={(bonusHealth) => setEnemy({ bonusHealth })} />
          </label>
          <label className="col small">
            <span className="muted">HP %</span>
            <NumberInput value={e.startHealthPct} min={1} max={100} onChange={(startHealthPct) => setEnemy({ startHealthPct })} />
          </label>
        </div>
      </div>
      {picking && (
        <ChampionPicker
          withDummy
          onClose={() => setPicking(false)}
          onPick={(champion) => (setEnemy({ champion }), setPicking(false))}
        />
      )}
    </section>
  );
}

function ChampionPicker({
  onPick,
  onClose,
  title = 'Choose enemy champion',
  only,
  withDummy,
}: {
  onPick: (key: string) => void;
  onClose: () => void;
  title?: string;
  /** Restrict to these champion keys (my champion: those with a kit). */
  only?: string[];
  /** Offer the Practice Tool target dummy first (enemy picker). */
  withDummy?: boolean;
}) {
  const [q, setQ] = useState('');
  const list = useMemo(
    () => championList.filter((c) => (!only || only.includes(c.key)) && c.name.toLowerCase().includes(q.toLowerCase())),
    [q, only],
  );
  return (
    <Modal
      title={title}
      onClose={onClose}
      extra={<input type="search" autoFocus placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />}
    >
      <div className="pick-grid">
        {withDummy && 'target dummy'.includes(q.toLowerCase()) && (
          <Tip tip={<div className="tip-title">Practice Tool target dummy: 1000 HP, 0 armor, 0 MR, can't die</div>}>
            <div className="pick-cell" onClick={() => onPick(TARGET_DUMMY)}>
              <Icon src={icons.champion(TARGET_DUMMY)} size={56} />
              <span>Target Dummy</span>
            </div>
          </Tip>
        )}
        {list.map((c) => (
          <Tip
            key={c.key}
            tip={
              <div>
                <div className="tip-title">{c.name}</div>
                <div className="tip-sub">{c.title}</div>
                <div className="tip-section">
                  HP {c.stats.hp[0]} (+{c.stats.hp[1]}) · Armor {c.stats.armor[0]} (+{c.stats.armor[1]}) · MR {c.stats.mr[0]} (+{c.stats.mr[1]})
                </div>
                <div className="tip-sub">At 18: {fmt(statAtLevel(c.stats.hp, 18))} HP</div>
              </div>
            }
          >
            <div className="pick-cell" onClick={() => onPick(c.key)}>
              <Icon src={icons.champion(c.key)} size={56} />
              <span>{c.name}</span>
            </div>
          </Tip>
        ))}
      </div>
    </Modal>
  );
}

// -------------------------------------------------------------------- runes

/** Keystone and trees at a glance; opens the full rune editor. */
function RuneSummary() {
  const page = useStore((s) => s.input.runes);
  const [open, setOpen] = useState(false);
  const keystone = runesById[page.keystone];
  const primary = runeTrees.find((t) => t.id === page.primaryTree);
  const secondary = runeTrees.find((t) => t.id === page.secondaryTree);
  return (
    <>
      <Tip
        tip={
          <div>
            <div className="tip-title">{keystone?.name ?? 'No keystone'}</div>
            <div className="tip-sub">
              {primary?.name} + {secondary?.name}
            </div>
            <div className="tip-section dim">Click to edit runes</div>
          </div>
        }
      >
        <button className="rune-button" onClick={() => setOpen(true)} aria-label="Edit runes">
          {keystone ? <img src={icons.rune(keystone.icon)} width={46} height={46} alt="" /> : null}
          {secondary && <img className="tree" src={icons.rune(secondary.icon)} width={26} height={26} alt="" />}
        </button>
      </Tip>
      {open && <RuneModal onClose={() => setOpen(false)} />}
    </>
  );
}

export function RuneModal({ onClose }: { onClose: () => void }) {
  const { input, setRunes } = useStore();
  const recommended = recommendedRunes(input.champion);
  const isRecommended = !!recommended && JSON.stringify(recommended) === JSON.stringify(input.runes);
  return (
    <Modal
      title="Runes"
      width={920}
      onClose={onClose}
      extra={
        <button
          className="btn"
          disabled={!recommended || isRecommended}
          title={recommended ? 'The most-played page for this champion (Lolalytics)' : 'No data for this champion'}
          onClick={() => recommended && setRunes(recommended)}
        >
          {isRecommended ? 'Recommended ✓' : 'Recommended'}
        </button>
      }
    >
      <RuneEditor />
    </Modal>
  );
}

function RuneEditor() {
  const { input, setRunes } = useStore();
  const page = input.runes;
  const primary = runeTrees.find((t) => t.id === page.primaryTree)!;
  const secondary = runeTrees.find((t) => t.id === page.secondaryTree);

  const choosePrimary = (id: number) => {
    if (id === page.primaryTree) return;
    const tree = runeTrees.find((t) => t.id === id)!;
    const patch: Partial<typeof page> = {
      primaryTree: id,
      keystone: tree.slots[0][0].id,
      primary: [tree.slots[1][0].id, tree.slots[2][0].id, tree.slots[3][0].id],
    };
    if (page.secondaryTree === id) {
      patch.secondaryTree = runeTrees.find((t) => t.id !== id)!.id;
      patch.secondary = [];
    }
    setRunes(patch);
  };
  const chooseSecondaryRune = (id: number) => {
    const row = runesById[id].row;
    let next = page.secondary.filter((r) => r !== id);
    if (next.length === page.secondary.length) {
      next = next.filter((r) => runesById[r]?.row !== row);
      next.push(id);
      if (next.length > 2) next = next.slice(-2);
    }
    setRunes({ secondary: next });
  };

  const runeBtn = (id: number, on: boolean, onClick: () => void, size = 40) => {
    const r = runesById[id];
    return (
      <Tip
        key={id}
        tip={
          <div>
            <div className="tip-title">{r.name}</div>
            <div className="tip-section">{r.shortDesc}</div>
          </div>
        }
      >
        <button className={`rune ${on ? 'on' : ''}`} onClick={onClick}>
          <img src={icons.rune(r.icon)} width={size} height={size} alt={r.name} />
        </button>
      </Tip>
    );
  };


  return (
    <div className="rune-editor">
        {/* Each section: tree selector as a vertical column on the left, its runes on the right. */}
        <div className="rune-section">
          <TreePicker value={page.primaryTree} onChange={choosePrimary} />
          <div className="rune-rows">
            <div className="rune-row">
              {primary.slots[0].map((r) => runeBtn(r.id, page.keystone === r.id, () => setRunes({ keystone: r.id }), 54))}
            </div>
            {primary.slots.slice(1).map((row, i) => (
              <div className="rune-row" key={i}>
                {row.map((r) =>
                  runeBtn(r.id, page.primary[i] === r.id, () => {
                    const p = [...page.primary];
                    p[i] = r.id;
                    setRunes({ primary: p });
                  }),
                )}
              </div>
            ))}
          </div>
        </div>
        <div className="rune-divider" />
        <div className="rune-section">
          <TreePicker
            value={page.secondaryTree}
            disabled={page.primaryTree}
            onChange={(id) => setRunes({ secondaryTree: id, secondary: [] })}
          />
          <div className="rune-rows">
            {secondary?.slots.slice(1).map((row, i) => (
              <div className="rune-row" key={i}>
                {row.map((r) => runeBtn(r.id, page.secondary.includes(r.id), () => chooseSecondaryRune(r.id), 38))}
              </div>
            ))}
          </div>
        </div>
        <div className="rune-divider" />
        <div className="rune-section">
          <span />
          <div className="rune-rows">
            {SHARD_ROWS.map((row, i) => (
              <div className="rune-row" key={i}>
                {row.map((sid) => {
                  const s = SHARDS[sid];
                  const on = page.shards[i] === sid;
                  return (
                    <Tip key={sid} tip={<div className="tip-title">{s.describe(input.level)}</div>}>
                      <button
                        className={`rune ${on ? 'on' : ''}`}
                        onClick={() => {
                          const shards = [...page.shards];
                          shards[i] = sid;
                          setRunes({ shards });
                        }}
                      >
                        <img src={s.icon} width={30} height={30} alt={s.name} />
                      </button>
                    </Tip>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
    </div>
  );
}

function TreePicker({ value, onChange, disabled }: { value: number; onChange: (id: number) => void; disabled?: number }) {
  return (
    <div className="trees vertical">
      {runeTrees.map((t) => (
        <Tip key={t.id} tip={<div className="tip-title">{t.name}</div>}>
          <button className={`tree-btn ${value === t.id ? 'on' : ''}`} disabled={t.id === disabled} onClick={() => onChange(t.id)}>
            <img src={icons.rune(t.icon)} width={28} height={28} alt={t.name} />
          </button>
        </Tip>
      ))}
    </div>
  );
}


/** Allied champions' buffs and allies' items acting on you or your target: click an icon to count it. */
export function AlliesPanel() {
  const allyItems = useStore((s) => s.input.scenario.allyItems ?? []);
  const allyBuffs = useStore((s) => s.input.scenario.allyBuffs ?? []);
  const setScenario = useStore((s) => s.setScenario);
  return (
    <section className="card">
      <header>Allies</header>
      <div className="body">
        <div className="ally-group">
          <span className="muted small">Buffs</span>
          <div className="ally-icons">
            {ALLY_BUFFS.map((b) => {
              const on = allyBuffs.includes(b.id);
              return (
                <Tip
                  key={b.id}
                  tip={
                    <div>
                      <div className="tip-title">
                        {champions[b.champion]?.name ?? b.champion} {b.slot} · {b.name}
                      </div>
                      <div className="tip-sub">{b.text}</div>
                      <div className="tip-sub" style={{ color: 'var(--teal)' }}>{b.counted}</div>
                    </div>
                  }
                >
                  <Icon
                    src={icons.kit(b.icon)}
                    size={40}
                    className={'clickable ' + (on ? 'gold' : 'off')}
                    onClick={() => setScenario({ allyBuffs: on ? allyBuffs.filter((x) => x !== b.id) : [...allyBuffs, b.id] })}
                  />
                </Tip>
              );
            })}
          </div>
        </div>
        <div className="ally-group">
          <span className="muted small">Items</span>
          <div className="ally-icons">
            {ALLY_ITEMS.map(({ id, effect }) => {
              const on = allyItems.includes(id);
              return (
                <Tip key={id} tip={effect.name.replace(/^Ally /, '')}>
                  <ItemIcon
                    id={id}
                    size={40}
                    className={on ? 'gold' : 'off'}
                    onClick={() => setScenario({ allyItems: on ? allyItems.filter((x) => x !== id) : [...allyItems, id] })}
                  />
                </Tip>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
