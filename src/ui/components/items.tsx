import { useMemo, useState } from 'react';
import { buildableItems, itemInfo, type ItemInfo, type ModelStatus } from '../../content/items';
import { UNIQUE_GROUPS } from '../../content/items/groups';
import { icons } from '../../data';
import { STAT_LABELS, statsToBlock } from '../../engine/stats';
import type { StatKey } from '../../engine/types';
import { Gold, Icon, Modal, Tip } from './common';

export const STATUS_LABEL: Record<ModelStatus, string> = {
  modeled: 'Passive modeled',
  stats: 'Fully modeled by stats',
  unmodeled: 'Passive NOT modeled (stats only)',
};

const PCT_STATS = new Set<StatKey>(['attackSpeed', 'critChance', 'critDamage', 'armorPenPct', 'magicPenPct', 'moveSpeedPct', 'lifeSteal', 'omnivamp', 'tenacity', 'healShieldPower', 'healthRegen', 'manaRegen']);

export function ItemTooltip({ info }: { info: ItemInfo }) {
  const d = info.data;
  const stats = statsToBlock(d.stats);
  return (
    <div>
      <div className="row">
        <Icon src={icons.item(d.id)} size={36} className="gold" />
        <div>
          <div className="tip-title">{d.name}</div>
          <div className="tip-sub">
            <Gold amount={d.cost} /> · <span className={`status-dot ${info.status}`} /> {STATUS_LABEL[info.status]}
          </div>
        </div>
      </div>
      <div className="tip-section">
        {Object.entries(stats).map(([k, v]) => (
          <div key={k} className="tip-stat">
            +{v}
            {PCT_STATS.has(k as StatKey) ? '%' : ''} {STAT_LABELS[k as StatKey].replace(' %', '')}
          </div>
        ))}
      </div>
      {d.effects
        .filter((e) => e.text)
        .map((e) => (
          <div key={e.slot} className="tip-section">
            <b>
              {e.slot.startsWith('act') ? 'Active' : 'Passive'}
              {e.name ? ` – ${e.name}` : ''}:
            </b>{' '}
            {e.text}
            {e.cooldown && <span className="dim"> ({e.cooldown}s)</span>}
          </div>
        ))}
      {info.groups.length > 0 && (
        <div className="tip-sub tip-section">
          Unique group: {info.groups.map((g) => (g === 'boots' ? 'Boots' : UNIQUE_GROUPS[g]?.label ?? g)).join(', ')}
        </div>
      )}
      {info.behavior?.notes?.map((n) => (
        <div key={n} className="tip-note">
          ⚠ {n}
        </div>
      ))}
    </div>
  );
}

export function ItemIcon({ id, size = 36, className, badge, lock, onClick }: { id: number; size?: number; className?: string; badge?: React.ReactNode; lock?: boolean; onClick?: (e: React.MouseEvent) => void }) {
  const info = itemInfo.get(id);
  return (
    <Tip tip={() => (info ? <ItemTooltip info={info} /> : `Item ${id}`)}>
      <Icon src={icons.item(id)} size={size} className={className} badge={badge} lock={lock} onClick={onClick} alt={info?.data.name} />
    </Tip>
  );
}

export function ItemPicker({ onPick, onClose, exclude }: { onPick: (id: number) => void; onClose: () => void; exclude: number[] }) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'modeled'>('modeled');
  const list = useMemo(
    () =>
      buildableItems.filter(
        (i) => (filter === 'all' || i.status !== 'unmodeled') && i.data.name.toLowerCase().includes(q.toLowerCase()),
      ),
    [q, filter],
  );
  return (
    <Modal
      title="Choose item"
      onClose={onClose}
      extra={
        <>
          <input type="search" autoFocus placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
          <select value={filter} onChange={(e) => setFilter(e.target.value as 'all' | 'modeled')}>
            <option value="modeled">Modeled items</option>
            <option value="all">All items</option>
          </select>
        </>
      }
    >
      <div className="pick-grid">
        {list.map((i) => (
          <Tip key={i.id} tip={() => <ItemTooltip info={i} />}>
            <div
              className="pick-cell"
              style={exclude.includes(i.id) ? { opacity: 0.3, pointerEvents: 'none' } : undefined}
              onClick={() => onPick(i.id)}
            >
              <Icon src={icons.item(i.id)} size={44} className={i.status === 'unmodeled' ? '' : 'gold'} />
              <span>
                <span className={`status-dot ${i.status}`} /> {i.data.name}
              </span>
            </div>
          </Tip>
        ))}
      </div>
    </Modal>
  );
}
