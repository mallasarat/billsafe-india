import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { BillSafeDB, db, getOrCreateBackupState, getOrCreateDeviceId } from '../../db/schema';
import type {
  AttachmentBlob,
  Deadline,
  PurchaseRecord,
  ReminderBackupState,
  RepairHandover,
  ServiceLog,
  SyncMetadata,
  SyncableTableName,
} from '../../db/types';
import {
  enqueueOutboxMutations,
  resolveRecordLwwConflict,
} from '../supabase/syncEngine';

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

export interface ZipImportResult {
  purchasesRestored: number;
  deadlinesRestored: number;
  handoversRestored: number;
  serviceLogsRestored: number;
  attachmentsRestored: number;
  skippedOlder: number;
}

function normalizeImportedRecord<T extends SyncMetadata>(
  record: T,
  deviceId: string,
  fallbackCreatedAt: string,
): T {
  const createdAt = record.createdAt || fallbackCreatedAt;
  return {
    ...record,
    deviceId: record.deviceId || deviceId,
    createdAt,
    updatedAt: record.updatedAt || createdAt,
    deletedAt: record.deletedAt ?? null,
    version: typeof record.version === 'number' && record.version >= 1 ? record.version : 1,
    serverUpdatedAt: undefined,
  };
}

/**
 * Exports active local Dexie tables + binary attachments into a single .zip archive.
 * Excludes transient `syncOutbox` entries and soft-deleted tombstones.
 */
export async function exportVaultToZip(database: BillSafeDB = db): Promise<Uint8Array> {
  const nowIso = new Date().toISOString();
  const [rawPurchases, rawAttachments, rawDeadlines, rawHandovers, rawServiceLogs, backupState] =
    await Promise.all([
      database.purchases.toArray(),
      database.attachments.toArray(),
      database.deadlines.toArray(),
      database.handovers.toArray(),
      database.serviceLogs.toArray(),
      database.reminderBackupState.get('singleton'),
    ]);

  const purchases = rawPurchases.filter((p) => !p.deletedAt);
  const attachments = rawAttachments.filter((a) => !a.deletedAt);
  const deadlines = rawDeadlines.filter((d) => !d.deletedAt);
  const handovers = rawHandovers.filter((h) => !h.deletedAt);
  const serviceLogs = rawServiceLogs.filter((s) => !s.deletedAt);

  const manifest: VaultBackupManifest = {
    schemaVersion: 3,
    exportedAt: nowIso,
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

  const effectiveBackupState = backupState ?? (await getOrCreateBackupState(database));
  await database.reminderBackupState.put({
    ...effectiveBackupState,
    lastZipExportAt: nowIso,
  });

  return zipSync(files, { level: 6 });
}

/**
 * Restores a manual .zip backup archive into IndexedDB safely.
 * Never overwrites newer live records or current device sync cursors (`deviceId`,
 * `supabaseUserId`, `supabaseSyncCursor`). Resolves per-record conflicts via LWW.
 */
export async function importVaultFromZip(
  zipBytes: Uint8Array,
  database: BillSafeDB = db,
  options: { mode?: 'merge' | 'fill_empty' } = {},
): Promise<ZipImportResult> {
  const entries = unzipSync(zipBytes);
  const manifestRaw = entries['vault.json'];
  if (!manifestRaw) {
    throw new Error('Invalid BillSafe backup ZIP: missing vault.json');
  }

  const manifest = JSON.parse(strFromU8(manifestRaw)) as VaultBackupManifest;
  const fallbackNow = manifest.exportedAt || new Date().toISOString();
  const currentDeviceId = await getOrCreateDeviceId(database);
  const currentState = await getOrCreateBackupState(database);
  const mode = options.mode ?? 'merge';

  const rawAttachments: AttachmentBlob[] = [];
  for (const meta of manifest.attachmentsMeta || []) {
    const bin = entries[`attachments/${meta.id}`];
    if (bin) {
      const copy = new Uint8Array(bin.byteLength);
      copy.set(bin);
      rawAttachments.push(
        normalizeImportedRecord(
          {
            ...meta,
            blob: copy.buffer,
          },
          currentDeviceId,
          meta.capturedAt || fallbackNow,
        ),
      );
    }
  }

  const importedPurchases = (manifest.purchases || [])
    .filter((p) => !p.deletedAt)
    .map((p) => normalizeImportedRecord(p, currentDeviceId, p.createdAt || fallbackNow));
  const importedDeadlines = (manifest.deadlines || [])
    .filter((d) => !d.deletedAt)
    .map((d) => normalizeImportedRecord(d, currentDeviceId, fallbackNow));
  const importedHandovers = (manifest.handovers || [])
    .filter((h) => !h.deletedAt)
    .map((h) => normalizeImportedRecord(h, currentDeviceId, h.createdAt || fallbackNow));
  const importedServiceLogs = (manifest.serviceLogs || [])
    .filter((s) => !s.deletedAt)
    .map((s) => normalizeImportedRecord(s, currentDeviceId, fallbackNow));

  const [
    existingPurchases,
    existingDeadlines,
    existingHandovers,
    existingServiceLogs,
    existingAttachments,
  ] = await Promise.all([
    database.purchases.toArray(),
    database.deadlines.toArray(),
    database.handovers.toArray(),
    database.serviceLogs.toArray(),
    database.attachments.toArray(),
  ]);

  const localPurchases = new Map(existingPurchases.map((r) => [r.id, r]));
  const localDeadlines = new Map(existingDeadlines.map((r) => [r.id, r]));
  const localHandovers = new Map(existingHandovers.map((r) => [r.id, r]));
  const localServiceLogs = new Map(existingServiceLogs.map((r) => [r.id, r]));
  const localAttachments = new Map(existingAttachments.map((r) => [r.id, r]));

  const purchasesToPut: PurchaseRecord[] = [];
  const deadlinesToPut: Deadline[] = [];
  const handoversToPut: RepairHandover[] = [];
  const serviceLogsToPut: ServiceLog[] = [];
  const attachmentsToPut: AttachmentBlob[] = [];
  let skippedOlder = 0;

  const reconcile = <T extends SyncMetadata & { id: string }>(
    localMap: Map<string, T>,
    incoming: T[],
    bucket: T[],
  ) => {
    for (const item of incoming) {
      const local = localMap.get(item.id);
      if (mode === 'fill_empty' && local) {
        skippedOlder += 1;
        continue;
      }
      const res = resolveRecordLwwConflict(local, item);
      if (res.winner === 'remote' && res.changed) {
        bucket.push(res.record);
      } else if (res.winner === 'local') {
        skippedOlder += 1;
      }
    }
  };

  reconcile(localPurchases, importedPurchases, purchasesToPut);
  reconcile(localDeadlines, importedDeadlines, deadlinesToPut);
  reconcile(localHandovers, importedHandovers, handoversToPut);
  reconcile(localServiceLogs, importedServiceLogs, serviceLogsToPut);
  reconcile(localAttachments, rawAttachments, attachmentsToPut);

  const nowIso = new Date().toISOString();
  const outboxItems: Array<{
    table: SyncableTableName;
    recordId: string;
    operation: 'upsert';
    updatedAt: string;
  }> = [
    ...purchasesToPut.map((p) => ({
      table: 'purchases' as const,
      recordId: p.id,
      operation: 'upsert' as const,
      updatedAt: p.updatedAt,
    })),
    ...deadlinesToPut.map((d) => ({
      table: 'deadlines' as const,
      recordId: d.id,
      operation: 'upsert' as const,
      updatedAt: d.updatedAt || nowIso,
    })),
    ...handoversToPut.map((h) => ({
      table: 'handovers' as const,
      recordId: h.id,
      operation: 'upsert' as const,
      updatedAt: h.updatedAt,
    })),
    ...serviceLogsToPut.map((s) => ({
      table: 'serviceLogs' as const,
      recordId: s.id,
      operation: 'upsert' as const,
      updatedAt: s.updatedAt || nowIso,
    })),
    ...attachmentsToPut.map((a) => ({
      table: 'attachments' as const,
      recordId: a.id,
      operation: 'upsert' as const,
      updatedAt: a.updatedAt || a.capturedAt,
    })),
  ];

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
      if (purchasesToPut.length) await database.purchases.bulkPut(purchasesToPut);
      if (attachmentsToPut.length) await database.attachments.bulkPut(attachmentsToPut);
      if (deadlinesToPut.length) await database.deadlines.bulkPut(deadlinesToPut);
      if (handoversToPut.length) await database.handovers.bulkPut(handoversToPut);
      if (serviceLogsToPut.length) await database.serviceLogs.bulkPut(serviceLogsToPut);
      if (outboxItems.length) await enqueueOutboxMutations(outboxItems, database, nowIso);

      // Preserve current device's live identity, Supabase auth UID, and sync cursor
      const importedState = manifest.reminderBackupState;
      if (importedState) {
        await database.reminderBackupState.put({
          ...importedState,
          id: 'singleton',
          deviceId: currentState.deviceId || currentDeviceId,
          userName: currentState.userName || importedState.userName,
          userPhone: currentState.userPhone || importedState.userPhone,
          loggedInAt: currentState.loggedInAt || importedState.loggedInAt,
          supabaseUserId: currentState.supabaseUserId,
          supabaseLastSyncAt: currentState.supabaseLastSyncAt,
          supabaseSyncCursor: currentState.supabaseSyncCursor,
          lastZipExportAt: currentState.lastZipExportAt || importedState.lastZipExportAt,
          lastDriveSyncAt: currentState.lastDriveSyncAt || importedState.lastDriveSyncAt,
          forwardingEmail: currentState.forwardingEmail || importedState.forwardingEmail,
        });
      }
    },
  );

  return {
    purchasesRestored: purchasesToPut.length,
    deadlinesRestored: deadlinesToPut.length,
    handoversRestored: handoversToPut.length,
    serviceLogsRestored: serviceLogsToPut.length,
    attachmentsRestored: attachmentsToPut.length,
    skippedOlder,
  };
}
