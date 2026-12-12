import { db, getOrCreateBackupState, getOrCreateDeviceId } from '../../db/schema';
import type { AttachmentBlob } from '../../db/types';
import { prepareAttachmentForUpload } from '../capture/imageCompression';
import { getCurrentSupabaseUser } from './supabaseAuth';
import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';
import {
  RECEIPT_STORAGE_BUCKET,
  attachmentToRow,
  buildAttachmentStoragePath,
  deadlineToRow,
  enqueueOutboxMutations,
  handoverToRow,
  outboxKey,
  pullRemoteChangesSinceCursor,
  purchaseToRow,
  pushOutboxChanges,
  resolveRecordLwwConflict,
  rowToAttachmentMeta,
  rowToDeadline,
  rowToHandover,
  rowToPurchase,
  rowToServiceLog,
  runBidirectionalSync,
  serviceLogToRow,
  softDeletePurchaseCascade,
  stampSyncMetadata,
  validateAttachmentUpload,
} from './syncEngine';

export {
  RECEIPT_STORAGE_BUCKET,
  buildAttachmentStoragePath,
  pullRemoteChangesSinceCursor,
  pushOutboxChanges,
  resolveRecordLwwConflict,
  runBidirectionalSync,
  softDeletePurchaseCascade,
  stampSyncMetadata,
};

export interface CloudSyncResult {
  purchasesSynced: number;
  deadlinesSynced: number;
  handoversSynced: number;
  serviceLogsSynced: number;
  attachmentsSynced: number;
  syncedAt: string;
}

export interface CloudRestoreResult {
  purchasesRestored: number;
  deadlinesRestored: number;
  handoversRestored: number;
  serviceLogsRestored: number;
  attachmentsRestored: number;
}

export interface CloudVaultSummary {
  itemCount: number;
  totalAmountMinor: number;
  attachmentCount: number;
  totalStorageBytes: number;
}

async function uploadAttachmentsToStorage(
  uid: string,
  attachments: AttachmentBlob[],
  now: string,
  deviceId: string,
  keepOriginalImages = false,
): Promise<number> {
  if (attachments.length === 0) return 0;
  const supabase = getSupabaseClient();
  const metadataRows: Array<Record<string, unknown>> = [];

  const existingSizes = new Map<string, number>();
  try {
    const { data: existingRows } = await supabase
      .from('attachments')
      .select('id, byte_size, deleted_at')
      .eq('user_id', uid);
    if (Array.isArray(existingRows)) {
      for (const row of existingRows as Array<{
        id?: unknown;
        byte_size?: unknown;
        deleted_at?: unknown;
      }>) {
        if (typeof row.id === 'string' && typeof row.byte_size === 'number' && !row.deleted_at) {
          existingSizes.set(row.id, row.byte_size);
        }
      }
    }
  } catch {
    // Fall back to full upload if pre-check is unavailable
  }

  for (const att of attachments) {
    const storagePath = buildAttachmentStoragePath(uid, att);
    if (att.deletedAt) {
      await supabase.storage.from(RECEIPT_STORAGE_BUCKET).remove([storagePath]);
      metadataRows.push(attachmentToRow(uid, att, storagePath, now, deviceId));
      continue;
    }
    if (!att.blob || att.blob.byteLength === 0) continue;

    let finalAtt = att;
    const prepared = await prepareAttachmentForUpload(att, { keepOriginal: keepOriginalImages });
    const validated = validateAttachmentUpload({
      uid,
      storagePath,
      mimeType: prepared.mimeType,
      byteSize: prepared.byteSize,
    });
    const alreadySynced = existingSizes.get(att.id) === prepared.byteSize;
    if (!alreadySynced) {
      const { error: uploadError } = await supabase.storage
        .from(RECEIPT_STORAGE_BUCKET)
        .upload(storagePath, prepared.bytes, {
          contentType: validated.mimeType,
          upsert: true,
        });

      if (uploadError) {
        throw new Error(
          `Storage upload failed for ${att.fileName || att.id}: ${uploadError.message}`,
        );
      }
      if (prepared.compressed || validated.mimeType !== att.mimeType) {
        const copyBuf = new ArrayBuffer(prepared.bytes.byteLength);
        new Uint8Array(copyBuf).set(prepared.bytes);
        finalAtt = {
          ...att,
          mimeType: validated.mimeType,
          byteSize: prepared.byteSize,
          blob: copyBuf,
        };
        await db.attachments.put(finalAtt);
      }
    }
    metadataRows.push(attachmentToRow(uid, finalAtt, storagePath, now, deviceId));
  }

  if (metadataRows.length > 0) {
    const { error } = await supabase
      .from('attachments')
      .upsert(metadataRows, { onConflict: 'user_id,id' });
    if (error) throw new Error(error.message);
  }
  return metadataRows.length;
}

/**
 * Queries the signed-in user's active (non-soft-deleted) Supabase Postgres + Storage usage summary.
 */
export async function fetchCloudVaultSummary(uid: string): Promise<CloudVaultSummary> {
  const supabase = getSupabaseClient();
  const [{ data: purchases, error: pErr }, { data: attachments, error: aErr }] = await Promise.all([
    supabase.from('purchases').select('amount_minor, deleted_at').eq('user_id', uid),
    supabase.from('attachments').select('byte_size, deleted_at').eq('user_id', uid),
  ]);

  if (pErr) throw new Error(pErr.message);
  if (aErr) throw new Error(aErr.message);

  const pRows = ((purchases || []) as Array<{ amount_minor?: number; deleted_at?: string | null }>).filter(
    (r) => !r.deleted_at,
  );
  const aRows = ((attachments || []) as Array<{ byte_size?: number; deleted_at?: string | null }>).filter(
    (r) => !r.deleted_at,
  );

  return {
    itemCount: pRows.length,
    totalAmountMinor: pRows.reduce((sum, r) => sum + Number(r.amount_minor || 0), 0),
    attachmentCount: aRows.length,
    totalStorageBytes: aRows.reduce((sum, r) => sum + Number(r.byte_size || 0), 0),
  };
}

/**
 * Full-vault sync to Supabase Postgres + private Storage bucket (`receipt-vault`).
 * Preserves soft-deletes, stamps missing sync metadata, and clears flushed outbox entries.
 */
export async function syncVaultToSupabase(
  uid: string,
  options: { includeAttachments?: boolean } = {},
): Promise<CloudSyncResult> {
  const supabase = getSupabaseClient();
  const now = new Date().toISOString();
  const includeAttachments = options.includeAttachments !== false;
  const deviceId = await getOrCreateDeviceId(db);

  const [rawPurchases, rawDeadlines, rawHandovers, rawServiceLogs, rawAttachments] =
    await Promise.all([
      db.purchases.toArray(),
      db.deadlines.toArray(),
      db.handovers.toArray(),
      db.serviceLogs.toArray(),
      includeAttachments ? db.attachments.toArray() : Promise.resolve([]),
    ]);

  const purchases = rawPurchases.map((p) => ({
    ...p,
    userId: uid,
    deviceId: p.deviceId || deviceId,
    createdAt: p.createdAt || now,
    updatedAt: p.updatedAt || p.createdAt || now,
    deletedAt: p.deletedAt ?? null,
    version: p.version ?? 1,
  }));
  const deadlines = rawDeadlines.map((d) => ({
    ...d,
    userId: uid,
    deviceId: d.deviceId || deviceId,
    createdAt: d.createdAt || now,
    updatedAt: d.updatedAt || now,
    deletedAt: d.deletedAt ?? null,
    version: d.version ?? 1,
  }));
  const handovers = rawHandovers.map((h) => ({
    ...h,
    userId: uid,
    deviceId: h.deviceId || deviceId,
    createdAt: h.createdAt || now,
    updatedAt: h.updatedAt || h.createdAt || now,
    deletedAt: h.deletedAt ?? null,
    version: h.version ?? 1,
  }));
  const serviceLogs = rawServiceLogs.map((s) => ({
    ...s,
    userId: uid,
    deviceId: s.deviceId || deviceId,
    createdAt: s.createdAt || now,
    updatedAt: s.updatedAt || now,
    deletedAt: s.deletedAt ?? null,
    version: s.version ?? 1,
  }));
  const attachments = rawAttachments.map((a) => ({
    ...a,
    userId: uid,
    deviceId: a.deviceId || deviceId,
    createdAt: a.createdAt || a.capturedAt || now,
    updatedAt: a.updatedAt || a.capturedAt || now,
    deletedAt: a.deletedAt ?? null,
    version: a.version ?? 1,
  }));

  if (purchases.length > 0) {
    const { error } = await supabase
      .from('purchases')
      .upsert(
        purchases.map((p) => purchaseToRow(uid, p, deviceId)),
        { onConflict: 'user_id,id' },
      );
    if (error) throw new Error(error.message);
  }

  if (deadlines.length > 0) {
    const { error } = await supabase
      .from('deadlines')
      .upsert(
        deadlines.map((d) => deadlineToRow(uid, d, now, deviceId)),
        { onConflict: 'user_id,id' },
      );
    if (error) throw new Error(error.message);
  }

  if (handovers.length > 0) {
    const { error } = await supabase
      .from('handovers')
      .upsert(
        handovers.map((h) => handoverToRow(uid, h, deviceId)),
        { onConflict: 'user_id,id' },
      );
    if (error) throw new Error(error.message);
  }

  if (serviceLogs.length > 0) {
    const { error } = await supabase
      .from('service_logs')
      .upsert(
        serviceLogs.map((s) => serviceLogToRow(uid, s, now, deviceId)),
        { onConflict: 'user_id,id' },
      );
    if (error) throw new Error(error.message);
  }

  const state = await getOrCreateBackupState(db);
  const attachmentsSynced = includeAttachments
    ? await uploadAttachmentsToStorage(
        uid,
        attachments,
        now,
        deviceId,
        Boolean(state.keepOriginalImages),
      )
    : 0;

  const syncedOutboxKeys = [
    ...purchases.map((p) => outboxKey('purchases', p.id)),
    ...deadlines.map((d) => outboxKey('deadlines', d.id)),
    ...handovers.map((h) => outboxKey('handovers', h.id)),
    ...serviceLogs.map((s) => outboxKey('serviceLogs', s.id)),
    ...(includeAttachments ? attachments.map((a) => outboxKey('attachments', a.id)) : []),
  ];
  if (syncedOutboxKeys.length > 0) {
    await db.syncOutbox.bulkDelete(syncedOutboxKeys);
  }

  await db.reminderBackupState.put({
    ...state,
    supabaseUserId: uid,
    supabaseLastSyncAt: now,
  });

  return {
    purchasesSynced: purchases.length,
    deadlinesSynced: deadlines.length,
    handoversSynced: handovers.length,
    serviceLogsSynced: serviceLogs.length,
    attachmentsSynced,
    syncedAt: now,
  };
}

/**
 * Pulls structured vault records and missing attachments from Supabase using
 * Last-Write-Wins (`updated_at`) per record across all 5 tables.
 */
export async function restoreVaultFromSupabase(
  uid: string,
  options: { includeAttachments?: boolean } = {},
): Promise<CloudRestoreResult> {
  const res = await pullRemoteChangesSinceCursor(uid, {
    database: db,
    includeAttachments: options.includeAttachments,
    fullPull: true,
  });

  return {
    purchasesRestored: res.counts.purchases,
    deadlinesRestored: res.counts.deadlines,
    handoversRestored: res.counts.handovers,
    serviceLogsRestored: res.counts.serviceLogs,
    attachmentsRestored: res.counts.attachments,
  };
}

/**
 * Queues a saved purchase and its related child records into the durable outbox
 * and immediately attempts a background push if online and signed in.
 */
export function backgroundSyncPurchaseToSupabase(
  purchaseId: string,
  options: { includeAttachments?: boolean } = {},
): void {
  const includeAttachments = options.includeAttachments !== false;

  void (async () => {
    try {
      const now = new Date().toISOString();
      const [purchase, deadlines, handovers, serviceLogs, attachments] = await Promise.all([
        db.purchases.get(purchaseId),
        db.deadlines.where('purchaseId').equals(purchaseId).toArray(),
        db.handovers.where('purchaseId').equals(purchaseId).toArray(),
        db.serviceLogs.where('purchaseId').equals(purchaseId).toArray(),
        includeAttachments
          ? db.attachments.where('purchaseId').equals(purchaseId).toArray()
          : Promise.resolve([]),
      ]);

      const items: Array<{
        table: 'purchases' | 'deadlines' | 'handovers' | 'serviceLogs' | 'attachments';
        recordId: string;
        operation: 'upsert' | 'delete';
        updatedAt: string;
      }> = [];

      if (purchase) {
        items.push({
          table: 'purchases',
          recordId: purchase.id,
          operation: purchase.deletedAt ? 'delete' : 'upsert',
          updatedAt: purchase.updatedAt || now,
        });
      }
      for (const d of deadlines) {
        items.push({
          table: 'deadlines',
          recordId: d.id,
          operation: d.deletedAt ? 'delete' : 'upsert',
          updatedAt: d.updatedAt || now,
        });
      }
      for (const h of handovers) {
        items.push({
          table: 'handovers',
          recordId: h.id,
          operation: h.deletedAt ? 'delete' : 'upsert',
          updatedAt: h.updatedAt || now,
        });
      }
      for (const s of serviceLogs) {
        items.push({
          table: 'serviceLogs',
          recordId: s.id,
          operation: s.deletedAt ? 'delete' : 'upsert',
          updatedAt: s.updatedAt || now,
        });
      }
      for (const a of attachments) {
        items.push({
          table: 'attachments',
          recordId: a.id,
          operation: a.deletedAt ? 'delete' : 'upsert',
          updatedAt: a.updatedAt || a.capturedAt || now,
        });
      }

      await enqueueOutboxMutations(items, db, now);

      const user = getCurrentSupabaseUser();
      if (!user || !isSupabaseConfigured() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        return;
      }

      const pushRes = await pushOutboxChanges(user.uid, {
        database: db,
        includeAttachments,
        nowIso: now,
      });

      if (pushRes.pushed > 0) {
        const state = await getOrCreateBackupState(db);
        await db.reminderBackupState.put({
          ...state,
          supabaseUserId: user.uid,
          supabaseLastSyncAt: now,
        });
      }
    } catch {
      // Never block offline Dexie mutations; outbox preserves retries
    }
  })();
}

/**
 * Triggers outbox push for soft-deleted purchase + children (tombstones queued by
 * `softDeletePurchaseCascade`). Falls back cleanly if offline; retries on reconnect.
 */
export function backgroundDeletePurchaseFromSupabase(
  purchaseId: string,
  deadlineIds: string[],
  handoverIds: string[],
  serviceLogIds: string[],
  attachmentIds: string[] = [],
): void {
  const now = new Date().toISOString();
  void (async () => {
    try {
      const items: Array<{
        table: 'purchases' | 'deadlines' | 'handovers' | 'serviceLogs' | 'attachments';
        recordId: string;
        operation: 'delete';
        updatedAt: string;
      }> = [{ table: 'purchases', recordId: purchaseId, operation: 'delete', updatedAt: now }];

      for (const id of deadlineIds) {
        items.push({ table: 'deadlines', recordId: id, operation: 'delete', updatedAt: now });
      }
      for (const id of handoverIds) {
        items.push({ table: 'handovers', recordId: id, operation: 'delete', updatedAt: now });
      }
      for (const id of serviceLogIds) {
        items.push({ table: 'serviceLogs', recordId: id, operation: 'delete', updatedAt: now });
      }
      for (const id of attachmentIds) {
        items.push({ table: 'attachments', recordId: id, operation: 'delete', updatedAt: now });
      }

      // Only enqueue entries not already queued with a fresher timestamp by softDeletePurchaseCascade
      const missing: typeof items = [];
      for (const item of items) {
        const existing = await db.syncOutbox.get(outboxKey(item.table, item.recordId));
        if (!existing) missing.push(item);
      }
      if (missing.length > 0) {
        await enqueueOutboxMutations(missing, db, now);
      }

      const user = getCurrentSupabaseUser();
      if (!user || !isSupabaseConfigured() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        return;
      }

      await pushOutboxChanges(user.uid, { database: db, includeAttachments: true, nowIso: now });
    } catch {
      // Never block local deletes; outbox preserves retries
    }
  })();
}

/**
 * Attaches Supabase Realtime Postgres Changes listeners for `purchases`, `deadlines`,
 * `handovers`, `service_logs`, and `attachments` scoped to `user_id=eq.${uid}`,
 * resolving all updates via Last-Write-Wins (`updated_at`) and soft-delete propagation.
 */
export function subscribeToCloudVaultChanges(uid: string, onApplied?: () => void): () => void {
  if (!isSupabaseConfigured()) return () => {};
  const supabase = getSupabaseClient();
  let disposed = false;
  let applyChain = Promise.resolve();

  const enqueueApply = (task: () => Promise<boolean>) => {
    applyChain = applyChain
      .then(async () => {
        if (disposed) return;
        const didMutate = await task();
        if (disposed || !didMutate) return;
        const now = new Date().toISOString();
        const state = await getOrCreateBackupState(db);
        await db.reminderBackupState.put({
          ...state,
          supabaseUserId: uid,
          supabaseLastSyncAt: now,
        });
        onApplied?.();
      })
      .catch(() => {
        // Swallow background realtime sync errors gracefully
      });
  };

  const channel = supabase
    .channel(`billsafe-vault-${uid}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'purchases', filter: `user_id=eq.${uid}` },
      (payload) => {
        if (disposed) return;
        enqueueApply(async () => {
          if (payload.eventType === 'DELETE') {
            const id = String((payload.old as Record<string, unknown>)?.id || '');
            if (!id) return false;
            const existing = await db.purchases.get(id);
            if (!existing) return false;
            await db.transaction(
              'rw',
              [db.purchases, db.attachments, db.deadlines, db.handovers, db.serviceLogs],
              async () => {
                await db.purchases.delete(id);
                await db.attachments.where('purchaseId').equals(id).delete();
                await db.deadlines.where('purchaseId').equals(id).delete();
                await db.handovers.where('purchaseId').equals(id).delete();
                await db.serviceLogs.where('purchaseId').equals(id).delete();
              },
            );
            return true;
          }
          const remote = rowToPurchase(payload.new as Record<string, unknown>);
          const existing = await db.purchases.get(remote.id);
          const res = resolveRecordLwwConflict(existing, remote);
          if (res.winner === 'local') {
            await enqueueOutboxMutations([
              {
                table: 'purchases',
                recordId: res.record.id,
                operation: res.record.deletedAt ? 'delete' : 'upsert',
                updatedAt: res.record.updatedAt,
              },
            ]);
            return false;
          }
          if (res.changed) {
            await db.purchases.put(res.record);
            return true;
          }
          return false;
        });
      },
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'deadlines', filter: `user_id=eq.${uid}` },
      (payload) => {
        if (disposed) return;
        enqueueApply(async () => {
          if (payload.eventType === 'DELETE') {
            const id = String((payload.old as Record<string, unknown>)?.id || '');
            if (!id || !(await db.deadlines.get(id))) return false;
            await db.deadlines.delete(id);
            return true;
          }
          const remote = rowToDeadline(payload.new as Record<string, unknown>);
          const existing = await db.deadlines.get(remote.id);
          const res = resolveRecordLwwConflict(existing, remote);
          if (res.winner === 'local') {
            await enqueueOutboxMutations([
              {
                table: 'deadlines',
                recordId: res.record.id,
                operation: res.record.deletedAt ? 'delete' : 'upsert',
                updatedAt: res.record.updatedAt || new Date().toISOString(),
              },
            ]);
            return false;
          }
          if (res.changed) {
            await db.deadlines.put(res.record);
            return true;
          }
          return false;
        });
      },
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'handovers', filter: `user_id=eq.${uid}` },
      (payload) => {
        if (disposed) return;
        enqueueApply(async () => {
          if (payload.eventType === 'DELETE') {
            const id = String((payload.old as Record<string, unknown>)?.id || '');
            if (!id || !(await db.handovers.get(id))) return false;
            await db.handovers.delete(id);
            return true;
          }
          const remote = rowToHandover(payload.new as Record<string, unknown>);
          const existing = await db.handovers.get(remote.id);
          const res = resolveRecordLwwConflict(existing, remote);
          if (res.winner === 'local') {
            await enqueueOutboxMutations([
              {
                table: 'handovers',
                recordId: res.record.id,
                operation: res.record.deletedAt ? 'delete' : 'upsert',
                updatedAt: res.record.updatedAt,
              },
            ]);
            return false;
          }
          if (res.changed) {
            await db.handovers.put(res.record);
            return true;
          }
          return false;
        });
      },
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'service_logs', filter: `user_id=eq.${uid}` },
      (payload) => {
        if (disposed) return;
        enqueueApply(async () => {
          if (payload.eventType === 'DELETE') {
            const id = String((payload.old as Record<string, unknown>)?.id || '');
            if (!id || !(await db.serviceLogs.get(id))) return false;
            await db.serviceLogs.delete(id);
            return true;
          }
          const remote = rowToServiceLog(payload.new as Record<string, unknown>);
          const existing = await db.serviceLogs.get(remote.id);
          const res = resolveRecordLwwConflict(existing, remote);
          if (res.winner === 'local') {
            await enqueueOutboxMutations([
              {
                table: 'serviceLogs',
                recordId: res.record.id,
                operation: res.record.deletedAt ? 'delete' : 'upsert',
                updatedAt: res.record.updatedAt || new Date().toISOString(),
              },
            ]);
            return false;
          }
          if (res.changed) {
            await db.serviceLogs.put(res.record);
            return true;
          }
          return false;
        });
      },
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'attachments', filter: `user_id=eq.${uid}` },
      (payload) => {
        if (disposed) return;
        enqueueApply(async () => {
          if (payload.eventType === 'DELETE') {
            const id = String((payload.old as Record<string, unknown>)?.id || '');
            if (!id || !(await db.attachments.get(id))) return false;
            await db.attachments.delete(id);
            return true;
          }
          const row = payload.new as Record<string, unknown>;
          const remoteMeta = rowToAttachmentMeta(row);
          const existing = await db.attachments.get(remoteMeta.id);
          const res = resolveRecordLwwConflict(existing, remoteMeta);
          if (res.winner === 'local') return false;
          if (remoteMeta.deletedAt) {
            if (res.changed) {
              await db.attachments.put({
                ...res.record,
                blob: new ArrayBuffer(0),
                byteSize: 0,
              });
              return true;
            }
            return false;
          }
          if (!existing || !existing.blob || existing.blob.byteLength === 0) {
            const storagePath = String(row.storage_path || buildAttachmentStoragePath(uid, remoteMeta));
            const { data: blobData } = await supabase.storage
              .from(RECEIPT_STORAGE_BUCKET)
              .download(storagePath);
            if (!blobData) return false;
            const buffer = await blobData.arrayBuffer();
            await db.attachments.put({
              ...res.record,
              blob: buffer,
              byteSize: Number(row.byte_size || buffer.byteLength),
            });
            return true;
          }
          if (res.changed) {
            await db.attachments.put({ ...res.record, blob: existing.blob });
            return true;
          }
          return false;
        });
      },
    )
    .subscribe();

  return () => {
    disposed = true;
    void supabase.removeChannel(channel);
  };
}

/**
 * Deletes ONLY the signed-in user's (`uid`) Postgres records and Storage objects for DPDP compliance.
 * Enforces both client-side session/UID scoping and server-side Postgres/Storage RLS (`auth.uid()`).
 */
export async function deleteAllCloudVaultData(uid: string): Promise<void> {
  const targetUid = uid.trim();
  if (!targetUid) {
    throw new Error('Missing user ID for cloud data deletion.');
  }

  const supabase = getSupabaseClient();
  const { data: sessionData } = await supabase.auth.getSession();
  const sessionUid = sessionData?.session?.user?.id;
  if (sessionUid && sessionUid !== targetUid) {
    throw new Error('Refused to delete cloud data: signed-in user mismatch.');
  }
  const verifiedUid = sessionUid || targetUid;
  const userFolderPrefix = `${verifiedUid}/`;

  const { data: attRows, error: attQueryError } = await supabase
    .from('attachments')
    .select('storage_path')
    .eq('user_id', verifiedUid);
  if (attQueryError) {
    throw new Error(attQueryError.message);
  }

  const storagePathSet = new Set<string>(
    ((attRows || []) as Array<{ storage_path?: string }>)
      .map((r) => r.storage_path)
      .filter((p): p is string => Boolean(p && p.startsWith(userFolderPrefix))),
  );

  // Also check the user's own Storage folder (`${verifiedUid}/...`) for any leftover receipt files
  try {
    const bucket = supabase.storage.from(RECEIPT_STORAGE_BUCKET);
    if (typeof bucket.list === 'function') {
      const { data: topEntries } = await bucket.list(verifiedUid, { limit: 1000 });
      for (const entry of topEntries || []) {
        if (!entry?.name) continue;
        if (entry.id) {
          storagePathSet.add(`${verifiedUid}/${entry.name}`);
        } else {
          const { data: nested } = await bucket.list(`${verifiedUid}/${entry.name}`, {
            limit: 1000,
          });
          for (const child of nested || []) {
            if (child?.name) {
              storagePathSet.add(`${verifiedUid}/${entry.name}/${child.name}`);
            }
          }
        }
      }
    }
  } catch {
    // Non-fatal if bucket listing is unavailable
  }

  const ownedStoragePaths = Array.from(storagePathSet).filter((p) =>
    p.startsWith(userFolderPrefix),
  );
  if (ownedStoragePaths.length > 0) {
    const { error: removeStorageErr } = await supabase.storage
      .from(RECEIPT_STORAGE_BUCKET)
      .remove(ownedStoragePaths);
    if (removeStorageErr) {
      throw new Error(removeStorageErr.message);
    }
  }

  const deleteResults = await Promise.all([
    supabase.from('attachments').delete().eq('user_id', verifiedUid),
    supabase.from('service_logs').delete().eq('user_id', verifiedUid),
    supabase.from('handovers').delete().eq('user_id', verifiedUid),
    supabase.from('deadlines').delete().eq('user_id', verifiedUid),
    supabase.from('purchases').delete().eq('user_id', verifiedUid),
  ]);

  const firstErr = deleteResults.find((r) => Boolean(r?.error))?.error;
  if (firstErr) {
    throw new Error(firstErr.message);
  }

  // Delete the user's own profile row (safe if RLS delete policy is active)
  await supabase.from('profiles').delete().eq('id', verifiedUid);
}
