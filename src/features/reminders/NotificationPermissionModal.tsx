import React, { useState } from 'react';
import { Bell, Calendar, ShieldCheck, X } from 'lucide-react';
import { db, getOrCreateBackupState } from '../../db/schema';
import { GlassCard, StatusTag } from '../../components';
import {
  requestNotificationPermissionWithFallback,
  triggerCalendarFallbackForDeadlines,
  type LocalNotificationsAdapter,
  type RequestPermissionOutcome,
} from './notificationScheduler';

interface NotificationPermissionModalProps {
  open: boolean;
  leadDays?: number[];
  adapter?: LocalNotificationsAdapter;
  onClose: () => void;
  onCompleted?: (summaryMessage: string, outcome?: RequestPermissionOutcome) => void | Promise<void>;
}

export const NotificationPermissionModal: React.FC<NotificationPermissionModalProps> = ({
  open,
  leadDays = [30, 7, 1],
  adapter,
  onClose,
  onCompleted,
}) => {
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const sortedLeadText =
    leadDays.length > 0
      ? [...leadDays].sort((a, b) => b - a).join(', ')
      : '30, 7, 1';

  const handleAllowNotifications = async () => {
    setBusy(true);
    try {
      const outcome = await requestNotificationPermissionWithFallback({
        database: db,
        adapter,
      });

      const msg = outcome.granted
        ? outcome.scheduledCount > 0
          ? `Notifications enabled — scheduled ${outcome.scheduledCount} offline reminder(s).`
          : 'Notifications enabled — reminders will schedule automatically as deadlines are added.'
        : outcome.fallbackMode === 'none'
          ? 'Notifications declined. Switched to Calendar Reminders mode (add an item with an active warranty to export).'
          : outcome.fallbackMode === 'ics'
            ? 'Notifications declined — exported an .ics Calendar reminder file as a fallback.'
            : 'Notifications declined — opened your device Calendar as a fallback so you do not miss deadlines.';

      await onCompleted?.(msg, outcome);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleUseCalendarFallback = async () => {
    setBusy(true);
    try {
      const [state, purchases, deadlines] = await Promise.all([
        getOrCreateBackupState(db),
        db.purchases.toArray(),
        db.deadlines.toArray(),
      ]);
      const mode = triggerCalendarFallbackForDeadlines(purchases, deadlines);
      await db.reminderBackupState.put({
        ...state,
        reminderPermissionStatus: 'calendar_fallback',
        reminderPermissionExplainedAt: new Date().toISOString(),
      });

      const msg =
        mode === 'none'
          ? 'Calendar Reminders selected. Add a bill with an active warranty to schedule it in your Calendar.'
          : mode === 'ics'
            ? 'Calendar fallback active — downloaded billsafe-deadlines.ics for your calendar app.'
            : 'Calendar fallback active — opened your Calendar to save your next deadline.';

      await onCompleted?.(msg);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleDismiss = async () => {
    const state = await getOrCreateBackupState(db);
    if (!state.reminderPermissionExplainedAt) {
      await db.reminderBackupState.put({
        ...state,
        reminderPermissionExplainedAt: new Date().toISOString(),
      });
    }
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="notif-rationale-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 80,
        background: 'rgba(22, 19, 31, 0.48)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 18,
      }}
    >
      <GlassCard
        variant="hero"
        style={{
          width: '100%',
          maxWidth: 420,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          position: 'relative',
          background: 'rgba(255, 255, 255, 0.94)',
        }}
      >
        <div className="row-between">
          <StatusTag tone="lime">
            <Bell size={12} /> Android 13+ Alert Permission
          </StatusTag>
          <button
            type="button"
            aria-label="Close reminder explanation"
            className="glass icon-circle"
            style={{ width: 34, height: 34 }}
            disabled={busy}
            onClick={handleDismiss}
          >
            <X size={16} />
          </button>
        </div>

        <h2
          id="notif-rationale-title"
          className="h"
          style={{ margin: 0, fontSize: 21, fontWeight: 700, lineHeight: 1.2 }}
        >
          Stay Ahead of Warranty &amp; Service Deadlines
        </h2>

        <p className="muted" style={{ margin: 0, fontSize: 13.5, lineHeight: 1.45 }}>
          BillSafe needs permission to send local notifications so we can warn you before claim
          windows expire and nudge you when consumables or servicing fall due.
        </p>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: '10px 12px',
            borderRadius: 16,
            background: 'rgba(255, 255, 255, 0.78)',
            border: '1px solid var(--border-glass-strong)',
            fontSize: 13,
          }}
        >
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <Bell size={15} style={{ marginTop: 2, flex: 'none' }} color="var(--ink-primary)" />
            <span>
              <strong>Offline Warranty Alerts:</strong> Local reminders {sortedLeadText} day(s)
              before warranty or return expiry.
            </span>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <Calendar size={15} style={{ marginTop: 2, flex: 'none' }} color="var(--ink-primary)" />
            <span>
              <strong>Consumable &amp; AMC Nudges:</strong> Reminders for RO filter refills, AC
              servicing, and renewals.
            </span>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <ShieldCheck size={15} style={{ marginTop: 2, flex: 'none' }} color="var(--ink-primary)" />
            <span>
              <strong>100% On-Device:</strong> Scheduled locally from your vault—no push servers or
              ad tracking. If denied, we fall back to your device Calendar.
            </span>
          </div>
        </div>

        <button
          type="button"
          className="cta-primary"
          disabled={busy}
          onClick={handleAllowNotifications}
        >
          <Bell size={16} /> {busy ? 'Requesting Permission...' : 'Allow Notifications'}
        </button>

        <button
          type="button"
          className="pill-btn"
          disabled={busy}
          onClick={handleUseCalendarFallback}
        >
          <Calendar size={15} /> Use Calendar Reminders Instead
        </button>

        <button
          type="button"
          className="pill-btn pill-btn-sm"
          style={{ alignSelf: 'center', border: 'none', background: 'transparent' }}
          disabled={busy}
          onClick={handleDismiss}
        >
          Not now
        </button>
      </GlassCard>
    </div>
  );
};
