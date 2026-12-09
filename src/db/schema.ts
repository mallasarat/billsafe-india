import Dexie, { type Table } from 'dexie';
import type {
  AttachmentBlob,
  BrandSupport,
  Deadline,
  PurchaseRecord,
  ReminderBackupState,
  RepairHandover,
  ServiceLog,
} from './types';

export class BillSafeDB extends Dexie {
  purchases!: Table<PurchaseRecord, string>;
  attachments!: Table<AttachmentBlob, string>;
  deadlines!: Table<Deadline, string>;
  handovers!: Table<RepairHandover, string>;
  serviceLogs!: Table<ServiceLog, string>;
  brandSupport!: Table<BrandSupport, string>;
  reminderBackupState!: Table<ReminderBackupState, string>;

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
  }
}

export const db = new BillSafeDB();

export function createForwardingEmail(): string {
  const randomPart = Math.random().toString(36).slice(2, 8);
  return `vault-${randomPart}@billsafe.in`;
}

export async function getOrCreateBackupState(database: BillSafeDB = db): Promise<ReminderBackupState> {
  const existing = await database.reminderBackupState.get('singleton');
  if (existing) return existing;
  const fresh: ReminderBackupState = {
    id: 'singleton',
    driveConnected: false,
    forwardingEmail: createForwardingEmail(),
    onboardingCompleted: false,
  };
  await database.reminderBackupState.put(fresh);
  return fresh;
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
    ],
    async () => {
      await database.purchases.clear();
      await database.attachments.clear();
      await database.deadlines.clear();
      await database.handovers.clear();
      await database.serviceLogs.clear();
      await database.reminderBackupState.clear();
    },
  );
}
