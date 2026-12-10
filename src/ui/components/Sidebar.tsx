import { useMemo, useState } from 'react';
import { kits } from '../../content/champions';
import { isRuneModeled, runeEffect, SHARD_ROWS, SHARDS } from '../../content/runes';
import { championList, champions, icons, runeTrees, runesById } from '../../data';
import { statAtLevel } from '../../engine/stats';
import type { AbilitySlot } from '../../engine/types';
import type { Evaluation } from '../../model/evaluate';
import { optionValue, settingValue } from '../../model/evaluate';
import { maxBasicRank, maxUltRank, rankIssues } from '../../model/ranks';
import { GLOBAL_SETTINGS } from '../../model/settings';
import { useStore } from '../store';
import { Icon, Modal, NumberInput, OptionControl, Tip } from './common';

const fmt = (n: number, d = 0) => n.toLocaleString('en-US', { maximumFractionDigits: d });

// ------------------------------------------------------------- my champion

export function ChampionPanel({ ev }: { ev: Evaluation }) {
  const { input, setLevel, setRank, autoRanks, setAutoRanks, maxOrder, setMaxOrder } = useStore();
  const kit = kits[input.champion];
  const champ = champions[input.champion];
  const issues = rankIssues(input.level, input.ranks);

  return (
    <section className="card">
      <header>My champion</header>
      <div className="body">
        <div className="row">
          <Icon src={icons.champion(input.champion)} size={48} className="gold" />
          <div className="grow">
            <div style={{ fontWeight: 600, fontSize: 15 }}>{champ.name}</div>
            <div className="dim small">{champ.title}</div>
            <div className="dim small">More champions coming in later stages.</div>
          </div>
        </div>
        <LevelSlider value={input.level} onChange={setLevel} />

        <div className="abil">
          <Tip tip={<AbilityTip name={kit.passive.name} lines={kit.passive.describe?.(ev.sheet, input.level) ?? []} />}>
            <Icon src={icons.kit(kit.passive.icon)} size={32} />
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
          const max = slot === 'R' ? maxUltRank(input.level) : maxBasicRank(input.level);
          const cd = (ab.cooldown(Math.max(1, rank)) * 100) / (100 + ev.sheet.total.abilityHaste);
          return (
            <div className="abil" key={slot}>
              <Tip
                tip={
                  <AbilityTip
                    name={`${slot} · ${ab.name}`}
                    lines={[
                      ...(rank > 0 ? (ab.describe?.(rank, ev.sheet, ev.target) ?? []) : ['Not learned.']),
                      `Cooldown: ${fmt(cd, 2)}s (${fmt(ab.cooldown(Math.max(1, rank)), 1)}s base)`,
                    ]}
                  />
                }
              >
                <Icon src={icons.kit(ab.icon)} size={32} className={rank > 0 ? '' : 'off'} badge={slot} />
              </Tip>
              <div>
                <div>{ab.name}</div>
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
          <MaxOrder order={maxOrder} onChange={setMaxOrder} />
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

function MaxOrder({ order, onChange }: { order: AbilitySlot[]; onChange: (o: AbilitySlot[]) => void }) {
  const options: AbilitySlot[][] = [
    ['Q', 'W', 'E'],
    ['Q', 'E', 'W'],
    ['W', 'Q', 'E'],
    ['W', 'E', 'Q'],
    ['E', 'Q', 'W'],
    ['E', 'W', 'Q'],
  ];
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

function LevelSlider({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <label className="row">
      <span className="muted" style={{ width: 40 }}>
        Level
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
  const c = champions[e.champion];
  const [picking, setPicking] = useState(false);
  return (
    <section className="card">
      <header>Enemy</header>
      <div className="body">
        <div className="row">
          <Icon src={icons.champion(e.champion)} size={48} className="clickable" onClick={() => setPicking(true)} />
          <div className="grow">
            <div style={{ fontWeight: 600, fontSize: 15 }}>{c.name}</div>
            <div className="dim small">
              {fmt(ev.target.maxHealth)} HP · {fmt(ev.target.armor)} armor · {fmt(ev.target.mr)} MR
            </div>
          </div>
          <button className="btn small" onClick={() => setPicking(true)}>
            Change
          </button>
        </div>
        <LevelSlider value={e.level} onChange={(level) => setEnemy({ level })} />
        <div className="dim small">Enemy items as raw stats:</div>
        <div className="grid3" style={{ gap: 6 }}>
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
        </div>
        <label className="field">
          <span title="Affects Coup de Grace / Cut Down. Damage is not clamped at 0.">Starting health % ⓘ</span>
          <NumberInput value={e.startHealthPct} min={1} max={100} onChange={(startHealthPct) => setEnemy({ startHealthPct })} />
        </label>
      </div>
      {picking && <ChampionPicker onClose={() => setPicking(false)} onPick={(champion) => (setEnemy({ champion }), setPicking(false))} />}
    </section>
  );
}

function ChampionPicker({ onPick, onClose }: { onPick: (key: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const list = useMemo(() => championList.filter((c) => c.name.toLowerCase().includes(q.toLowerCase())), [q]);
  return (
    <Modal
      title="Choose enemy champion"
      onClose={onClose}
      extra={<input type="search" autoFocus placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />}
    >
      <div className="pick-grid">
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
              <Icon src={icons.champion(c.key)} size={44} />
              <span>{c.name}</span>
            </div>
          </Tip>
        ))}
      </div>
    </Modal>
  );
}

// -------------------------------------------------------------------- runes

export function RunePanel() {
  const { input, setRunes, setOption } = useStore();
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

  const runeBtn = (id: number, on: boolean, onClick: () => void, size = 30) => {
    const r = runesById[id];
    const modeled = isRuneModeled(id);
    return (
      <Tip
        key={id}
        tip={
          <div>
            <div className="tip-title">{r.name}</div>
            <div className="tip-section">{r.shortDesc}</div>
            {!modeled && <div className="tip-note">⚠ Not modeled: no effect on any metric yet.</div>}
            {runeEffect(id).notes?.map((n) => (
              <div className="tip-note" key={n}>
                ⚠ {n}
              </div>
            ))}
          </div>
        }
      >
        <button className={`rune ${on ? 'on' : ''}`} onClick={onClick}>
          <img src={icons.rune(r.icon)} width={size} height={size} alt={r.name} />
          {!modeled && <span className="nm">●</span>}
        </button>
      </Tip>
    );
  };

  const selected = [page.keystone, ...page.primary, ...page.secondary];
  const withOptions = selected.map(runeEffect).filter((e) => e.options?.length);

  return (
    <section className="card">
      <header>
        Runes<span className="spacer" />
        <span className="small dim" style={{ textTransform: 'none', letterSpacing: 0 }}>
          <span className="warn">●</span> not modeled
        </span>
      </header>
      <div className="body">
        <TreePicker value={page.primaryTree} onChange={choosePrimary} />
        <div className="rune-row" style={{ gap: 10 }}>
          {primary.slots[0].map((r) => runeBtn(r.id, page.keystone === r.id, () => setRunes({ keystone: r.id }), 40))}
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
        <div style={{ borderTop: '1px solid var(--line)', margin: '4px 0' }} />
        <TreePicker
          value={page.secondaryTree}
          disabled={page.primaryTree}
          onChange={(id) => setRunes({ secondaryTree: id, secondary: [] })}
        />
        {secondary?.slots.slice(1).map((row, i) => (
          <div className="rune-row" key={i}>
            {row.map((r) => runeBtn(r.id, page.secondary.includes(r.id), () => chooseSecondaryRune(r.id), 26))}
          </div>
        ))}
        <div style={{ borderTop: '1px solid var(--line)', margin: '4px 0' }} />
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
                    <img src={s.icon} width={22} height={22} alt={s.name} />
                  </button>
                </Tip>
              );
            })}
          </div>
        ))}
        {withOptions.length > 0 && (
          <div className="col" style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}>
            {withOptions.map((e) =>
              e.options!.map((o) => (
                <OptionControl
                  key={e.id + o.id}
                  def={{ ...o, label: `${e.name}: ${o.label}` }}
                  value={optionValue(input, e, o.id)}
                  onChange={(v) => setOption(e.id, o.id, v)}
                />
              )),
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function TreePicker({ value, onChange, disabled }: { value: number; onChange: (id: number) => void; disabled?: number }) {
  return (
    <div className="trees">
      {runeTrees.map((t) => (
        <Tip key={t.id} tip={<div className="tip-title">{t.name}</div>}>
          <button className={`tree-btn ${value === t.id ? 'on' : ''}`} disabled={t.id === disabled} onClick={() => onChange(t.id)}>
            <img src={icons.rune(t.icon)} width={24} height={24} alt={t.name} />
          </button>
        </Tip>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ context

export function ContextPanel() {
  const { input, setSetting } = useStore();
  return (
    <section className="card">
      <header>Game context</header>
      <div className="body">
        {GLOBAL_SETTINGS.filter((s) => s.id !== 'dotTail').map((s) => (
          <OptionControl key={s.id} def={s} value={settingValue(input, s.id)} onChange={(v) => setSetting(s.id, v)} />
        ))}
      </div>
    </section>
  );
}
