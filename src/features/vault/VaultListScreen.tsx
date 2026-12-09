import React, { useState } from 'react';
import { Search } from 'lucide-react';
import type { Deadline, PurchaseRecord, RepairHandover } from '../../db/types';
import { formatInrFromPaise } from '../../lib/inr';
import { todayIstDateString } from '../../lib/date';
import { getDeadlineUrgency } from '../deadlines/engine';
import { CategoryTile, GlassCard, StatusTag } from '../../components';

export type VaultFilter = 'all' | 'expiring' | 'repair' | 'kacha' | 'amc' | 'expired';

interface VaultListScreenProps {
  purchases: PurchaseRecord[];
  deadlines: Deadline[];
  handovers: RepairHandover[];
  activeFilter: VaultFilter;
  onChangeFilter: (f: VaultFilter) => void;
  onSelectItem: (purchaseId: string) => void;
}

export const VaultListScreen: React.FC<VaultListScreenProps> = ({
  purchases,
  deadlines,
  handovers,
  activeFilter,
  onChangeFilter,
  onSelectItem,
}) => {
  const [query, setQuery] = useState('');
  const today = todayIstDateString();

  const deadlinesByPurchase = new Map<string, Deadline[]>();
  for (const d of deadlines) {
    const arr = deadlinesByPurchase.get(d.purchaseId) || [];
    arr.push(d);
    deadlinesByPurchase.set(d.purchaseId, arr);
  }

  const activeRepairSet = new Set(
    handovers.filter((h) => h.status !== 'resolved').map((h) => h.purchaseId),
  );

  const filtered = purchases.filter((p) => {
    const q = query.trim().toLowerCase();
    if (q) {
      const hay = [
        p.productName,
        p.brandName,
        p.storeName,
        p.invoiceNumber || '',
        p.serialOrImei || '',
        p.modelNumber || '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }

    const itemDeadlines = deadlinesByPurchase.get(p.id) || [];

    if (activeFilter === 'kacha') return p.pakkaBillStatus === 'kacha_warning';
    if (activeFilter === 'repair') return activeRepairSet.has(p.id);
    if (activeFilter === 'expiring') {
      return itemDeadlines.some((d) => {
        const u = getDeadlineUrgency(d, today);
        return d.status === 'active' && u.daysRemaining >= 0 && u.daysRemaining <= 45;
      });
    }
    if (activeFilter === 'amc') {
      return itemDeadlines.some(
        (d) =>
          (d.type === 'amc' || d.type === 'service' || d.type === 'renewal') &&
          d.status === 'active',
      );
    }
    if (activeFilter === 'expired') {
      return (
        itemDeadlines.length > 0 &&
        itemDeadlines.every((d) => getDeadlineUrgency(d, today).tier === 'expired')
      );
    }
    return true;
  });

  const filters: Array<{ id: VaultFilter; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'expiring', label: 'Expiring soon' },
    { id: 'repair', label: 'In repair' },
    { id: 'kacha', label: 'Kacha warning' },
    { id: 'amc', label: 'AMC due' },
    { id: 'expired', label: 'Expired' },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div>
        <div className="lab">{purchases.length} items protected</div>
        <div className="h" style={{ fontSize: 30, fontWeight: 700 }}>
          Vault
        </div>
      </div>

      {/* Glass Search Pill (Vault.dc.html) */}
      <label
        className="glass"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          borderRadius: 'var(--radius-pill)',
          height: 52,
          padding: '0 18px',
        }}
      >
        <Search size={20} strokeWidth={2.2} color="var(--ink-secondary)" />
        <input
          type="search"
          placeholder="Search brand, model, store"
          aria-label="Search vault"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{
            all: 'unset',
            flex: 1,
            fontSize: 15,
            fontWeight: 500,
            color: 'var(--ink-primary)',
          }}
        />
      </label>

      {/* Scrollable Filter Chips */}
      <div className="chips-scroll">
        {filters.map((f) => (
          <button
            key={f.id}
            type="button"
            className={`chip ${activeFilter === f.id ? 'active' : ''}`}
            onClick={() => onChangeFilter(f.id)}
          >
            {f.label}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <GlassCard className="muted">
          {activeFilter === 'repair'
            ? 'No items currently in repair. Open any item in All and tap "Going for repair?" to log a handover.'
            : 'No matching items found in this view.'}
        </GlassCard>
      ) : (
        <div className="stagger-list" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {filtered.map((p) => {
            const isRepair = activeRepairSet.has(p.id);
            const itemDeadlines = deadlinesByPurchase.get(p.id) || [];
            const nextActive = itemDeadlines
              .filter((d) => d.status === 'active')
              .map((d) => ({ d, u: getDeadlineUrgency(d, today) }))
              .sort((a, b) => a.u.daysRemaining - b.u.daysRemaining)[0];

            const pakkaTag =
              p.pakkaBillStatus === 'verified'
                ? { tone: 'mint' as const, label: 'Pakka Bill' }
                : p.pakkaBillStatus === 'kacha_warning'
                  ? { tone: 'coral' as const, label: 'Possible kacha bill' }
                  : p.pakkaBillStatus === 'exempt'
                    ? { tone: 'lavender' as const, label: 'Exempt' }
                    : { tone: 'amber' as const, label: 'Incomplete bill' };

            return (
              <button
                key={p.id}
                type="button"
                className="glass glass-interactive"
                onClick={() => onSelectItem(p.id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 14,
                  borderRadius: 'var(--radius-card)',
                  padding: '14px 16px',
                  minHeight: 44,
                }}
              >
                <CategoryTile category={p.category} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 16 }}>{p.productName}</div>
                  <div className="muted" style={{ marginTop: 1 }}>
                    {p.storeName} · {formatInrFromPaise(p.amountMinor)}
                  </div>
                  <div style={{ marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <StatusTag tone={pakkaTag.tone}>{pakkaTag.label}</StatusTag>
                    {nextActive && (
                      <StatusTag tone={nextActive.u.daysRemaining <= 45 ? 'amber' : 'lavender'}>
                        {nextActive.u.daysRemaining <= 45
                          ? `${nextActive.d.type === 'service' ? 'Service' : 'Warranty'} in ${Math.max(0, nextActive.u.daysRemaining)} d`
                          : `${nextActive.d.componentLabel.split(' ')[0]} to ${nextActive.d.dueDate.slice(0, 4)}`}
                      </StatusTag>
                    )}
                    {isRepair && <StatusTag tone="amber">In repair</StatusTag>}
                    {p.protectionPlan && (
                      <StatusTag tone="lilac">{p.protectionPlan.providerName}</StatusTag>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
