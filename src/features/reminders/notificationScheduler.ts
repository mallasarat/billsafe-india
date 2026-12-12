import { Capacitor } from '@capacitor/core';
import {
  LocalNotifications,
  type Channel,
  type LocalNotificationSchema,
  type PermissionStatus,
} from '@capacitor/local-notifications';
import { db, getOrCreateBackupState, type BillSafeDB } from '../../db/schema';
import type { Deadline, PurchaseRecord } from '../../db/types';
import { addDays, daysBetween, todayIstDateString } from '../../lib/date';
import { scheduleToDeviceCalendar } from '../../lib/download';
import { buildDeadlinesIcs } from './icsExporter';

export const APP_REMINDER_BUILD_VERSION = '1.0.0-p2';
export const DEFAULT_REMINDER_LEAD_DAYS = [30, 7, 1] as const;
export const AVAILABLE_LEAD_DAY_OPTIONS = [30, 14, 7, 3, 1] as const;
export const MAX_CONCURRENT_LOCAL_NOTIFICATIONS = 48;

export const WARRANTY_CHANNEL_ID = 'billsafe-warranty';
export const REORDER_CHANNEL_ID = 'billsafe-reorder';

export type ReminderNotificationKind = 'warranty_expiry' | 'consumable_reorder';

export interface ScheduledReminderSpec {
  id: number;
  deadlineId: string;
  purchaseId: string;
  kind: ReminderNotificationKind;
  leadDays: number;
  dueDate: string;
  triggerDate: string;
  fireAt: Date;
  title: string;
  body: string;
  channelId: string;
  extra: {
    purchaseId: string;
    deadlineId: string;
    kind: ReminderNotificationKind;
  };
}

export interface LocalNotificationsAdapter {
  checkPermissions: () => Promise<PermissionStatus>;
  requestPermissions: () => Promise<PermissionStatus>;
  createChannel?: (channel: Channel) => Promise<void>;
  getPending: () => Promise<{ notifications: Array<{ id: number }> }>;
  cancel: (options: { notifications: Array<{ id: number }> }) => Promise<void>;
  schedule: (options: { notifications: LocalNotificationSchema[] }) => Promise<{
    notifications: Array<{ id: number }>;
  }>;
}

export type PermissionCheckResult = 'granted' | 'denied' | 'prompt' | 'unavailable';

export interface RescheduleResult {
  status: 'scheduled' | 'disabled' | 'permission_required' | 'unavailable';
  scheduledCount: number;
  specs: ScheduledReminderSpec[];
}

export interface RequestPermissionOutcome {
  granted: boolean;
  permission: PermissionCheckResult;
  fallbackTriggered: boolean;
  fallbackMode?: 'native' | 'web' | 'ics' | 'none';
  scheduledCount: number;
}

/**
 * Deterministic positive 31-bit integer ID suitable for Android NotificationManager.
 */
export function hashNotificationId(key: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const positive = hash & 0x7fffffff;
  return positive === 0 ? 1 : positive;
}

export function classifyDeadlineReminderKind(deadline: Deadline): ReminderNotificationKind {
  if (deadline.type === 'amc' || deadline.type === 'service' || deadline.type === 'renewal') {
    return 'consumable_reorder';
  }
  return 'warranty_expiry';
}

export function normalizeLeadDays(leadDays?: number[]): number[] {
  const source = Array.isArray(leadDays) && leadDays.length > 0 ? leadDays : DEFAULT_REMINDER_LEAD_DAYS;
  const cleaned = Array.from(
    new Set(
      source
        .map((n) => Math.round(Number(n)))
        .filter((n) => Number.isFinite(n) && n >= 0 && n <= 365),
    ),
  ).sort((a, b) => b - a);
  return cleaned.length > 0 ? cleaned : [...DEFAULT_REMINDER_LEAD_DAYS];
}

function buildReminderCopy(
  purchase: PurchaseRecord | undefined,
  deadline: Deadline,
  kind: ReminderNotificationKind,
  leadDays: number,
): { title: string; body: string } {
  const itemLabel = purchase ? `${purchase.brandName} ${purchase.productName}` : deadline.componentLabel;
  const whenText =
    leadDays === 0 ? 'today' : leadDays === 1 ? 'tomorrow' : `in ${leadDays} days`;

  if (kind === 'consumable_reorder') {
    return {
      title: `Reorder / Service Nudge: ${itemLabel}`,
      body: `${deadline.componentLabel} is due ${whenText} (${deadline.dueDate}). Tap to log service or schedule a refill.`,
    };
  }

  return {
    title: `Warranty Expiring ${whenText}: ${itemLabel}`,
    body: `${deadline.componentLabel} ends on ${deadline.dueDate}. Open BillSafe for your Pakka Bill & 1-Tap Claim Kit.`,
  };
}

function resolveTriggerTimestamp(
  triggerDate: string,
  dueDate: string,
  todayIst: string,
  now: Date,
  reminderHourLocal: number,
): Date | null {
  if (daysBetween(todayIst, dueDate) < 0) {
    return null;
  }
  if (daysBetween(todayIst, triggerDate) < 0) {
    return null;
  }

  const [y, m, d] = triggerDate.split('-').map(Number);
  const candidate = new Date(y, m - 1, d, reminderHourLocal, 0, 0, 0);
  if (candidate.getTime() > now.getTime()) {
    return candidate;
  }

  // If the reminder trigger falls on today after reminderHourLocal (e.g., user added an item
  // in the evening whose deadline is tomorrow), schedule shortly in the future instead of dropping it.
  if (triggerDate === todayIst) {
    return new Date(now.getTime() + 60_000);
  }
  return null;
}

/**
 * Pure scheduler computing warranty expiry alerts (e.g. 30, 7, 1 days before)
 * and consumable/service reorder nudges strictly from Dexie data.
 */
export function computeScheduledReminderSpecs(input: {
  purchases: PurchaseRecord[];
  deadlines: Deadline[];
  leadDays?: number[];
  remindersEnabled?: boolean;
  includeWarrantyExpiry?: boolean;
  includeConsumableNudges?: boolean;
  now?: Date;
  todayIst?: string;
  reminderHourLocal?: number;
  maxNotifications?: number;
}): ScheduledReminderSpec[] {
  if (input.remindersEnabled === false) {
    return [];
  }

  const now = input.now ?? new Date();
  const todayIst = input.todayIst ?? todayIstDateString(now);
  const reminderHourLocal = input.reminderHourLocal ?? 9;
  const maxNotifications = input.maxNotifications ?? MAX_CONCURRENT_LOCAL_NOTIFICATIONS;
  const includeWarrantyExpiry = input.includeWarrantyExpiry !== false;
  const includeConsumableNudges = input.includeConsumableNudges !== false;

  const activePurchases = input.purchases.filter((p) => !p.deletedAt);
  const purchaseMap = new Map(activePurchases.map((p) => [p.id, p]));
  const leadDaysList = normalizeLeadDays(input.leadDays);

  const specs: ScheduledReminderSpec[] = [];
  const seenKeys = new Set<string>();

  for (const deadline of input.deadlines) {
    if (deadline.deletedAt || deadline.status === 'completed') {
      continue;
    }
    const purchase = purchaseMap.get(deadline.purchaseId);
    if (!purchase) {
      continue;
    }

    const kind = classifyDeadlineReminderKind(deadline);
    if (kind === 'warranty_expiry' && !includeWarrantyExpiry) continue;
    if (kind === 'consumable_reorder' && !includeConsumableNudges) continue;

    // For consumables/service cycles, ensure we also nudge on due day (0) or 7d if user chose narrow leads
    const effectiveLeads =
      kind === 'consumable_reorder' && !leadDaysList.includes(0)
        ? [...leadDaysList, 0]
        : leadDaysList;

    for (const lead of effectiveLeads) {
      const triggerDate = addDays(deadline.dueDate, -lead);
      const fireAt = resolveTriggerTimestamp(
        triggerDate,
        deadline.dueDate,
        todayIst,
        now,
        reminderHourLocal,
      );
      if (!fireAt) continue;

      const dedupeKey = `${deadline.id}:${lead}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const copy = buildReminderCopy(purchase, deadline, kind, lead);
      specs.push({
        id: hashNotificationId(dedupeKey),
        deadlineId: deadline.id,
        purchaseId: purchase.id,
        kind,
        leadDays: lead,
        dueDate: deadline.dueDate,
        triggerDate,
        fireAt,
        title: copy.title,
        body: copy.body,
        channelId: kind === 'consumable_reorder' ? REORDER_CHANNEL_ID : WARRANTY_CHANNEL_ID,
        extra: {
          purchaseId: purchase.id,
          deadlineId: deadline.id,
          kind,
        },
      });
    }
  }

  specs.sort((a, b) => a.fireAt.getTime() - b.fireAt.getTime() || a.id - b.id);
  return specs.slice(0, maxNotifications);
}

export function toCapacitorLocalNotification(spec: ScheduledReminderSpec): LocalNotificationSchema {
  return {
    id: spec.id,
    title: spec.title,
    body: spec.body,
    channelId: spec.channelId,
    autoCancel: true,
    isExactNotification: false,
    schedule: {
      at: spec.fireAt,
      allowWhileIdle: true,
    },
    extra: spec.extra,
  };
}

export async function ensureNotificationChannels(
  adapter: LocalNotificationsAdapter = LocalNotifications,
): Promise<void> {
  if (typeof adapter.createChannel !== 'function') return;
  try {
    await adapter.createChannel({
      id: WARRANTY_CHANNEL_ID,
      name: 'Warranty & Claim Deadlines',
      description: 'Offline alerts before warranty and return windows expire.',
      importance: 4,
      vibration: true,
    });
    await adapter.createChannel({
      id: REORDER_CHANNEL_ID,
      name: 'Consumable & Service Nudges',
      description: 'Reminders for RO filter replacement, AC servicing, and renewals.',
      importance: 3,
      vibration: true,
    });
  } catch {
    // Channel creation is Android-only; ignore cleanly on Web
  }
}

export async function checkNotificationPermissionState(
  adapter: LocalNotificationsAdapter = LocalNotifications,
): Promise<PermissionCheckResult> {
  try {
    const res = await adapter.checkPermissions();
    if (res.display === 'granted') return 'granted';
    if (res.display === 'denied') return 'denied';
    return 'prompt';
  } catch {
    return 'unavailable';
  }
}

export function triggerCalendarFallbackForDeadlines(
  purchases: PurchaseRecord[],
  deadlines: Deadline[],
): 'native' | 'web' | 'ics' | 'none' {
  const activePurchases = purchases.filter((p) => !p.deletedAt);
  const purchaseMap = new Map(activePurchases.map((p) => [p.id, p]));
  const activeDeadlines = deadlines
    .filter((d) => !d.deletedAt && d.status === 'active')
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  const nextActive = activeDeadlines[0];
  if (!nextActive) {
    return 'none';
  }

  const p = purchaseMap.get(nextActive.purchaseId);
  const title = p
    ? `BillSafe: ${p.brandName} ${p.productName} — ${nextActive.componentLabel}`
    : `BillSafe: ${nextActive.componentLabel}`;
  const description = p
    ? `Store: ${p.storeName}\nInvoice: ${p.invoiceNumber || 'N/A'}\nOpen BillSafe for Claim Kit & Verified Support.`
    : 'Open BillSafe for Claim Kit & Verified Support.';
  const ics = buildDeadlinesIcs(activeDeadlines, purchaseMap);

  return scheduleToDeviceCalendar({
    title,
    description,
    dueDateIso: nextActive.dueDate,
    icsFallbackContent: ics,
  });
}

function canUsePluginScheduling(hasCustomAdapter: boolean): boolean {
  if (hasCustomAdapter) return true;
  if (Capacitor.isNativePlatform()) return true;
  return typeof window !== 'undefined' && 'Notification' in window;
}

/**
 * Recomputes all warranty & consumable notifications from Dexie and updates
 * `@capacitor/local-notifications`. Runs after add, edit, delete, sync, and app update.
 */
export async function rescheduleAllLocalReminders(options?: {
  database?: BillSafeDB;
  adapter?: LocalNotificationsAdapter;
  now?: Date;
  todayIst?: string;
}): Promise<RescheduleResult> {
  const database = options?.database ?? db;
  const adapter = options?.adapter ?? LocalNotifications;
  const hasCustomAdapter = Boolean(options?.adapter);

  const [state, purchases, deadlines] = await Promise.all([
    getOrCreateBackupState(database),
    database.purchases.toArray(),
    database.deadlines.toArray(),
  ]);

  const now = options?.now ?? new Date();
  const todayIst = options?.todayIst ?? todayIstDateString(now);

  // Cancel any stale pending local notifications first
  try {
    const pending = await adapter.getPending();
    if (pending.notifications.length > 0) {
      await adapter.cancel({
        notifications: pending.notifications.map((n) => ({ id: n.id })),
      });
    }
  } catch {
    // Ignore when plugin is unavailable in headless environments
  }

  if (state.remindersEnabled === false) {
    await database.reminderBackupState.put({
      ...state,
      lastRescheduledAt: now.toISOString(),
      lastRescheduledAppVersion: APP_REMINDER_BUILD_VERSION,
    });
    return { status: 'disabled', scheduledCount: 0, specs: [] };
  }

  const perm = await checkNotificationPermissionState(adapter);
  if (perm === 'unavailable' || !canUsePluginScheduling(hasCustomAdapter)) {
    return { status: 'unavailable', scheduledCount: 0, specs: [] };
  }

  if (perm !== 'granted') {
    if (perm === 'denied' && state.reminderPermissionStatus === 'granted') {
      await database.reminderBackupState.put({
        ...state,
        reminderPermissionStatus: 'denied',
      });
    }
    return { status: 'permission_required', scheduledCount: 0, specs: [] };
  }

  const specs = computeScheduledReminderSpecs({
    purchases,
    deadlines,
    leadDays: state.reminderLeadDays,
    remindersEnabled: state.remindersEnabled,
    includeConsumableNudges: state.consumableNudgesEnabled !== false,
    now,
    todayIst,
  });

  // In non-native Web browsers, JS `setTimeout` overflows above 24.8 days and triggers immediately.
  // Only schedule far-future alarms directly when running on native Capacitor or a test adapter;
  // in browsers limit to <= 21 days so timers never fire prematurely.
  const specsToSchedule =
    hasCustomAdapter || Capacitor.isNativePlatform()
      ? specs
      : specs.filter((s) => s.fireAt.getTime() - now.getTime() <= 21 * 86_400_000);

  await ensureNotificationChannels(adapter);

  if (specsToSchedule.length > 0) {
    await adapter.schedule({
      notifications: specsToSchedule.map(toCapacitorLocalNotification),
    });
  }

  await database.reminderBackupState.put({
    ...state,
    reminderPermissionStatus: 'granted',
    lastRescheduledAt: now.toISOString(),
    lastRescheduledAppVersion: APP_REMINDER_BUILD_VERSION,
  });

  return {
    status: 'scheduled',
    scheduledCount: specsToSchedule.length,
    specs: specsToSchedule,
  };
}

/**
 * Requests Android 13+ POST_NOTIFICATIONS / Notification permission after showing the
 * in-app explanation screen. Falls back to inserting the next deadline into the
 * device Calendar if the user denies notification permission.
 */
export async function requestNotificationPermissionWithFallback(options?: {
  database?: BillSafeDB;
  adapter?: LocalNotificationsAdapter;
  now?: Date;
  todayIst?: string;
}): Promise<RequestPermissionOutcome> {
  const database = options?.database ?? db;
  const adapter = options?.adapter ?? LocalNotifications;
  const now = options?.now ?? new Date();

  let permission: PermissionCheckResult = 'unavailable';
  try {
    const res = await adapter.requestPermissions();
    permission =
      res.display === 'granted' ? 'granted' : res.display === 'denied' ? 'denied' : 'prompt';
  } catch {
    permission = 'unavailable';
  }

  const [state, purchases, deadlines] = await Promise.all([
    getOrCreateBackupState(database),
    database.purchases.toArray(),
    database.deadlines.toArray(),
  ]);

  if (permission === 'granted') {
    await database.reminderBackupState.put({
      ...state,
      remindersEnabled: true,
      reminderPermissionStatus: 'granted',
      reminderPermissionExplainedAt: now.toISOString(),
    });
    const res = await rescheduleAllLocalReminders({
      database,
      adapter,
      now,
      todayIst: options?.todayIst,
    });
    return {
      granted: true,
      permission,
      fallbackTriggered: false,
      scheduledCount: res.scheduledCount,
    };
  }

  const fallbackMode = triggerCalendarFallbackForDeadlines(purchases, deadlines);
  await database.reminderBackupState.put({
    ...state,
    reminderPermissionStatus: permission === 'denied' ? 'calendar_fallback' : 'denied',
    reminderPermissionExplainedAt: now.toISOString(),
  });

  return {
    granted: false,
    permission,
    fallbackTriggered: true,
    fallbackMode,
    scheduledCount: 0,
  };
}
