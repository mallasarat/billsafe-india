import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  ChevronRight,
  Search,
  Settings,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import type { Deadline, PurchaseRecord, ReminderBackupState, RepairHandover } from '../../db/types';
import { formatDisplayDate, todayIstDateString } from '../../lib/date';
import { formatInrFromPaise } from '../../lib/inr';
import { getDeadlineUrgency } from '../deadlines/engine';
import { buildDeadlinesIcs } from '../reminders/icsExporter';
import { copyTextToClipboard, triggerBlobDownload } from '../../lib/download';
import { BillSafeLogo, GlassCard, StatusTag } from '../../components';
import { t } from '../../i18n';

interface DashboardScreenProps {
  purchases: PurchaseRecord[];
  deadlines: Deadline[];
  handovers: RepairHandover[];
  backupState: ReminderBackupState;
  isOnline: boolean;
  onAddBill: () => void;
  onSelectItem: (purchaseId: string) => void;
  onOpenVaultFilter: (filter: 'all' | 'kacha' | 'expiring' | 'repair') => void;
  onOpenSettings: () => void;
  onOpenSplash?: () => void;
}

export const DashboardScreen: React.FC<DashboardScreenProps> = ({
  purchases,
  deadlines,
  handovers,
  backupState,
  isOnline,
  onAddBill,
  onSelectItem,
  onOpenVaultFilter,
  onOpenSettings,
  onOpenSplash,
}) => {
  const [copiedEmail, setCopiedEmail] = useState(false);
  const today = todayIstDateString();

  const totalProtectedPaise = purchases.reduce((sum, p) => sum + (p.amountMinor || 0), 0);
  const [displayPaise, setDisplayPaise] = useState(totalProtectedPaise);

  useEffect(() => {
    if (totalProtectedPaise === 0 || typeof requestAnimationFrame !== 'function') {
      setDisplayPaise(totalProtectedPaise);
      return;
    }
    const startVal = displayPaise === totalProtectedPaise ? 0 : displayPaise;
    const duration = 420;
    let rafId = 0;
    const startTime = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplayPaise(Math.round(startVal + (totalProtectedPaise - startVal) * eased));
      if (progress < 1) rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totalProtectedPaise]);

  const pakkaVerifiedCount = purchases.filter((p) => p.pakkaBillStatus === 'verified').length;
  const kachaAlerts = purchases.filter((p) => p.pakkaBillStatus === 'kacha_warning');
  const activeHandovers = handovers.filter((h) => h.status !== 'resolved');

  const purchaseMap = new Map(purchases.map((p) => [p.id, p]));

  const urgentDeadlines = deadlines
    .filter((d) => d.status === 'active')
    .map((d) => ({ deadline: d, urgency: getDeadlineUrgency(d, today) }))
    .filter((entry) => entry.urgency.daysRemaining <= 45)
    .sort((a, b) => a.urgency.daysRemaining - b.urgency.daysRemaining)
    .slice(0, 3);

  const handleCopyEmail = async () => {
    const ok = await copyTextToClipboard(backupState.forwardingEmail);
    setCopiedEmail(ok);
    if (ok) {
      setTimeout(() => setCopiedEmail(false), 1800);
    }
  };

  const handleExportIcs = () => {
    const ics = buildDeadlinesIcs(deadlines, purchaseMap);
    triggerBlobDownload(ics, 'billsafe-india-deadlines.ics', 'text/calendar');
  };

  return (
    <div className="stagger-list" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Top Header (Dashboard.dc.html) */}
      <div className="row-between">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            onClick={onOpenSplash}
            aria-label="Replay BillSafe intro"
            style={{
              border: 'none',
              background: 'transparent',
              padding: 0,
              cursor: onOpenSplash ? 'pointer' : 'default',
              display: 'inline-flex',
              alignItems: 'center',
            }}
          >
            <BillSafeLogo size={42} />
          </button>
          <div>
            <div className="lab" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>Shield Hub</span>
              {!isOnline && (
                <StatusTag tone="amber">
                  <WifiOff size={10} /> Offline
                </StatusTag>
              )}
            </div>
            <div className="h" style={{ fontSize: 25, fontWeight: 700, lineHeight: 1.15 }}>
              {t('app.name')}
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            aria-label="Search vault"
            className="glass icon-circle glass-interactive"
            onClick={() => onOpenVaultFilter('all')}
          >
            <Search size={20} strokeWidth={2.2} />
          </button>
          <button
            type="button"
            aria-label="Backup and settings"
            className="glass icon-circle glass-interactive"
            onClick={onOpenSettings}
          >
            <Settings size={20} strokeWidth={2.1} />
          </button>
        </div>
      </div>

      {/* Hero Glass Card */}
      <GlassCard variant="hero">
        <div
          style={{
            position: 'absolute',
            right: -18,
            top: -18,
            width: 88,
            height: 88,
            borderRadius: '50%',
            background: 'var(--lime)',
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'flex-start',
          }}
          aria-hidden="true"
        >
          <ShieldCheck
            size={28}
            strokeWidth={2.4}
            color="var(--ink-primary)"
            style={{ margin: '0 0 20px 18px' }}
          />
        </div>

        <div className="lab">{t('dashboard.totalProtected')}</div>
        <div
          className="h"
          style={{
            fontSize: 'clamp(36px, 11vw, 50px)',
            fontWeight: 700,
            letterSpacing: '-0.04em',
            lineHeight: 1.05,
            marginTop: 4,
          }}
        >
          {formatInrFromPaise(displayPaise)}
        </div>

        <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
          <span
            style={{
              background: 'var(--ink-primary)',
              color: 'var(--lime)',
              fontWeight: 700,
              fontSize: 13,
              borderRadius: 16,
              padding: '7px 12px',
            }}
          >
            {purchases.length} {purchases.length === 1 ? 'item' : 'items'} in vault
          </span>
          <span
            style={{
              background: 'rgba(255, 255, 255, 0.8)',
              fontWeight: 700,
              fontSize: 13,
              borderRadius: 16,
              padding: '7px 12px',
            }}
          >
            {pakkaVerifiedCount} on Pakka Bills
          </span>
          {activeHandovers.length > 0 && (
            <button
              type="button"
              onClick={() => onOpenVaultFilter('repair')}
              style={{
                border: 'none',
                cursor: 'pointer',
                background: 'var(--tag-amber)',
                color: 'var(--ink-primary)',
                fontWeight: 700,
                fontSize: 13,
                borderRadius: 16,
                padding: '7px 12px',
              }}
            >
              {activeHandovers.length} in repair
            </button>
          )}
        </div>

        <div className="row-wrap" style={{ marginTop: 14 }}>
          <button type="button" className="pill-btn pill-btn-dark" style={{ flex: 1 }} onClick={onAddBill}>
            + {t('dashboard.addScanBill')}
          </button>
          <button
            type="button"
            className="pill-btn"
            onClick={handleExportIcs}
            disabled={deadlines.filter((d) => d.status === 'active').length === 0}
          >
            <Calendar size={14} /> .ics Sync
          </button>
        </div>
      </GlassCard>

      {/* Needs You Soon */}
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginTop: 2 }}>
        <h2 className="h" style={{ margin: 0, fontSize: 18, fontWeight: 700, letterSpacing: '-0.02em' }}>
          Needs you soon
        </h2>
        <button
          type="button"
          onClick={() => onOpenVaultFilter('expiring')}
          style={{
            border: 'none',
            background: 'transparent',
            fontSize: 13,
            fontWeight: 700,
            color: 'var(--violet-link)',
            cursor: 'pointer',
            minHeight: 40,
            padding: '0 4px',
          }}
        >
          See all
        </button>
      </div>

      <GlassCard style={{ padding: '6px 16px', display: 'flex', flexDirection: 'column' }}>
        {purchases.length === 0 ? (
          <div className="muted" style={{ padding: '12px 0' }}>
            {t('dashboard.emptyState')}
          </div>
        ) : urgentDeadlines.length === 0 && kachaAlerts.length === 0 ? (
          <div className="muted" style={{ padding: '12px 0' }}>
            All active warranties, GST invoices &amp; service cycles are healthy.
          </div>
        ) : (
          <>
            {urgentDeadlines.map(({ deadline, urgency }, idx) => {
              const p = purchaseMap.get(deadline.purchaseId);
              if (!p) return null;
              const tileBg = idx % 2 === 0 ? 'var(--tag-apricot)' : 'var(--tag-lilac)';
              return (
                <button
                  key={deadline.id}
                  type="button"
                  onClick={() => onSelectItem(p.id)}
                  className="glass-row-item glass-interactive"
                  style={{
                    border: 'none',
                    background: 'transparent',
                    padding: '10px 0',
                    borderBottom:
                      idx < urgentDeadlines.length - 1 || kachaAlerts.length > 0
                        ? '1px solid var(--border-hairline)'
                        : 'none',
                    boxShadow: 'none',
                  }}
                >
                  <div
                    style={{
                      width: 48,
                      height: 48,
                      borderRadius: 'var(--radius-tile)',
                      background: tileBg,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flex: 'none',
                    }}
                  >
                    <span className="h" style={{ fontSize: 18, fontWeight: 700, lineHeight: 1 }}>
                      {Math.max(0, urgency.daysRemaining)}
                    </span>
                    <span style={{ fontSize: 10, fontWeight: 700 }}>
                      {urgency.daysRemaining < 0 ? 'EXP' : 'DAYS'}
                    </span>
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 15 }}>{deadline.componentLabel}</div>
                    <div className="muted">
                      {p.brandName} {p.productName} · {formatDisplayDate(deadline.dueDate)}
                    </div>
                  </div>
                  <ChevronRight size={18} color="var(--ink-secondary)" />
                </button>
              );
            })}

            {kachaAlerts.slice(0, 2).map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectItem(item.id)}
                className="glass-row-item glass-interactive"
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: '10px 0',
                  borderBottom:
                    idx < Math.min(2, kachaAlerts.length) - 1
                      ? '1px solid var(--border-hairline)'
                      : 'none',
                  boxShadow: 'none',
                }}
              >
                <div
                  style={{
                    width: 48,
                    height: 48,
                    borderRadius: 'var(--radius-tile)',
                    background: 'var(--tag-pink)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flex: 'none',
                  }}
                >
                  <AlertTriangle size={22} strokeWidth={2.3} color="var(--ink-primary)" />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 15 }}>Possible kacha bill</div>
                  <div className="muted">
                    {item.productName} · GSTIN / invoice missing
                  </div>
                </div>
                <ChevronRight size={18} color="var(--ink-secondary)" />
              </button>
            ))}
          </>
        )}
      </GlassCard>

      {/* Private Forward-to-Email Inbox */}
      <GlassCard style={{ padding: '14px 16px', display: 'flex', alignItems: 'center', gap: 12 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="lab">Your private forward-to inbox</div>
          <div
            className="mono"
            style={{
              fontWeight: 700,
              fontSize: 14,
              marginTop: 2,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {backupState.forwardingEmail}
          </div>
        </div>
        <button
          type="button"
          className="pill-btn pill-btn-dark"
          aria-label="Copy forwarding email"
          onClick={handleCopyEmail}
        >
          {copiedEmail ? 'Copied!' : 'Copy'}
        </button>
      </GlassCard>
    </div>
  );
};
