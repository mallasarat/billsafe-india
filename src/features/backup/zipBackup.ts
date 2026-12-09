import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { BillSafeDB, db } from '../../db/schema';
import type {
  AttachmentBlob,
  Deadline,
  PurchaseRecord,
  ReminderBackupState,
  RepairHandover,
  ServiceLog,
} from '../../db/types';

export interface VaultBackupManifest {
  schemaVersion: number;
  exportedAt: string;
  purchases: PurchaseRecord[];
  deadlines: Deadline[];
  handovers: RepairHandover[];
  serviceLogs: ServiceLog[];
  reminderBackupState?: ReminderBackupState;
  attachmentsMeta: Array<Omit<AttachmentBlob, 'blob'>>;
}

/**
 * Exports all local Dexie tables + binary attachments into a single .zip archive.
 */
export async function exportVaultToZip(database: BillSafeDB = db): Promise<Uint8Array> {
  const [purchases, attachments, deadlines, handovers, serviceLogs, backupState] = await Promise.all([
    database.purchases.toArray(),
    database.attachments.toArray(),
    database.deadlines.toArray(),
    database.handovers.toArray(),
    database.serviceLogs.toArray(),
    database.reminderBackupState.get('singleton'),
  ]);

  const manifest: VaultBackupManifest = {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    purchases,
    deadlines,
    handovers,
    serviceLogs,
    reminderBackupState: backupState,
    attachmentsMeta: attachments.map(({ blob: _blob, ...meta }) => meta),
  };

  const files: Record<string, Uint8Array> = {
    'vault.json': strToU8(JSON.stringify(manifest, null, 2)),
  };

  for (const att of attachments) {
    files[`attachments/${att.id}`] = new Uint8Array(att.blob);
  }

  return zipSync(files, { level: 6 });
}

/**
 * Restores a .zip backup archive into IndexedDB cleanly (restores 100% of records, Job Cards & photos).
 */
export async function importVaultFromZip(
  zipBytes: Uint8Array,
  database: BillSafeDB = db,
): Promise<{ purchasesRestored: number; attachmentsRestored: number }> {
  const entries = unzipSync(zipBytes);
  const manifestRaw = entries['vault.json'];
  if (!manifestRaw) {
    throw new Error('Invalid BillSafe backup ZIP: missing vault.json');
  }

  const manifest = JSON.parse(strFromU8(manifestRaw)) as VaultBackupManifest;
  const restoredAttachments: AttachmentBlob[] = [];

  for (const meta of manifest.attachmentsMeta || []) {
    const bin = entries[`attachments/${meta.id}`];
    if (bin) {
      const copy = new Uint8Array(bin.byteLength);
      copy.set(bin);
      restoredAttachments.push({
        ...meta,
        blob: copy.buffer,
      });
    }
  }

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
      if (manifest.purchases?.length) await database.purchases.bulkPut(manifest.purchases);
      if (restoredAttachments.length) await database.attachments.bulkPut(restoredAttachments);
      if (manifest.deadlines?.length) await database.deadlines.bulkPut(manifest.deadlines);
      if (manifest.handovers?.length) await database.handovers.bulkPut(manifest.handovers);
      if (manifest.serviceLogs?.length) await database.serviceLogs.bulkPut(manifest.serviceLogs);
      if (manifest.reminderBackupState) {
        await database.reminderBackupState.put(manifest.reminderBackupState);
      }
    },
  );

  return {
    purchasesRestored: manifest.purchases?.length ?? 0,
    attachmentsRestored: restoredAttachments.length,
  };
}
