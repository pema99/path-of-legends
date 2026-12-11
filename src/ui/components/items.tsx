import { isMeleeAt } from '../../content/champions';
import { useMemo, useState } from 'react';
import { buildableItems, buyableBy, itemInfo, matchesItemQuery, recommendedPool, type ItemInfo } from '../../content/items';
import { useStore } from '../store';
import { groupLabel } from '../../content/items/groups';
import { icons } from '../../data';
import { STAT_LABELS, statsToBlock } from '../../engine/stats';
import type { StatKey } from '../../engine/types';
import { Gold, Icon, Modal, Tip } from './common';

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
            <Gold amount={d.cost} />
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
          Unique group: {info.groups.map((g) => groupLabel(g)).join(', ')}
        </div>
      )}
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
  const [onlyRecommended, setOnlyRecommended] = useState(false);
  const champion = useStore((s) => s.input.champion);
  const level = useStore((s) => s.input.level);
  const isMelee = isMeleeAt(champion, level);
  const recommended = useMemo(() => new Set(recommendedPool(champion, isMelee)), [champion, isMelee]);
  // Unique groups already taken by the rest of the build (one Glory item, one pair of boots...).
  const taken = useMemo(() => new Set(exclude.flatMap((id) => itemInfo.get(id)?.groups ?? [])), [exclude]);
  const blocked = (i: ItemInfo) => exclude.includes(i.id) || i.groups.some((g) => taken.has(g));
  const list = useMemo(
    () =>
      buildableItems.filter(
        (i) => i.behavior && buyableBy(i.id, isMelee, champion) && (!onlyRecommended || recommended.has(i.id)) && matchesItemQuery(i, q),
      ),
    [q, isMelee, onlyRecommended, recommended],
  );
  return (
    <Modal
      title="Choose item"
      onClose={onClose}
      extra={
        <>
          <button
            className={`btn ${onlyRecommended ? "on" : ""}`}
            title="Only items players build on this champion"
            onClick={() => setOnlyRecommended(!onlyRecommended)}
          >
            Recommended
          </button>
          <input type="search" autoFocus placeholder="Search: name, mage, tank, lifeline…" value={q} onChange={(e) => setQ(e.target.value)} />
        </>
      }
    >
      <div className="item-grid lg">
        {list.map((i) => (
          <Tip key={i.id} tip={() => <ItemTooltip info={i} />}>
            <Icon
              src={icons.item(i.id)}
              size={56}
              className={blocked(i) ? 'off' : 'pickable'}
              onClick={blocked(i) ? undefined : () => onPick(i.id)}
              alt={i.data.name}
            />
          </Tip>
        ))}
      </div>
    </Modal>
  );
}
