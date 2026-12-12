import { db, getOrCreateBackupState, type BillSafeDB } from '../../db/schema';
import type { PurchaseRecord, ReminderBackupState } from '../../db/types';

export const BACKUP_REMINDER_INTERVAL_DAYS = 14;
const MS_PER_DAY = 86_400_000;
const DISMISS_SNOOZE_MS = MS_PER_DAY;

export interface StorageManagerAdapter {
  persisted?: () => Promise<boolean>;
  persist?: () => Promise<boolean>;
  estimate?: () => Promise<{ usage?: number; quota?: number }>;
}

export interface StorageStatusSnapshot {
  supported: boolean;
  persisted: boolean;
  usageBytes?: number;
  quotaBytes?: number;
  checkedAt: string;
}

export interface BackupReminderStatus {
  shouldRemind: boolean;
  daysSinceLastBackup: number | null;
  lastBackupAt: string | null;
  neverBackedUp: boolean;
}

function getDefaultStorageAdapter(): StorageManagerAdapter | undefined {
  if (typeof navigator === 'undefined') return undefined;
  return navigator.storage;
}

export async function inspectStorageStatus(
  storageAdapter: StorageManagerAdapter | undefined = getDefaultStorageAdapter(),
  now: Date = new Date(),
): Promise<StorageStatusSnapshot> {
  const checkedAt = now.toISOString();
  if (!storageAdapter || typeof storageAdapter.persisted !== 'function') {
    return {
      supported: false,
      persisted: false,
      checkedAt,
    };
  }

  let persisted = false;
  try {
    persisted = Boolean(await storageAdapter.persisted());
  } catch {
    persisted = false;
  }

  let usageBytes: number | undefined;
  let quotaBytes: number | undefined;
  if (typeof storageAdapter.estimate === 'function') {
    try {
      const est = await storageAdapter.estimate();
      if (typeof est.usage === 'number') usageBytes = est.usage;
      if (typeof est.quota === 'number') quotaBytes = est.quota;
    } catch {
      // Ignore storage estimate failures on restricted browsers
    }
  }

  return {
    supported: true,
    persisted,
    usageBytes,
    quotaBytes,
    checkedAt,
  };
}

/**
 * Requests `navigator.storage.persist()` on first run and after login so IndexedDB
 * is protected from automatic browser eviction, and saves status in Dexie.
 */
export async function requestPersistentStorage(options?: {
  database?: BillSafeDB;
  storageAdapter?: StorageManagerAdapter;
  now?: Date;
}): Promise<StorageStatusSnapshot> {
  const database = options?.database ?? db;
  const storageAdapter = options?.storageAdapter ?? getDefaultStorageAdapter();
  const now = options?.now ?? new Date();
  const checkedAt = now.toISOString();

  if (!storageAdapter || typeof storageAdapter.persist !== 'function') {
    const state = await getOrCreateBackupState(database);
    await database.reminderBackupState.put({
      ...state,
      storagePersisted: false,
      storageCheckedAt: checkedAt,
    });
    return {
      supported: false,
      persisted: false,
      checkedAt,
    };
  }

  let persisted = false;
  try {
    if (typeof storageAdapter.persisted === 'function') {
      persisted = Boolean(await storageAdapter.persisted());
    }
    if (!persisted) {
      persisted = Boolean(await storageAdapter.persist());
    }
  } catch {
    persisted = false;
  }

  let usageBytes: number | undefined;
  let quotaBytes: number | undefined;
  if (typeof storageAdapter.estimate === 'function') {
    try {
      const est = await storageAdapter.estimate();
      if (typeof est.usage === 'number') usageBytes = est.usage;
      if (typeof est.quota === 'number') quotaBytes = est.quota;
    } catch {
      // Ignore estimate errors
    }
  }

  const state = await getOrCreateBackupState(database);
  await database.reminderBackupState.put({
    ...state,
    storagePersisted: persisted,
    storageCheckedAt: checkedAt,
  });

  return {
    supported: true,
    persisted,
    usageBytes,
    quotaBytes,
    checkedAt,
  };
}

function parseTimestampMs(iso?: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function getOldestPurchaseCreatedAt(purchases: PurchaseRecord[]): string | undefined {
  let oldestIso: string | undefined;
  let oldestMs = Infinity;
  for (const p of purchases) {
    if (p.deletedAt) continue;
    const ms = parseTimestampMs(p.createdAt);
    if (ms !== null && ms < oldestMs) {
      oldestMs = ms;
      oldestIso = p.createdAt;
    }
  }
  return oldestIso;
}

/**
 * Pure check determining whether to show a non-blocking backup reminder banner
 * when there has been no ZIP or Google Drive backup for 14+ days.
 */
export function computeBackupReminderStatus(input: {
  backupState: ReminderBackupState;
  purchaseCount: number;
  oldestPurchaseCreatedAt?: string;
  now?: Date;
  intervalDays?: number;
}): BackupReminderStatus {
  if (input.purchaseCount <= 0) {
    return {
      shouldRemind: false,
      daysSinceLastBackup: null,
      lastBackupAt: null,
      neverBackedUp: false,
    };
  }

  const nowMs = (input.now ?? new Date()).getTime();
  const intervalDays = input.intervalDays ?? BACKUP_REMINDER_INTERVAL_DAYS;
  const zipMs = parseTimestampMs(input.backupState.lastZipExportAt);
  const driveMs = parseTimestampMs(input.backupState.lastDriveSyncAt);

  let latestMs: number | null = null;
  let lastBackupAt: string | null = null;
  if (zipMs !== null && (driveMs === null || zipMs >= driveMs)) {
    latestMs = zipMs;
    lastBackupAt = input.backupState.lastZipExportAt ?? null;
  } else if (driveMs !== null) {
    latestMs = driveMs;
    lastBackupAt = input.backupState.lastDriveSyncAt ?? null;
  }

  const dismissedMs = parseTimestampMs(input.backupState.backupReminderDismissedAt);
  const recentlyDismissed =
    dismissedMs !== null &&
    nowMs - dismissedMs < DISMISS_SNOOZE_MS &&
    (latestMs === null || dismissedMs > latestMs);

  if (latestMs !== null) {
    const daysSince = Math.max(0, Math.floor((nowMs - latestMs) / MS_PER_DAY));
    return {
      shouldRemind: daysSince >= intervalDays && !recentlyDismissed,
      daysSinceLastBackup: daysSince,
      lastBackupAt,
      neverBackedUp: false,
    };
  }

  const baselineIso = input.oldestPurchaseCreatedAt || input.backupState.loggedInAt;
  const baselineMs = parseTimestampMs(baselineIso);
  if (baselineMs !== null) {
    const daysSince = Math.max(0, Math.floor((nowMs - baselineMs) / MS_PER_DAY));
    return {
      shouldRemind: daysSince >= intervalDays && !recentlyDismissed,
      daysSinceLastBackup: daysSince,
      lastBackupAt: null,
      neverBackedUp: true,
    };
  }

  return {
    shouldRemind: !recentlyDismissed,
    daysSinceLastBackup: null,
    lastBackupAt: null,
    neverBackedUp: true,
  };
}

export async function dismissBackupReminderForNow(
  database: BillSafeDB = db,
  now: Date = new Date(),
): Promise<void> {
  const state = await getOrCreateBackupState(database);
  await database.reminderBackupState.put({
    ...state,
    backupReminderDismissedAt: now.toISOString(),
  });
}
