import Dexie, { type Table } from 'dexie';
import { createUuid } from '../lib/inr';
import type {
  AttachmentBlob,
  BrandSupport,
  Deadline,
  PurchaseRecord,
  ReminderBackupState,
  RepairHandover,
  ServiceLog,
  SyncMetadata,
  SyncOutboxEntry,
} from './types';

export class BillSafeDB extends Dexie {
  purchases!: Table<PurchaseRecord, string>;
  attachments!: Table<AttachmentBlob, string>;
  deadlines!: Table<Deadline, string>;
  handovers!: Table<RepairHandover, string>;
  serviceLogs!: Table<ServiceLog, string>;
  brandSupport!: Table<BrandSupport, string>;
  reminderBackupState!: Table<ReminderBackupState, string>;
  syncOutbox!: Table<SyncOutboxEntry, string>;

  constructor(name = 'billsafe-india-v5') {
    super(name);

    this.version(1).stores({
      purchases:
        'id, brandId, brandName, category, purchaseDate, pakkaBillStatus, normalizedStoreName, createdAt',
      attachments: 'id, purchaseId, kind, capturedAt',
      deadlines: 'id, purchaseId, type, dueDate, status',
      handovers: 'id, purchaseId, status, dropOffDate, createdAt',
      serviceLogs: 'id, purchaseId, deadlineId, servicedDate',
      brandSupport: 'brandId, displayName, category, *aliases',
      reminderBackupState: 'id',
    });

    // v2 migration adds compound index for duplicate detection & fast status queries
    this.version(2)
      .stores({
        purchases:
          'id, brandId, brandName, category, purchaseDate, pakkaBillStatus, normalizedStoreName, invoiceNumber, createdAt',
        attachments: 'id, purchaseId, kind, capturedAt',
        deadlines: 'id, purchaseId, type, dueDate, status, [purchaseId+status]',
        handovers: 'id, purchaseId, status, dropOffDate, createdAt',
        serviceLogs: 'id, purchaseId, deadlineId, servicedDate',
        brandSupport: 'brandId, displayName, category, *aliases',
        reminderBackupState: 'id',
      })
      .upgrade(async (tx) => {
        await tx
          .table('purchases')
          .toCollection()
          .modify((record: PurchaseRecord) => {
            if (!record.currency) {
              record.currency = 'INR';
            }
            if (!Array.isArray(record.tags)) {
              record.tags = [];
            }
          });
      });

    // v3 migration adds universal sync metadata (userId, deviceId, createdAt, updatedAt,
    // deletedAt, version, serverUpdatedAt) and syncOutbox queue for offline-first sync.
    this.version(3)
      .stores({
        purchases:
          'id, brandId, brandName, category, purchaseDate, pakkaBillStatus, normalizedStoreName, invoiceNumber, createdAt, updatedAt, deletedAt',
        attachments: 'id, purchaseId, kind, capturedAt, updatedAt, deletedAt',
        deadlines: 'id, purchaseId, type, dueDate, status, [purchaseId+status], updatedAt, deletedAt',
        handovers: 'id, purchaseId, status, dropOffDate, createdAt, updatedAt, deletedAt',
        serviceLogs: 'id, purchaseId, deadlineId, servicedDate, updatedAt, deletedAt',
        brandSupport: 'brandId, displayName, category, *aliases',
        reminderBackupState: 'id',
        syncOutbox: 'id, table, recordId, updatedAt, nextRetryAt, status',
      })
      .upgrade(async (tx) => {
        const now = new Date().toISOString();
        const stateTable = tx.table('reminderBackupState');
        const state = (await stateTable.get('singleton')) as ReminderBackupState | undefined;
        const deviceId = state?.deviceId || createUuid();
        if (state && !state.deviceId) {
          await stateTable.put({ ...state, deviceId });
        }

        const backfill = (record: SyncMetadata, fallbackTime: string) => {
          if (!record.deviceId) record.deviceId = deviceId;
          if (!record.createdAt) record.createdAt = fallbackTime;
          if (!record.updatedAt) record.updatedAt = record.createdAt || fallbackTime;
          if (record.deletedAt === undefined) record.deletedAt = null;
          if (typeof record.version !== 'number' || record.version < 1) record.version = 1;
        };

        await tx
          .table('purchases')
          .toCollection()
          .modify((record: PurchaseRecord) => {
            backfill(record, record.createdAt || now);
          });
        await tx
          .table('attachments')
          .toCollection()
          .modify((record: AttachmentBlob) => {
            backfill(record, record.capturedAt || now);
          });
        await tx
          .table('deadlines')
          .toCollection()
          .modify((record: Deadline) => {
            backfill(record, now);
          });
        await tx
          .table('handovers')
          .toCollection()
          .modify((record: RepairHandover) => {
            backfill(record, record.createdAt || now);
          });
        await tx
          .table('serviceLogs')
          .toCollection()
          .modify((record: ServiceLog) => {
            backfill(record, now);
          });
      });
  }
}

export const db = new BillSafeDB();

export function createForwardingEmail(): string {
  const randomPart = Math.random().toString(36).slice(2, 8);
  return `vault-${randomPart}@billsafe.in`;
}

export async function getOrCreateBackupState(database: BillSafeDB = db): Promise<ReminderBackupState> {
  const existing = await database.reminderBackupState.get('singleton');
  if (existing) {
    const needsDefaults =
      !existing.deviceId ||
      existing.remindersEnabled === undefined ||
      !Array.isArray(existing.reminderLeadDays) ||
      existing.consumableNudgesEnabled === undefined ||
      existing.appLockEnabled === undefined ||
      existing.appLockMode === undefined ||
      existing.appLockTimeoutSeconds === undefined ||
      existing.keepOriginalImages === undefined ||
      existing.crashReportingEnabled === undefined;
    if (needsDefaults) {
      const updated: ReminderBackupState = {
        ...existing,
        deviceId: existing.deviceId || createUuid(),
        remindersEnabled: existing.remindersEnabled ?? true,
        reminderLeadDays:
          Array.isArray(existing.reminderLeadDays) && existing.reminderLeadDays.length > 0
            ? existing.reminderLeadDays
            : [30, 7, 1],
        consumableNudgesEnabled: existing.consumableNudgesEnabled ?? true,
        reminderPermissionStatus: existing.reminderPermissionStatus ?? 'unknown',
        appLockEnabled: existing.appLockEnabled ?? false,
        appLockMode: existing.appLockMode ?? 'pin',
        appLockTimeoutSeconds: existing.appLockTimeoutSeconds ?? 60,
        keepOriginalImages: existing.keepOriginalImages ?? false,
        crashReportingEnabled: existing.crashReportingEnabled ?? false,
      };
      await database.reminderBackupState.put(updated);
      return updated;
    }
    return existing;
  }
  const fresh: ReminderBackupState = {
    id: 'singleton',
    deviceId: createUuid(),
    driveConnected: false,
    forwardingEmail: createForwardingEmail(),
    onboardingCompleted: true,
    remindersEnabled: true,
    reminderLeadDays: [30, 7, 1],
    consumableNudgesEnabled: true,
    reminderPermissionStatus: 'unknown',
    appLockEnabled: false,
    appLockMode: 'pin',
    appLockTimeoutSeconds: 60,
    keepOriginalImages: false,
    crashReportingEnabled: false,
  };
  await database.reminderBackupState.put(fresh);
  return fresh;
}

export async function getOrCreateDeviceId(database: BillSafeDB = db): Promise<string> {
  const state = await getOrCreateBackupState(database);
  return state.deviceId!;
}

export async function wipeAllLocalData(database: BillSafeDB = db): Promise<void> {
  await database.transaction(
    'rw',
    [
      database.purchases,
      database.attachments,
      database.deadlines,
      database.handovers,
      database.serviceLogs,
      database.reminderBackupState,
      database.syncOutbox,
    ],
    async () => {
      await database.purchases.clear();
      await database.attachments.clear();
      await database.deadlines.clear();
      await database.handovers.clear();
      await database.serviceLogs.clear();
      await database.reminderBackupState.clear();
      await database.syncOutbox.clear();
    },
  );
}
