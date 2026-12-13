import React, { useEffect, useState } from 'react';
import {
  Bell,
  Calendar,
  ChevronRight,
  FileText,
  HardDriveDownload,
  Search,
  Settings,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import type { Deadline, PurchaseRecord, ReminderBackupState } from '../../db/types';
import { formatDisplayDate, todayIstDateString } from '../../lib/date';
import { formatInrFromPaise } from '../../lib/inr';
import { getDeadlineUrgency } from '../deadlines/engine';
import { buildDeadlinesIcs } from '../reminders/icsExporter';
import type { BackupReminderStatus } from '../backup/storageSafety';
import { scheduleToDeviceCalendar } from '../../lib/download';
import { BillSafeLogo, GlassCard, StatusTag } from '../../components';
import { t } from '../../i18n';

interface DashboardScreenProps {
  purchases: PurchaseRecord[];
  deadlines: Deadline[];
  userName?: string;
  isOnline: boolean;
  noticeBannerText?: string;
  remindersEnabled?: boolean;
  reminderPermissionStatus?: ReminderBackupState['reminderPermissionStatus'];
  backupReminder?: BackupReminderStatus | null;
  onOpenReminderSetup?: () => void;
  onOpenBackupSettings?: () => void;
  onDismissBackupReminder?: () => void | Promise<void>;
  onAddBill: () => void;
  onSelectItem: (purchaseId: string) => void;
  onOpenVaultFilter: (filter: 'all' | 'expiring') => void;
  onOpenSettings: () => void;
}

export const DashboardScreen: React.FC<DashboardScreenProps> = ({
  purchases,
  deadlines,
  userName,
  isOnline,
  noticeBannerText,
  remindersEnabled,
  reminderPermissionStatus,
  backupReminder,
  onOpenReminderSetup,
  onOpenBackupSettings,
  onDismissBackupReminder,
  onAddBill,
  onSelectItem,
  onOpenVaultFilter,
  onOpenSettings,
}) => {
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

  const kachaAlerts = purchases.filter((p) => p.pakkaBillStatus === 'kacha_warning');

  const purchaseMap = new Map(purchases.map((p) => [p.id, p]));

  const urgentDeadlines = deadlines
    .filter((d) => d.status === 'active')
    .map((d) => ({ deadline: d, urgency: getDeadlineUrgency(d, today) }))
    .filter((entry) => entry.urgency.daysRemaining <= 45)
    .sort((a, b) => a.urgency.daysRemaining - b.urgency.daysRemaining)
    .slice(0, 3);

  const handleScheduleToCalendar = () => {
    const nextActive = deadlines
      .filter((d) => d.status === 'active')
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
    if (!nextActive) return;

    const p = purchaseMap.get(nextActive.purchaseId);
    const title = p
      ? `BillSafe: ${p.brandName} ${p.productName} — ${nextActive.componentLabel}`
      : `BillSafe: ${nextActive.componentLabel}`;
    const description = p
      ? `Store: ${p.storeName}\nInvoice: ${p.invoiceNumber || 'N/A'}\nOpen BillSafe for Claim Kit & Verified Support.`
      : 'Open BillSafe for Claim Kit & Verified Support.';
    const ics = buildDeadlinesIcs(deadlines, purchaseMap);
    scheduleToDeviceCalendar({
      title,
      description,
      dueDateIso: nextActive.dueDate,
      icsFallbackContent: ics,
    });
  };

  const hasActiveDeadlines = deadlines.some((d) => d.status === 'active');

  return (
    <div className="stagger-list" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Top Header (Dashboard.dc.html) */}
      <div className="row-between">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <BillSafeLogo size={42} />
          <div>
            <div className="lab" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>{userName ? `Hi, ${userName}` : 'Shield Hub'}</span>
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

      {noticeBannerText && noticeBannerText.trim().length > 0 && (
        <GlassCard style={{ background: 'rgba(139, 92, 246, 0.12)', padding: '12px 14px' }}>
          <div style={{ fontSize: 13.5, fontWeight: 600 }}>{noticeBannerText}</div>
        </GlassCard>
      )}

      {/* Hero Glass Card — primary focal point */}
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
        </div>

        <div className="row-wrap" style={{ marginTop: 14 }}>
          <button
            type="button"
            className="pill-btn pill-btn-dark"
            style={{ flex: 1 }}
            onClick={onAddBill}
          >
            + {t('dashboard.addScanBill')}
          </button>
          {hasActiveDeadlines && (
            <button
              type="button"
              className="pill-btn"
              onClick={handleScheduleToCalendar}
            >
              <Calendar size={14} /> Schedule to Calendar
            </button>
          )}
        </div>
      </GlassCard>

      {purchases.length > 0 &&
        remindersEnabled !== false &&
        (!reminderPermissionStatus ||
          reminderPermissionStatus === 'unknown' ||
          reminderPermissionStatus === 'denied') &&
        onOpenReminderSetup && (
          <GlassCard
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '12px 14px',
              background: 'rgba(212, 242, 90, 0.24)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
              <Bell size={18} color="var(--ink-primary)" style={{ flex: 'none' }} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                  Turn on offline warranty alerts
                </div>
                <div className="muted" style={{ fontSize: 12 }}>
                  30, 7 &amp; 1 day expiry warnings before claims lapse.
                </div>
              </div>
            </div>
            <button
              type="button"
              className="pill-btn pill-btn-dark pill-btn-sm"
              style={{ flex: 'none' }}
              onClick={onOpenReminderSetup}
            >
              Turn On Alerts
            </button>
          </GlassCard>
        )}

      {backupReminder?.shouldRemind && (
        <GlassCard
          role="status"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            padding: '12px 14px',
            background: 'rgba(255, 224, 130, 0.34)',
            border: '1px solid rgba(180, 120, 0, 0.28)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: '1 1 200px' }}>
            <HardDriveDownload
              size={18}
              color="var(--ink-primary)"
              style={{ flex: 'none' }}
            />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                {backupReminder.neverBackedUp
                  ? 'Back up your vault — no ZIP or Drive archive yet'
                  : `Backup overdue (${backupReminder.daysSinceLastBackup} days since last archive)`}
              </div>
              <div className="muted" style={{ fontSize: 12 }}>
                Export a ZIP or save a Drive snapshot so receipts stay safe.
              </div>
            </div>
          </div>
          <div className="row-wrap" style={{ gap: 6 }}>
            <button
              type="button"
              className="pill-btn pill-btn-dark pill-btn-sm"
              onClick={() => (onOpenBackupSettings ?? onOpenSettings)()}
            >
              Back Up Now
            </button>
            {onDismissBackupReminder && (
              <button
                type="button"
                className="pill-btn pill-btn-sm"
                onClick={() => onDismissBackupReminder()}
              >
                Dismiss
              </button>
            )}
          </div>
        </GlassCard>
      )}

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
            All active warranties, invoices &amp; service cycles are healthy.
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
                  <div style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
                    <div className="text-truncate" style={{ fontWeight: 700, fontSize: 15 }}>
                      {deadline.componentLabel}
                    </div>
                    <div className="muted text-truncate">
                      {p.brandName} {p.productName} · {formatDisplayDate(deadline.dueDate)}
                    </div>
                  </div>
                  <ChevronRight size={18} color="var(--ink-secondary)" style={{ flex: 'none' }} />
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
                    background: 'var(--tag-lavender)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flex: 'none',
                  }}
                >
                  <FileText size={20} strokeWidth={2.1} color="var(--ink-primary)" />
                </div>
                <div style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
                  <div className="text-truncate" style={{ fontWeight: 700, fontSize: 15 }}>
                    Note: Possible kacha bill
                  </div>
                  <div className="muted text-truncate">
                    {item.productName} · GSTIN / invoice missing
                  </div>
                </div>
                <ChevronRight size={18} color="var(--ink-secondary)" style={{ flex: 'none' }} />
              </button>
            ))}
          </>
        )}
      </GlassCard>
    </div>
  );
};
