import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { db, getOrCreateBackupState, wipeAllLocalData } from '../src/db/schema';
import type { Deadline, PurchaseRecord } from '../src/db/types';
import {
  APP_REMINDER_BUILD_VERSION,
  REORDER_CHANNEL_ID,
  WARRANTY_CHANNEL_ID,
  classifyDeadlineReminderKind,
  computeScheduledReminderSpecs,
  hashNotificationId,
  normalizeLeadDays,
  requestNotificationPermissionWithFallback,
  rescheduleAllLocalReminders,
  toCapacitorLocalNotification,
  type LocalNotificationsAdapter,
} from '../src/features/reminders/notificationScheduler';
import type { PermissionStatus } from '@capacitor/local-notifications';
import { NotificationPermissionModal } from '../src/features/reminders/NotificationPermissionModal';
import { SettingsBackupScreen } from '../src/features/backup/SettingsBackupScreen';

function makePurchase(overrides: Partial<PurchaseRecord> = {}): PurchaseRecord {
  const now = '2026-06-01T10:00:00.000Z';
  return {
    id: 'pur-1',
    productName: 'RO + UV Water Purifier',
    brandName: 'Kent RO',
    category: 'water_purifier_kitchen',
    storeName: 'Croma',
    normalizedStoreName: 'croma',
    storeType: 'offline',
    purchaseDate: '2026-06-01',
    amountMinor: 16500_00,
    currency: 'INR',
    pakkaBillStatus: 'verified',
    tags: [],
    duplicateFlag: false,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    ...overrides,
  };
}

function makeDeadline(overrides: Partial<Deadline> = {}): Deadline {
  return {
    id: 'dl-1',
    purchaseId: 'pur-1',
    type: 'warranty',
    componentLabel: '1-Year Unit Warranty',
    dueDate: '2026-07-15',
    source: 'preset',
    manuallyOverridden: false,
    status: 'active',
    deletedAt: null,
    ...overrides,
  };
}

function makeMockAdapter(
  overrides: Partial<LocalNotificationsAdapter> = {},
): LocalNotificationsAdapter {
  return {
    checkPermissions: vi.fn(async (): Promise<PermissionStatus> => ({ display: 'granted' })),
    requestPermissions: vi.fn(async (): Promise<PermissionStatus> => ({ display: 'granted' })),
    createChannel: vi.fn(async () => undefined),
    getPending: vi.fn(async () => ({ notifications: [] })),
    cancel: vi.fn(async () => undefined),
    schedule: vi.fn(async (opts: { notifications: Array<{ id: number }> }) => ({
      notifications: opts.notifications.map((n) => ({ id: n.id })),
    })),
    ...overrides,
  };
}

describe('Phase 2: Warranty & Consumable Reminders', () => {
  beforeEach(async () => {
    await db.open();
    await wipeAllLocalData(db);
  });

  it('computes 30, 7, and 1 day warranty notifications and consumable reorder nudges purely from Dexie records', () => {
    const purchase = makePurchase();
    const warranty = makeDeadline({
      id: 'dl-warr',
      type: 'warranty',
      componentLabel: '1-Year Comprehensive Warranty',
      dueDate: '2026-07-15',
    });
    const consumable = makeDeadline({
      id: 'dl-ro',
      type: 'service',
      componentLabel: 'RO Sediment & Carbon Filter Replacement',
      dueDate: '2026-07-10',
      recurrenceMonths: 6,
    });

    const specs = computeScheduledReminderSpecs({
      purchases: [purchase],
      deadlines: [warranty, consumable],
      leadDays: [30, 7, 1],
      todayIst: '2026-06-01',
      now: new Date(2026, 5, 1, 8, 0, 0),
    });

    const warrantySpecs = specs.filter((s) => s.deadlineId === 'dl-warr');
    expect(warrantySpecs.map((s) => s.leadDays)).toEqual([30, 7, 1]);
    expect(warrantySpecs.map((s) => s.triggerDate)).toEqual([
      '2026-06-15',
      '2026-07-08',
      '2026-07-14',
    ]);
    expect(warrantySpecs[0].channelId).toBe(WARRANTY_CHANNEL_ID);
    expect(warrantySpecs[0].title).toContain('Warranty Expiring');

    const reorderSpecs = specs.filter((s) => s.deadlineId === 'dl-ro');
    // Includes 30, 7, 1 plus due-day 0 nudge for consumables/services
    expect(reorderSpecs.map((s) => s.leadDays)).toEqual([30, 7, 1, 0]);
    expect(reorderSpecs[0].channelId).toBe(REORDER_CHANNEL_ID);
    expect(reorderSpecs[0].title).toContain('Reorder / Service Nudge');

    const capacitorPayload = toCapacitorLocalNotification(warrantySpecs[0]);
    expect(capacitorPayload.isExactNotification).toBe(false);
    expect(capacitorPayload.schedule?.allowWhileIdle).toBe(true);
    expect(capacitorPayload.autoCancel).toBe(true);
  });

  it('respects disabled toggles, completed/soft-deleted records, evening same-day trigger, and caps notifications', () => {
    const activePurchase = makePurchase({ id: 'p-active' });
    const deletedPurchase = makePurchase({ id: 'p-del', deletedAt: '2026-06-01T12:00:00Z' });
    const d1 = makeDeadline({ id: 'd-tomorrow', purchaseId: 'p-active', dueDate: '2026-06-02' });
    const d2 = makeDeadline({
      id: 'd-completed',
      purchaseId: 'p-active',
      dueDate: '2026-07-01',
      status: 'completed',
    });
    const d3 = makeDeadline({
      id: 'd-service',
      purchaseId: 'p-active',
      type: 'amc',
      componentLabel: 'Annual AMC Filter',
      dueDate: '2026-07-01',
    });
    const d4 = makeDeadline({
      id: 'd-deleted-dl',
      purchaseId: 'p-active',
      dueDate: '2026-07-02',
      deletedAt: '2026-06-01T12:00:00Z',
    });
    const d5 = makeDeadline({ id: 'd-orphan', purchaseId: 'p-del', dueDate: '2026-07-03' });

    // Master toggle off returns empty
    expect(
      computeScheduledReminderSpecs({
        purchases: [activePurchase],
        deadlines: [d1, d3],
        remindersEnabled: false,
      }),
    ).toEqual([]);

    // Consumable nudges off suppresses AMC/service/renewal; evening 20:00 schedules today's 1-day trigger shortly in future
    const eveningNow = new Date(2026, 5, 1, 20, 0, 0);
    const specs = computeScheduledReminderSpecs({
      purchases: [activePurchase, deletedPurchase],
      deadlines: [d1, d2, d3, d4, d5],
      leadDays: [1],
      includeConsumableNudges: false,
      todayIst: '2026-06-01',
      now: eveningNow,
    });

    expect(specs).toHaveLength(1);
    expect(specs[0].deadlineId).toBe('d-tomorrow');
    expect(specs[0].fireAt.getTime()).toBe(eveningNow.getTime() + 60_000);

    // Utilities & determinism checks
    expect(classifyDeadlineReminderKind(d3)).toBe('consumable_reorder');
    expect(classifyDeadlineReminderKind(d1)).toBe('warranty_expiry');
    expect(normalizeLeadDays([1, 30, 1, -5, 7])).toEqual([30, 7, 1]);
    expect(hashNotificationId('abc:7')).toBe(hashNotificationId('abc:7'));
    expect(hashNotificationId('abc:7')).toBeGreaterThan(0);
  });

  it('cancels stale pending alerts and reschedules new alerts when notification permission is granted', async () => {
    const purchase = makePurchase();
    const deadline = makeDeadline({ dueDate: '2026-07-15' });
    await db.purchases.put(purchase);
    await db.deadlines.put(deadline);

    const adapter = makeMockAdapter({
      getPending: vi.fn(async () => ({ notifications: [{ id: 9991 }, { id: 9992 }] })),
    });

    const outcome = await requestNotificationPermissionWithFallback({
      database: db,
      adapter,
      now: new Date(2026, 5, 1, 8, 0, 0),
      todayIst: '2026-06-01',
    });

    expect(outcome.granted).toBe(true);
    expect(outcome.fallbackTriggered).toBe(false);
    expect(outcome.scheduledCount).toBe(3);
    expect(adapter.cancel).toHaveBeenCalledWith({
      notifications: [{ id: 9991 }, { id: 9992 }],
    });
    expect(adapter.createChannel).toHaveBeenCalledTimes(2);
    expect(adapter.schedule).toHaveBeenCalledTimes(1);

    const state = await getOrCreateBackupState(db);
    expect(state.reminderPermissionStatus).toBe('granted');
    expect(state.lastRescheduledAppVersion).toBe(APP_REMINDER_BUILD_VERSION);
  });

  it('falls back to Calendar insert when Android 13+ POST_NOTIFICATIONS permission is denied', async () => {
    const purchase = makePurchase();
    const deadline = makeDeadline({ dueDate: '2026-07-15' });
    await db.purchases.put(purchase);
    await db.deadlines.put(deadline);

    const calendarEvents: Array<{ title: string; dateIso: string }> = [];
    (window as unknown as { BillSafeNative?: unknown }).BillSafeNative = {
      scheduleCalendarEvent: (title: string, _desc: string, dateIso: string) => {
        calendarEvents.push({ title, dateIso });
        return true;
      },
    };

    const adapter = makeMockAdapter({
      checkPermissions: vi.fn(async (): Promise<PermissionStatus> => ({ display: 'denied' })),
      requestPermissions: vi.fn(async (): Promise<PermissionStatus> => ({ display: 'denied' })),
    });

    try {
      const outcome = await requestNotificationPermissionWithFallback({
        database: db,
        adapter,
        now: new Date(2026, 5, 1, 8, 0, 0),
        todayIst: '2026-06-01',
      });

      expect(outcome.granted).toBe(false);
      expect(outcome.permission).toBe('denied');
      expect(outcome.fallbackTriggered).toBe(true);
      expect(outcome.fallbackMode).toBe('native');
      expect(outcome.scheduledCount).toBe(0);
      expect(adapter.schedule).not.toHaveBeenCalled();

      expect(calendarEvents).toHaveLength(1);
      expect(calendarEvents[0].title).toContain('Kent RO RO + UV Water Purifier');
      expect(calendarEvents[0].dateIso).toBe('2026-07-15');

      const state = await getOrCreateBackupState(db);
      expect(state.reminderPermissionStatus).toBe('calendar_fallback');

      // Reschedule while denied returns permission_required without throwing
      const resched = await rescheduleAllLocalReminders({ database: db, adapter });
      expect(resched.status).toBe('permission_required');
      expect(resched.scheduledCount).toBe(0);
    } finally {
      delete (window as unknown as { BillSafeNative?: unknown }).BillSafeNative;
    }
  });

  it('renders Android 13+ explanation dialog and runs calendar fallback on denial', async () => {
    await db.purchases.put(makePurchase());
    await db.deadlines.put(makeDeadline({ dueDate: '2026-07-15' }));

    const calendarEvents: string[] = [];
    (window as unknown as { BillSafeNative?: unknown }).BillSafeNative = {
      scheduleCalendarEvent: (title: string) => {
        calendarEvents.push(title);
        return true;
      },
    };

    const deniedAdapter = makeMockAdapter({
      requestPermissions: vi.fn(async (): Promise<PermissionStatus> => ({ display: 'denied' })),
    });
    const onClose = vi.fn();
    const onCompleted = vi.fn();

    try {
      render(
        <NotificationPermissionModal
          open
          leadDays={[30, 7, 1]}
          adapter={deniedAdapter}
          onClose={onClose}
          onCompleted={onCompleted}
        />,
      );

      expect(screen.getByText(/Stay Ahead of Warranty & Service Deadlines/i)).toBeTruthy();
      expect(screen.getByText(/Android 13\+ Alert Permission/i)).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: /Allow Notifications/i }));

      await waitFor(() => {
        expect(onCompleted).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
      });

      expect(onCompleted.mock.calls[0][0]).toMatch(/fallback/i);
      expect(calendarEvents).toHaveLength(1);
    } finally {
      delete (window as unknown as { BillSafeNative?: unknown }).BillSafeNative;
    }
  });

  it('lets users toggle reminders, lead times, and open Android battery-saver settings in SettingsBackupScreen', async () => {
    const initialState = await getOrCreateBackupState(db);
    await db.purchases.put(makePurchase());
    await db.deadlines.put(makeDeadline({ dueDate: '2026-07-15' }));

    let batterySettingsOpened = false;
    (window as unknown as { BillSafeNative?: unknown }).BillSafeNative = {
      openBatteryOptimizationSettings: () => {
        batterySettingsOpened = true;
        return true;
      },
    };

    const adapter = makeMockAdapter();
    const onStateChanged = vi.fn();

    try {
      render(
        <SettingsBackupScreen
          backupState={initialState}
          notificationAdapter={adapter}
          onStateChanged={onStateChanged}
        />,
      );

      expect(screen.getByText(/Warranty & Reorder Reminders/i)).toBeTruthy();
      expect(screen.getByText(/Battery-Saver Restriction Notice/i)).toBeTruthy();

      // Open Android battery optimization settings
      fireEvent.click(screen.getByRole('button', { name: /Open Android Battery Settings/i }));
      expect(batterySettingsOpened).toBe(true);
      expect(
        screen.getByText(/Opened Android battery optimization settings/i),
      ).toBeTruthy();

      // Select additional 14d lead time chip
      fireEvent.click(screen.getByRole('button', { name: /14d before/i }));
      await waitFor(async () => {
        const updated = await getOrCreateBackupState(db);
        expect(updated.reminderLeadDays).toEqual([30, 14, 7, 1]);
        expect(onStateChanged).toHaveBeenCalledTimes(1);
      });

      // Toggle consumable reorder nudges off
      const consumableSwitch = screen.getByRole('switch', {
        name: /Enable consumable and service reorder nudges/i,
      }) as HTMLButtonElement;
      await waitFor(() => expect(consumableSwitch.disabled).toBe(false));
      fireEvent.click(consumableSwitch);
      await waitFor(async () => {
        const updated = await getOrCreateBackupState(db);
        expect(updated.consumableNudgesEnabled).toBe(false);
        expect(onStateChanged).toHaveBeenCalledTimes(2);
      });

      // Toggle master reminders switch off
      const masterSwitch = screen.getByRole('switch', {
        name: /Enable local warranty and expiry alerts/i,
      }) as HTMLButtonElement;
      await waitFor(() => expect(masterSwitch.disabled).toBe(false));
      fireEvent.click(masterSwitch);
      await waitFor(async () => {
        const updated = await getOrCreateBackupState(db);
        expect(updated.remindersEnabled).toBe(false);
      });
    } finally {
      delete (window as unknown as { BillSafeNative?: unknown }).BillSafeNative;
    }
  });
});
