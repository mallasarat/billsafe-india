import { db, getOrCreateBackupState, getOrCreateDeviceId, type BillSafeDB } from '../../db/schema';
import type {
  AttachmentBlob,
  Deadline,
  PurchaseRecord,
  RepairHandover,
  ServiceLog,
  SyncMetadata,
  SyncOutboxEntry,
  SyncableTableName,
} from '../../db/types';
import { getCurrentSupabaseUser } from './supabaseAuth';
import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';
import { prepareAttachmentForUpload } from '../capture/imageCompression';

export const RECEIPT_STORAGE_BUCKET = 'receipt-vault';
export const MAX_OUTBOX_ATTEMPTS = 8;
export const MAX_ATTACHMENT_UPLOAD_BYTES = 15 * 1024 * 1024;
export const ALLOWED_ATTACHMENT_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'application/pdf',
] as const;

export interface PushOutboxResult {
  pushed: number;
  failed: number;
  remaining: number;
}

export interface PullCursorResult {
  pulled: number;
  applied: number;
  nextCursor?: string;
  counts: {
    purchases: number;
    deadlines: number;
    handovers: number;
    serviceLogs: number;
    attachments: number;
  };
}

export interface BidirectionalSyncResult {
  skippedOffline: boolean;
  push: PushOutboxResult;
  pull: PullCursorResult;
  syncedAt?: string;
}

export function compareIsoTimestamps(a?: string | null, b?: string | null): number {
  const strA = (a || '').trim();
  const strB = (b || '').trim();
  if (!strA && !strB) return 0;
  if (!strA) return -1;
  if (!strB) return 1;
  const msA = Date.parse(strA);
  const msB = Date.parse(strB);
  if (Number.isFinite(msA) && Number.isFinite(msB)) {
    if (msA < msB) return -1;
    if (msA > msB) return 1;
    return 0;
  }
  return strA < strB ? -1 : strA > strB ? 1 : 0;
}

export function advanceIsoTimestamp(existingUpdatedAt?: string | null, nowIso?: string): string {
  const candidate = nowIso || new Date().toISOString();
  if (!existingUpdatedAt) return candidate;
  const existingMs = Date.parse(existingUpdatedAt);
  const candidateMs = Date.parse(candidate);
  if (Number.isFinite(existingMs) && Number.isFinite(candidateMs) && existingMs >= candidateMs) {
    return new Date(existingMs + 1).toISOString();
  }
  return candidate;
}

export function computeExponentialBackoffMs(
  attempts: number,
  baseMs = 1000,
  maxMs = 300_000,
): number {
  const exp = Math.max(0, attempts - 1);
  return Math.min(maxMs, Math.round(baseMs * Math.pow(2, exp)));
}

/**
 * Resolves a single-record conflict using Last-Write-Wins (LWW) on `updatedAt`,
 * with deterministic tie-breakers on `version`, `deviceId`, and `deletedAt`.
 * Supports edit-vs-edit, delete-vs-edit, and edit-vs-delete (resurrection).
 */
export function resolveRecordLwwConflict<T extends SyncMetadata & { id: string }>(
  local: T | undefined,
  remote: T,
): { winner: 'local' | 'remote'; record: T; changed: boolean } {
  if (!local) {
    return { winner: 'remote', record: remote, changed: true };
  }

  const cmp = compareIsoTimestamps(remote.updatedAt, local.updatedAt);
  let winner: 'local' | 'remote';

  if (cmp > 0) {
    winner = 'remote';
  } else if (cmp < 0) {
    winner = 'local';
  } else {
    const remoteVer = remote.version ?? 1;
    const localVer = local.version ?? 1;
    if (remoteVer !== localVer) {
      winner = remoteVer > localVer ? 'remote' : 'local';
    } else {
      const devCmp = (remote.deviceId || '').localeCompare(local.deviceId || '');
      if (devCmp !== 0) {
        winner = devCmp > 0 ? 'remote' : 'local';
      } else {
        const remoteDeleted = Boolean(remote.deletedAt);
        const localDeleted = Boolean(local.deletedAt);
        winner = remoteDeleted !== localDeleted ? (remoteDeleted ? 'remote' : 'local') : 'remote';
      }
    }
  }

  if (winner === 'local') {
    return { winner: 'local', record: local, changed: false };
  }

  // Carry over local binary blob when remote attachment metadata updates (e.g. redactionBoxes)
  const merged = { ...remote };
  if (
    'blob' in local &&
    'blob' in merged &&
    (!(merged as unknown as AttachmentBlob).blob ||
      (merged as unknown as AttachmentBlob).blob.byteLength === 0) &&
    !merged.deletedAt
  ) {
    (merged as unknown as AttachmentBlob).blob = (local as unknown as AttachmentBlob).blob;
  }

  const semanticallyChanged =
    local.updatedAt !== merged.updatedAt ||
    (local.deletedAt ?? null) !== (merged.deletedAt ?? null) ||
    (local.version ?? 1) !== (merged.version ?? 1) ||
    JSON.stringify({ ...local, serverUpdatedAt: undefined, blob: undefined }) !==
      JSON.stringify({ ...merged, serverUpdatedAt: undefined, blob: undefined });

  return {
    winner: 'remote',
    record: merged,
    changed: semanticallyChanged,
  };
}

export function stampSyncMetadata<T extends SyncMetadata>(
  record: T,
  options: {
    deviceId: string;
    userId?: string;
    nowIso?: string;
    deletedAt?: string | null;
    fallbackCreatedAt?: string;
  },
): T {
  const nowIso = options.nowIso || new Date().toISOString();
  const createdAt = record.createdAt || options.fallbackCreatedAt || nowIso;
  const updatedAt = advanceIsoTimestamp(record.updatedAt, nowIso);
  const deletedAt =
    options.deletedAt !== undefined ? options.deletedAt : (record.deletedAt ?? null);

  return {
    ...record,
    userId: options.userId ?? record.userId,
    deviceId: options.deviceId,
    createdAt,
    updatedAt,
    deletedAt,
    version: (record.version ?? 0) + 1,
  };
}

export function outboxKey(table: SyncableTableName, recordId: string): string {
  return `${table}:${recordId}`;
}

export async function enqueueOutboxMutations(
  items: Array<{
    table: SyncableTableName;
    recordId: string;
    operation: 'upsert' | 'delete';
    updatedAt: string;
  }>,
  database: BillSafeDB = db,
  nowIso: string = new Date().toISOString(),
): Promise<void> {
  if (items.length === 0) return;
  const entries: SyncOutboxEntry[] = items.map((item) => ({
    id: outboxKey(item.table, item.recordId),
    table: item.table,
    recordId: item.recordId,
    operation: item.operation,
    updatedAt: item.updatedAt,
    queuedAt: nowIso,
    attempts: 0,
    nextRetryAt: nowIso,
    status: 'pending',
  }));
  await database.syncOutbox.bulkPut(entries);
}

/**
 * Marks a purchase and all its child deadlines, handovers, serviceLogs, and attachments
 * as soft-deleted (`deletedAt`) and enqueues them in `syncOutbox` for propagation.
 */
export async function softDeletePurchaseCascade(
  purchaseId: string,
  options?: {
    database?: BillSafeDB;
    userId?: string;
    nowIso?: string;
  },
): Promise<{
  deadlineIds: string[];
  handoverIds: string[];
  serviceLogIds: string[];
  attachmentIds: string[];
}> {
  const database = options?.database ?? db;
  const deviceId = await getOrCreateDeviceId(database);
  const userId = options?.userId ?? getCurrentSupabaseUser()?.uid;
  const nowIso = options?.nowIso || new Date().toISOString();

  const [purchase, deadlines, handovers, serviceLogs, attachments] = await Promise.all([
    database.purchases.get(purchaseId),
    database.deadlines.where('purchaseId').equals(purchaseId).toArray(),
    database.handovers.where('purchaseId').equals(purchaseId).toArray(),
    database.serviceLogs.where('purchaseId').equals(purchaseId).toArray(),
    database.attachments.where('purchaseId').equals(purchaseId).toArray(),
  ]);

  const outboxItems: Array<{
    table: SyncableTableName;
    recordId: string;
    operation: 'delete';
    updatedAt: string;
  }> = [];

  await database.transaction(
    'rw',
    [
      database.purchases,
      database.deadlines,
      database.handovers,
      database.serviceLogs,
      database.attachments,
      database.syncOutbox,
    ],
    async () => {
      if (purchase && !purchase.deletedAt) {
        const stamped = stampSyncMetadata(purchase, {
          deviceId,
          userId,
          nowIso,
          deletedAt: nowIso,
        });
        await database.purchases.put(stamped);
        outboxItems.push({
          table: 'purchases',
          recordId: stamped.id,
          operation: 'delete',
          updatedAt: stamped.updatedAt,
        });
      }

      if (deadlines.length > 0) {
        const stamped = deadlines
          .filter((d) => !d.deletedAt)
          .map((d) =>
            stampSyncMetadata(d, { deviceId, userId, nowIso, deletedAt: nowIso }),
          );
        if (stamped.length > 0) {
          await database.deadlines.bulkPut(stamped);
          for (const d of stamped) {
            outboxItems.push({
              table: 'deadlines',
              recordId: d.id,
              operation: 'delete',
              updatedAt: d.updatedAt!,
            });
          }
        }
      }

      if (handovers.length > 0) {
        const stamped = handovers
          .filter((h) => !h.deletedAt)
          .map((h) =>
            stampSyncMetadata(h, { deviceId, userId, nowIso, deletedAt: nowIso }),
          );
        if (stamped.length > 0) {
          await database.handovers.bulkPut(stamped);
          for (const h of stamped) {
            outboxItems.push({
              table: 'handovers',
              recordId: h.id,
              operation: 'delete',
              updatedAt: h.updatedAt,
            });
          }
        }
      }

      if (serviceLogs.length > 0) {
        const stamped = serviceLogs
          .filter((s) => !s.deletedAt)
          .map((s) =>
            stampSyncMetadata(s, { deviceId, userId, nowIso, deletedAt: nowIso }),
          );
        if (stamped.length > 0) {
          await database.serviceLogs.bulkPut(stamped);
          for (const s of stamped) {
            outboxItems.push({
              table: 'serviceLogs',
              recordId: s.id,
              operation: 'delete',
              updatedAt: s.updatedAt!,
            });
          }
        }
      }

      if (attachments.length > 0) {
        const stamped = attachments
          .filter((a) => !a.deletedAt)
          .map((a) =>
            stampSyncMetadata(a, {
              deviceId,
              userId,
              nowIso,
              deletedAt: nowIso,
              fallbackCreatedAt: a.capturedAt,
            }),
          );
        if (stamped.length > 0) {
          await database.attachments.bulkPut(stamped);
          for (const a of stamped) {
            outboxItems.push({
              table: 'attachments',
              recordId: a.id,
              operation: 'delete',
              updatedAt: a.updatedAt!,
            });
          }
        }
      }

      await enqueueOutboxMutations(outboxItems, database, nowIso);
    },
  );

  return {
    deadlineIds: deadlines.map((d) => d.id),
    handoverIds: handovers.map((h) => h.id),
    serviceLogIds: serviceLogs.map((s) => s.id),
    attachmentIds: attachments.map((a) => a.id),
  };
}

// ---------- Row Serializers / Deserializers ----------

function sanitizeStorageSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\.\./g, '_')
    .replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error('Invalid storage path segment.');
  }
  return cleaned;
}

export function buildAttachmentStoragePath(
  uid: string,
  att: Pick<AttachmentBlob, 'id' | 'purchaseId'>,
): string {
  const safeUid = sanitizeStorageSegment(uid);
  const safePurchaseId = sanitizeStorageSegment(att.purchaseId);
  const safeAttachmentId = sanitizeStorageSegment(att.id);
  return `${safeUid}/${safePurchaseId}/${safeAttachmentId}`;
}

export function normalizeAttachmentMimeType(mimeType: string | undefined): string {
  const lower = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (lower === 'image/jpg') return 'image/jpeg';
  return lower;
}

export function validateAttachmentUpload(input: {
  uid: string;
  storagePath: string;
  mimeType: string;
  byteSize: number;
}): { mimeType: string } {
  const safeUid = sanitizeStorageSegment(input.uid);
  if (
    !input.storagePath.startsWith(`${safeUid}/`) ||
    input.storagePath.includes('..') ||
    input.storagePath.includes('\\')
  ) {
    throw new Error('Storage path must stay under your own user_id prefix.');
  }
  if (input.byteSize <= 0 || input.byteSize > MAX_ATTACHMENT_UPLOAD_BYTES) {
    throw new Error(
      `Attachment exceeds maximum 15 MB upload limit (${input.byteSize} bytes).`,
    );
  }
  const normalizedMime = normalizeAttachmentMimeType(input.mimeType);
  if (!(ALLOWED_ATTACHMENT_MIME_TYPES as readonly string[]).includes(normalizedMime)) {
    throw new Error(`Unsupported attachment MIME type: ${input.mimeType}`);
  }
  return { mimeType: normalizedMime };
}

export function purchaseToRow(
  uid: string,
  p: PurchaseRecord,
  fallbackDeviceId: string,
): Record<string, unknown> {
  return {
    user_id: uid,
    id: p.id,
    device_id: p.deviceId || fallbackDeviceId,
    product_name: p.productName || 'Untitled item',
    brand_id: p.brandId ?? null,
    brand_name: p.brandName || 'Unknown brand',
    category: p.category,
    store_name: p.storeName || 'Unknown store',
    normalized_store_name: p.normalizedStoreName || p.storeName || 'unknown',
    store_type: p.storeType,
    purchase_date: p.purchaseDate,
    mfg_date: p.mfgDate ?? null,
    expected_end_of_life: p.expectedEndOfLife ?? null,
    bis_registration_number: p.bisRegistrationNumber ?? null,
    amount_minor: Math.max(0, Math.round(p.amountMinor || 0)),
    currency: 'INR',
    invoice_number: p.invoiceNumber ?? null,
    seller_gstin: p.sellerGstin ?? null,
    pakka_bill_status: p.pakkaBillStatus,
    protection_plan: p.protectionPlan ?? null,
    payment_mode: p.paymentMode ?? null,
    model_number: p.modelNumber ?? null,
    serial_or_imei: p.serialOrImei ?? null,
    notes: p.notes ?? null,
    tags: Array.isArray(p.tags) ? p.tags : [],
    duplicate_flag: Boolean(p.duplicateFlag),
    created_at: p.createdAt,
    updated_at: p.updatedAt || p.createdAt,
    deleted_at: p.deletedAt ?? null,
    version: p.version ?? 1,
  };
}

export function rowToPurchase(row: Record<string, unknown>): PurchaseRecord {
  const createdAt = String(row.created_at || new Date().toISOString());
  const out: PurchaseRecord = {
    id: String(row.id),
    userId: typeof row.user_id === 'string' ? row.user_id : undefined,
    deviceId: typeof row.device_id === 'string' && row.device_id ? row.device_id : undefined,
    productName: String(row.product_name || 'Untitled item'),
    brandName: String(row.brand_name || 'Unknown brand'),
    category: row.category as PurchaseRecord['category'],
    storeName: String(row.store_name || 'Unknown store'),
    normalizedStoreName: String(row.normalized_store_name || row.store_name || 'unknown'),
    storeType: row.store_type as PurchaseRecord['storeType'],
    purchaseDate: String(row.purchase_date),
    amountMinor: Number(row.amount_minor || 0),
    currency: 'INR',
    pakkaBillStatus: row.pakka_bill_status as PurchaseRecord['pakkaBillStatus'],
    tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
    duplicateFlag: Boolean(row.duplicate_flag),
    createdAt,
    updatedAt: String(row.updated_at || createdAt),
    deletedAt: typeof row.deleted_at === 'string' && row.deleted_at ? row.deleted_at : null,
    version: typeof row.version === 'number' ? row.version : 1,
    serverUpdatedAt:
      typeof row.server_updated_at === 'string' ? row.server_updated_at : undefined,
  };
  if (typeof row.brand_id === 'string' && row.brand_id) out.brandId = row.brand_id;
  if (typeof row.mfg_date === 'string' && row.mfg_date) out.mfgDate = row.mfg_date;
  if (typeof row.expected_end_of_life === 'string' && row.expected_end_of_life) {
    out.expectedEndOfLife = row.expected_end_of_life;
  }
  if (typeof row.bis_registration_number === 'string' && row.bis_registration_number) {
    out.bisRegistrationNumber = row.bis_registration_number;
  }
  if (typeof row.invoice_number === 'string' && row.invoice_number) {
    out.invoiceNumber = row.invoice_number;
  }
  if (typeof row.seller_gstin === 'string' && row.seller_gstin) {
    out.sellerGstin = row.seller_gstin;
  }
  if (row.protection_plan && typeof row.protection_plan === 'object') {
    out.protectionPlan = row.protection_plan as PurchaseRecord['protectionPlan'];
  }
  if (typeof row.payment_mode === 'string' && row.payment_mode) out.paymentMode = row.payment_mode;
  if (typeof row.model_number === 'string' && row.model_number) out.modelNumber = row.model_number;
  if (typeof row.serial_or_imei === 'string' && row.serial_or_imei) {
    out.serialOrImei = row.serial_or_imei;
  }
  if (typeof row.notes === 'string' && row.notes) out.notes = row.notes;
  return out;
}

export function deadlineToRow(
  uid: string,
  d: Deadline,
  now: string,
  fallbackDeviceId: string,
): Record<string, unknown> {
  return {
    user_id: uid,
    id: d.id,
    device_id: d.deviceId || fallbackDeviceId,
    purchase_id: d.purchaseId,
    type: d.type,
    component_label: d.componentLabel || 'Warranty',
    due_date: d.dueDate,
    recurrence_months:
      typeof d.recurrenceMonths === 'number' && Number.isFinite(d.recurrenceMonths)
        ? Math.round(d.recurrenceMonths)
        : null,
    source: d.source,
    manually_overridden: Boolean(d.manuallyOverridden),
    status: d.status,
    created_at: d.createdAt || now,
    updated_at: d.updatedAt || now,
    deleted_at: d.deletedAt ?? null,
    version: d.version ?? 1,
  };
}

export function rowToDeadline(row: Record<string, unknown>): Deadline {
  const updatedAt = typeof row.updated_at === 'string' && row.updated_at ? row.updated_at : '';
  const createdAt =
    typeof row.created_at === 'string' && row.created_at ? row.created_at : updatedAt;
  const out: Deadline = {
    id: String(row.id),
    userId: typeof row.user_id === 'string' ? row.user_id : undefined,
    deviceId: typeof row.device_id === 'string' && row.device_id ? row.device_id : undefined,
    purchaseId: String(row.purchase_id),
    type: row.type as Deadline['type'],
    componentLabel: String(row.component_label || 'Warranty'),
    dueDate: String(row.due_date),
    source: row.source as Deadline['source'],
    manuallyOverridden: Boolean(row.manually_overridden),
    status: row.status as Deadline['status'],
    createdAt: createdAt || undefined,
    updatedAt: updatedAt || undefined,
    deletedAt: typeof row.deleted_at === 'string' && row.deleted_at ? row.deleted_at : null,
    version: typeof row.version === 'number' ? row.version : 1,
    serverUpdatedAt:
      typeof row.server_updated_at === 'string' ? row.server_updated_at : undefined,
  };
  if (typeof row.recurrence_months === 'number') {
    out.recurrenceMonths = row.recurrence_months;
  }
  return out;
}

export function handoverToRow(
  uid: string,
  h: RepairHandover,
  fallbackDeviceId: string,
): Record<string, unknown> {
  return {
    user_id: uid,
    id: h.id,
    device_id: h.deviceId || fallbackDeviceId,
    purchase_id: h.purchaseId,
    ticket_number: h.ticketNumber ?? null,
    service_center_name: h.serviceCenterName || 'Authorized Service Center',
    drop_off_date: h.dropOffDate,
    promised_date: h.promisedDate ?? null,
    rejection_date: h.rejectionDate ?? null,
    status: h.status,
    pre_handover_photo_ids: Array.isArray(h.preHandoverPhotoIds) ? h.preHandoverPhotoIds : [],
    job_card_attachment_id: h.jobCardAttachmentId ?? null,
    rejection_reason: h.rejectionReason ?? null,
    nch_docket_number: h.nchDocketNumber ?? null,
    notes: h.notes ?? null,
    created_at: h.createdAt,
    updated_at: h.updatedAt || h.createdAt,
    deleted_at: h.deletedAt ?? null,
    version: h.version ?? 1,
  };
}

export function rowToHandover(row: Record<string, unknown>): RepairHandover {
  const createdAt = String(row.created_at || new Date().toISOString());
  const out: RepairHandover = {
    id: String(row.id),
    userId: typeof row.user_id === 'string' ? row.user_id : undefined,
    deviceId: typeof row.device_id === 'string' && row.device_id ? row.device_id : undefined,
    purchaseId: String(row.purchase_id),
    serviceCenterName: String(row.service_center_name || 'Authorized Service Center'),
    dropOffDate: String(row.drop_off_date),
    status: row.status as RepairHandover['status'],
    preHandoverPhotoIds: Array.isArray(row.pre_handover_photo_ids)
      ? (row.pre_handover_photo_ids as string[])
      : [],
    createdAt,
    updatedAt: String(row.updated_at || createdAt),
    deletedAt: typeof row.deleted_at === 'string' && row.deleted_at ? row.deleted_at : null,
    version: typeof row.version === 'number' ? row.version : 1,
    serverUpdatedAt:
      typeof row.server_updated_at === 'string' ? row.server_updated_at : undefined,
  };
  if (typeof row.ticket_number === 'string' && row.ticket_number) out.ticketNumber = row.ticket_number;
  if (typeof row.promised_date === 'string' && row.promised_date) out.promisedDate = row.promised_date;
  if (typeof row.rejection_date === 'string' && row.rejection_date) {
    out.rejectionDate = row.rejection_date;
  }
  if (typeof row.job_card_attachment_id === 'string' && row.job_card_attachment_id) {
    out.jobCardAttachmentId = row.job_card_attachment_id;
  }
  if (typeof row.rejection_reason === 'string' && row.rejection_reason) {
    out.rejectionReason = row.rejection_reason;
  }
  if (typeof row.nch_docket_number === 'string' && row.nch_docket_number) {
    out.nchDocketNumber = row.nch_docket_number;
  }
  if (typeof row.notes === 'string' && row.notes) out.notes = row.notes;
  return out;
}

export function serviceLogToRow(
  uid: string,
  s: ServiceLog,
  now: string,
  fallbackDeviceId: string,
): Record<string, unknown> {
  return {
    user_id: uid,
    id: s.id,
    device_id: s.deviceId || fallbackDeviceId,
    purchase_id: s.purchaseId,
    deadline_id: s.deadlineId ?? null,
    serviced_date: s.servicedDate,
    provider_name: s.providerName ?? null,
    cost_minor:
      typeof s.costMinor === 'number' && Number.isFinite(s.costMinor)
        ? Math.round(s.costMinor)
        : null,
    notes: s.notes ?? null,
    attachment_id: s.attachmentId ?? null,
    created_at: s.createdAt || now,
    updated_at: s.updatedAt || now,
    deleted_at: s.deletedAt ?? null,
    version: s.version ?? 1,
  };
}

export function rowToServiceLog(row: Record<string, unknown>): ServiceLog {
  const updatedAt = typeof row.updated_at === 'string' && row.updated_at ? row.updated_at : '';
  const createdAt =
    typeof row.created_at === 'string' && row.created_at ? row.created_at : updatedAt;
  const out: ServiceLog = {
    id: String(row.id),
    userId: typeof row.user_id === 'string' ? row.user_id : undefined,
    deviceId: typeof row.device_id === 'string' && row.device_id ? row.device_id : undefined,
    purchaseId: String(row.purchase_id),
    servicedDate: String(row.serviced_date),
    createdAt: createdAt || undefined,
    updatedAt: updatedAt || undefined,
    deletedAt: typeof row.deleted_at === 'string' && row.deleted_at ? row.deleted_at : null,
    version: typeof row.version === 'number' ? row.version : 1,
    serverUpdatedAt:
      typeof row.server_updated_at === 'string' ? row.server_updated_at : undefined,
  };
  if (typeof row.deadline_id === 'string' && row.deadline_id) out.deadlineId = row.deadline_id;
  if (typeof row.provider_name === 'string' && row.provider_name) out.providerName = row.provider_name;
  if (typeof row.cost_minor === 'number') out.costMinor = row.cost_minor;
  if (typeof row.notes === 'string' && row.notes) out.notes = row.notes;
  if (typeof row.attachment_id === 'string' && row.attachment_id) out.attachmentId = row.attachment_id;
  return out;
}

export function attachmentToRow(
  uid: string,
  att: AttachmentBlob,
  storagePath: string,
  now: string,
  fallbackDeviceId: string,
): Record<string, unknown> {
  return {
    user_id: uid,
    id: att.id,
    device_id: att.deviceId || fallbackDeviceId,
    purchase_id: att.purchaseId,
    kind: att.kind,
    mime_type: att.mimeType,
    file_name: att.fileName ?? null,
    width: typeof att.width === 'number' ? att.width : null,
    height: typeof att.height === 'number' ? att.height : null,
    byte_size: att.byteSize,
    storage_path: storagePath,
    redaction_boxes: att.redactionBoxes ?? null,
    captured_at: att.capturedAt,
    created_at: att.createdAt || att.capturedAt || now,
    updated_at: att.updatedAt || att.capturedAt || now,
    deleted_at: att.deletedAt ?? null,
    version: att.version ?? 1,
  };
}

export function rowToAttachmentMeta(
  row: Record<string, unknown>,
  blob: ArrayBuffer = new ArrayBuffer(0),
): AttachmentBlob {
  const capturedAt = String(row.captured_at || new Date().toISOString());
  const att: AttachmentBlob = {
    id: String(row.id),
    userId: typeof row.user_id === 'string' ? row.user_id : undefined,
    deviceId: typeof row.device_id === 'string' && row.device_id ? row.device_id : undefined,
    purchaseId: String(row.purchase_id),
    kind: row.kind as AttachmentBlob['kind'],
    mimeType: String(row.mime_type || 'application/octet-stream'),
    byteSize: Number(row.byte_size || blob.byteLength),
    blob,
    capturedAt,
    createdAt:
      typeof row.created_at === 'string' && row.created_at ? row.created_at : capturedAt,
    updatedAt:
      typeof row.updated_at === 'string' && row.updated_at ? row.updated_at : capturedAt,
    deletedAt: typeof row.deleted_at === 'string' && row.deleted_at ? row.deleted_at : null,
    version: typeof row.version === 'number' ? row.version : 1,
    serverUpdatedAt:
      typeof row.server_updated_at === 'string' ? row.server_updated_at : undefined,
  };
  if (typeof row.file_name === 'string' && row.file_name) att.fileName = row.file_name;
  if (typeof row.width === 'number') att.width = row.width;
  if (typeof row.height === 'number') att.height = row.height;
  if (Array.isArray(row.redaction_boxes)) {
    att.redactionBoxes = row.redaction_boxes as AttachmentBlob['redactionBoxes'];
  }
  return att;
}

// ---------- Outbox Push, Cursor Pull, Backoff & Replay ----------

const TABLE_TO_REMOTE: Record<SyncableTableName, string> = {
  purchases: 'purchases',
  deadlines: 'deadlines',
  handovers: 'handovers',
  serviceLogs: 'service_logs',
  attachments: 'attachments',
};

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

async function selectSinceCursor(
  remoteTable: string,
  uid: string,
  cursor?: string,
): Promise<{ data: Array<Record<string, unknown>>; error: { message: string } | null }> {
  const supabase = getSupabaseClient();
  const base = supabase.from(remoteTable).select('*').eq('user_id', uid) as unknown as {
    gt?: (col: string, val: string) => unknown;
    order?: (col: string, opts?: { ascending?: boolean }) => Promise<{
      data: Array<Record<string, unknown>> | null;
      error: { message: string } | null;
    }>;
  } & Promise<{ data: Array<Record<string, unknown>> | null; error: { message: string } | null }>;

  let result: { data: Array<Record<string, unknown>> | null; error: { message: string } | null };
  if (cursor && typeof base.gt === 'function') {
    const filtered = base.gt('server_updated_at', cursor) as typeof base;
    if (typeof filtered.order === 'function') {
      result = await filtered.order('server_updated_at', { ascending: true });
    } else {
      result = await filtered;
    }
  } else {
    result = await base;
  }

  if (result.error) {
    return { data: [], error: result.error };
  }

  let rows = Array.isArray(result.data) ? result.data : [];
  if (cursor) {
    rows = rows.filter((r) => {
      const stamp =
        (typeof r.server_updated_at === 'string' && r.server_updated_at) ||
        (typeof r.updated_at === 'string' && r.updated_at) ||
        '';
      return !stamp || compareIsoTimestamps(stamp, cursor) > 0;
    });
  }
  return { data: rows, error: null };
}

export async function pushOutboxChanges(
  uid: string,
  options: {
    database?: BillSafeDB;
    includeAttachments?: boolean;
    forceRetry?: boolean;
    nowIso?: string;
    baseBackoffMs?: number;
  } = {},
): Promise<PushOutboxResult> {
  const database = options.database ?? db;
  const includeAttachments = options.includeAttachments !== false;
  const nowIso = options.nowIso || new Date().toISOString();

  if (!isSupabaseConfigured() || isOffline()) {
    const remaining = await database.syncOutbox.count();
    return { pushed: 0, failed: 0, remaining };
  }

  const supabase = getSupabaseClient();
  const backupState = await getOrCreateBackupState(database);
  const keepOriginalImages = Boolean(backupState.keepOriginalImages);
  const deviceId = backupState.deviceId || (await getOrCreateDeviceId(database));
  const entries = await database.syncOutbox.orderBy('updatedAt').toArray();

  let pushed = 0;
  let failed = 0;

  for (const entry of entries) {
    if (!options.forceRetry && compareIsoTimestamps(entry.nextRetryAt, nowIso) > 0) {
      continue;
    }

    try {
      const remoteTable = TABLE_TO_REMOTE[entry.table];
      let row: Record<string, unknown> | null = null;

      if (entry.table === 'purchases') {
        const local = await database.purchases.get(entry.recordId);
        if (local) {
          const stamped = { ...local, userId: uid, deviceId: local.deviceId || deviceId };
          await database.purchases.put(stamped);
          row = purchaseToRow(uid, stamped, deviceId);
        }
      } else if (entry.table === 'deadlines') {
        const local = await database.deadlines.get(entry.recordId);
        if (local) {
          const stamped = { ...local, userId: uid, deviceId: local.deviceId || deviceId };
          await database.deadlines.put(stamped);
          row = deadlineToRow(uid, stamped, nowIso, deviceId);
        }
      } else if (entry.table === 'handovers') {
        const local = await database.handovers.get(entry.recordId);
        if (local) {
          const stamped = { ...local, userId: uid, deviceId: local.deviceId || deviceId };
          await database.handovers.put(stamped);
          row = handoverToRow(uid, stamped, deviceId);
        }
      } else if (entry.table === 'serviceLogs') {
        const local = await database.serviceLogs.get(entry.recordId);
        if (local) {
          const stamped = { ...local, userId: uid, deviceId: local.deviceId || deviceId };
          await database.serviceLogs.put(stamped);
          row = serviceLogToRow(uid, stamped, nowIso, deviceId);
        }
      } else if (entry.table === 'attachments') {
        const local = await database.attachments.get(entry.recordId);
        if (local) {
          const storagePath = buildAttachmentStoragePath(uid, local);
          if (local.deletedAt) {
            await supabase.storage.from(RECEIPT_STORAGE_BUCKET).remove([storagePath]);
            row = attachmentToRow(
              uid,
              { ...local, userId: uid, deviceId: local.deviceId || deviceId },
              storagePath,
              nowIso,
              deviceId,
            );
          } else if (includeAttachments) {
            let finalAttachment = local;
            if (local.blob && local.blob.byteLength > 0) {
              const prepared = await prepareAttachmentForUpload(local, {
                keepOriginal: keepOriginalImages,
              });
              const validated = validateAttachmentUpload({
                uid,
                storagePath,
                mimeType: prepared.mimeType,
                byteSize: prepared.byteSize,
              });
              const { error: uploadErr } = await supabase.storage
                .from(RECEIPT_STORAGE_BUCKET)
                .upload(storagePath, prepared.bytes, {
                  contentType: validated.mimeType,
                  upsert: true,
                });
              if (uploadErr) {
                throw new Error(uploadErr.message);
              }
              if (prepared.compressed || validated.mimeType !== local.mimeType) {
                const copyBuf = new ArrayBuffer(prepared.bytes.byteLength);
                new Uint8Array(copyBuf).set(prepared.bytes);
                finalAttachment = {
                  ...local,
                  mimeType: validated.mimeType,
                  byteSize: prepared.byteSize,
                  blob: copyBuf,
                };
              }
            }
            const stamped = {
              ...finalAttachment,
              userId: uid,
              deviceId: finalAttachment.deviceId || deviceId,
            };
            await database.attachments.put(stamped);
            row = attachmentToRow(uid, stamped, storagePath, nowIso, deviceId);
          } else {
            // Attachment binary sync disabled: skip upload cleanly
            await database.syncOutbox.delete(entry.id);
            continue;
          }
        }
      }

      if (!row) {
        // Record was physically purged locally: nothing left to push
        await database.syncOutbox.delete(entry.id);
        continue;
      }

      const { error } = await supabase
        .from(remoteTable)
        .upsert([row], { onConflict: 'user_id,id' });
      if (error) {
        throw new Error(error.message);
      }

      await database.syncOutbox.delete(entry.id);
      pushed += 1;
    } catch (err) {
      failed += 1;
      const attempts = entry.attempts + 1;
      const delayMs = computeExponentialBackoffMs(attempts, options.baseBackoffMs ?? 1000);
      const baseMs = Number.isFinite(Date.parse(nowIso)) ? Date.parse(nowIso) : Date.now();
      const nextRetryAt = new Date(baseMs + delayMs).toISOString();
      await database.syncOutbox.put({
        ...entry,
        attempts,
        nextRetryAt,
        lastError: err instanceof Error ? err.message : 'Sync push failed',
        status: attempts >= MAX_OUTBOX_ATTEMPTS ? 'failed' : 'pending',
      });
    }
  }

  const remaining = await database.syncOutbox.count();
  return { pushed, failed, remaining };
}

export async function pullRemoteChangesSinceCursor(
  uid: string,
  options: {
    database?: BillSafeDB;
    includeAttachments?: boolean;
    fullPull?: boolean;
    nowIso?: string;
  } = {},
): Promise<PullCursorResult> {
  const database = options.database ?? db;
  const includeAttachments = options.includeAttachments !== false;
  const nowIso = options.nowIso || new Date().toISOString();

  if (!isSupabaseConfigured() || isOffline()) {
    return {
      pulled: 0,
      applied: 0,
      counts: {
        purchases: 0,
        deadlines: 0,
        handovers: 0,
        serviceLogs: 0,
        attachments: 0,
      },
    };
  }

  const state = await getOrCreateBackupState(database);
  const cursor = options.fullPull ? undefined : state.supabaseSyncCursor;

  const [pRes, dRes, hRes, sRes, aRes] = await Promise.all([
    selectSinceCursor('purchases', uid, cursor),
    selectSinceCursor('deadlines', uid, cursor),
    selectSinceCursor('handovers', uid, cursor),
    selectSinceCursor('service_logs', uid, cursor),
    includeAttachments
      ? selectSinceCursor('attachments', uid, cursor)
      : Promise.resolve({ data: [] as Array<Record<string, unknown>>, error: null }),
  ]);

  if (pRes.error) throw new Error(pRes.error.message);
  if (dRes.error) throw new Error(dRes.error.message);
  if (hRes.error) throw new Error(hRes.error.message);
  if (sRes.error) throw new Error(sRes.error.message);
  if (aRes.error) throw new Error(aRes.error.message);

  const remotePurchases = pRes.data.map(rowToPurchase);
  const remoteDeadlines = dRes.data.map(rowToDeadline);
  const remoteHandovers = hRes.data.map(rowToHandover);
  const remoteServiceLogs = sRes.data.map(rowToServiceLog);
  const remoteAttachmentMetaRows = aRes.data;

  const supabase = getSupabaseClient();
  const [localPurchases, localDeadlines, localHandovers, localServiceLogs, localAttachments] =
    await Promise.all([
      database.purchases.toArray(),
      database.deadlines.toArray(),
      database.handovers.toArray(),
      database.serviceLogs.toArray(),
      database.attachments.toArray(),
    ]);

  const localPurchaseMap = new Map(localPurchases.map((r) => [r.id, r]));
  const localDeadlineMap = new Map(localDeadlines.map((r) => [r.id, r]));
  const localHandoverMap = new Map(localHandovers.map((r) => [r.id, r]));
  const localServiceLogMap = new Map(localServiceLogs.map((r) => [r.id, r]));
  const localAttachmentMap = new Map(localAttachments.map((r) => [r.id, r]));

  const purchasesToPut: PurchaseRecord[] = [];
  const deadlinesToPut: Deadline[] = [];
  const handoversToPut: RepairHandover[] = [];
  const serviceLogsToPut: ServiceLog[] = [];
  const attachmentsToPut: AttachmentBlob[] = [];
  const outboxResolutionsToRequeue: Array<{
    table: SyncableTableName;
    recordId: string;
    operation: 'upsert' | 'delete';
    updatedAt: string;
  }> = [];

  for (const remote of remotePurchases) {
    const res = resolveRecordLwwConflict(localPurchaseMap.get(remote.id), remote);
    if (res.winner === 'remote' && res.changed) {
      purchasesToPut.push(res.record);
    } else if (res.winner === 'local') {
      outboxResolutionsToRequeue.push({
        table: 'purchases',
        recordId: res.record.id,
        operation: res.record.deletedAt ? 'delete' : 'upsert',
        updatedAt: res.record.updatedAt,
      });
    }
  }

  for (const remote of remoteDeadlines) {
    const res = resolveRecordLwwConflict(localDeadlineMap.get(remote.id), remote);
    if (res.winner === 'remote' && res.changed) {
      deadlinesToPut.push(res.record);
    } else if (res.winner === 'local') {
      outboxResolutionsToRequeue.push({
        table: 'deadlines',
        recordId: res.record.id,
        operation: res.record.deletedAt ? 'delete' : 'upsert',
        updatedAt: res.record.updatedAt || nowIso,
      });
    }
  }

  for (const remote of remoteHandovers) {
    const res = resolveRecordLwwConflict(localHandoverMap.get(remote.id), remote);
    if (res.winner === 'remote' && res.changed) {
      handoversToPut.push(res.record);
    } else if (res.winner === 'local') {
      outboxResolutionsToRequeue.push({
        table: 'handovers',
        recordId: res.record.id,
        operation: res.record.deletedAt ? 'delete' : 'upsert',
        updatedAt: res.record.updatedAt,
      });
    }
  }

  for (const remote of remoteServiceLogs) {
    const res = resolveRecordLwwConflict(localServiceLogMap.get(remote.id), remote);
    if (res.winner === 'remote' && res.changed) {
      serviceLogsToPut.push(res.record);
    } else if (res.winner === 'local') {
      outboxResolutionsToRequeue.push({
        table: 'serviceLogs',
        recordId: res.record.id,
        operation: res.record.deletedAt ? 'delete' : 'upsert',
        updatedAt: res.record.updatedAt || nowIso,
      });
    }
  }

  if (includeAttachments && remoteAttachmentMetaRows.length > 0) {
    for (const row of remoteAttachmentMetaRows) {
      const meta = rowToAttachmentMeta(row);
      const local = localAttachmentMap.get(meta.id);
      const res = resolveRecordLwwConflict(local, meta);
      if (res.winner === 'local') {
        outboxResolutionsToRequeue.push({
          table: 'attachments',
          recordId: res.record.id,
          operation: res.record.deletedAt ? 'delete' : 'upsert',
          updatedAt: res.record.updatedAt || res.record.capturedAt,
        });
        continue;
      }

      if (meta.deletedAt) {
        if (res.changed) {
          attachmentsToPut.push({ ...res.record, blob: new ArrayBuffer(0), byteSize: 0 });
        }
        continue;
      }

      const needsBlobDownload = !local || !local.blob || local.blob.byteLength === 0;
      if (needsBlobDownload) {
        const storagePath = String(row.storage_path || buildAttachmentStoragePath(uid, meta));
        if (!storagePath) continue;
        const { data: blobData, error: dlErr } = await supabase.storage
          .from(RECEIPT_STORAGE_BUCKET)
          .download(storagePath);
        if (dlErr || !blobData) continue;
        const buffer = await blobData.arrayBuffer();
        attachmentsToPut.push({
          ...res.record,
          blob: buffer,
          byteSize: Number(row.byte_size || buffer.byteLength),
        });
      } else if (res.changed) {
        attachmentsToPut.push({
          ...res.record,
          blob: local.blob,
        });
      }
    }
  }

  await database.transaction(
    'rw',
    [
      database.purchases,
      database.deadlines,
      database.handovers,
      database.serviceLogs,
      database.attachments,
      database.syncOutbox,
    ],
    async () => {
      if (purchasesToPut.length > 0) await database.purchases.bulkPut(purchasesToPut);
      if (deadlinesToPut.length > 0) await database.deadlines.bulkPut(deadlinesToPut);
      if (handoversToPut.length > 0) await database.handovers.bulkPut(handoversToPut);
      if (serviceLogsToPut.length > 0) await database.serviceLogs.bulkPut(serviceLogsToPut);
      if (attachmentsToPut.length > 0) await database.attachments.bulkPut(attachmentsToPut);
      if (outboxResolutionsToRequeue.length > 0) {
        await enqueueOutboxMutations(outboxResolutionsToRequeue, database, nowIso);
      }
    },
  );

  const allRows = [
    ...pRes.data,
    ...dRes.data,
    ...hRes.data,
    ...sRes.data,
    ...remoteAttachmentMetaRows,
  ];
  let nextCursor = cursor;
  for (const row of allRows) {
    const candidate =
      (typeof row.server_updated_at === 'string' && row.server_updated_at) ||
      (typeof row.updated_at === 'string' && row.updated_at) ||
      undefined;
    if (candidate && (!nextCursor || compareIsoTimestamps(candidate, nextCursor) > 0)) {
      nextCursor = candidate;
    }
  }

  const latestState = await getOrCreateBackupState(database);
  await database.reminderBackupState.put({
    ...latestState,
    supabaseUserId: uid,
    supabaseLastSyncAt: nowIso,
    supabaseSyncCursor: nextCursor ?? latestState.supabaseSyncCursor,
  });

  const pulled = allRows.length;
  const applied =
    purchasesToPut.length +
    deadlinesToPut.length +
    handoversToPut.length +
    serviceLogsToPut.length +
    attachmentsToPut.length;

  return {
    pulled,
    applied,
    nextCursor,
    counts: {
      purchases: purchasesToPut.length,
      deadlines: deadlinesToPut.length,
      handovers: handoversToPut.length,
      serviceLogs: serviceLogsToPut.length,
      attachments: attachmentsToPut.length,
    },
  };
}

const activeSyncPromises = new WeakMap<BillSafeDB, Promise<BidirectionalSyncResult>>();

/**
 * Runs outbox push -> cursor pull -> local LWW reconciliation cleanly without overlapping runs.
 */
export async function runBidirectionalSync(
  uid: string,
  options: {
    database?: BillSafeDB;
    includeAttachments?: boolean;
    forceRetry?: boolean;
    fullPull?: boolean;
    nowIso?: string;
    baseBackoffMs?: number;
  } = {},
): Promise<BidirectionalSyncResult> {
  const database = options.database ?? db;
  const inflight = activeSyncPromises.get(database);
  if (inflight) {
    return inflight;
  }

  const task = (async (): Promise<BidirectionalSyncResult> => {
    if (!isSupabaseConfigured() || isOffline()) {
      const remaining = await database.syncOutbox.count();
      return {
        skippedOffline: true,
        push: { pushed: 0, failed: 0, remaining },
        pull: {
          pulled: 0,
          applied: 0,
          counts: {
            purchases: 0,
            deadlines: 0,
            handovers: 0,
            serviceLogs: 0,
            attachments: 0,
          },
        },
      };
    }

    const push = await pushOutboxChanges(uid, options);
    const pull = await pullRemoteChangesSinceCursor(uid, options);
    // If LWW resolution requeued a newer local record over a stale remote row, push it right away
    if ((await database.syncOutbox.count()) > push.remaining) {
      await pushOutboxChanges(uid, options);
    }

    return {
      skippedOffline: false,
      push,
      pull,
      syncedAt: options.nowIso || new Date().toISOString(),
    };
  })();

  activeSyncPromises.set(database, task);
  try {
    return await task;
  } finally {
    activeSyncPromises.delete(database);
  }
}

/**
 * Ensures any local records created offline (before login or before v3) are queued
 * into `syncOutbox` so they sync automatically once authenticated and online.
 */
export async function enqueueUnsyncedLocalRecords(database: BillSafeDB = db): Promise<number> {
  const deviceId = await getOrCreateDeviceId(database);
  const nowIso = new Date().toISOString();
  const [purchases, deadlines, handovers, serviceLogs, attachments] = await Promise.all([
    database.purchases.toArray(),
    database.deadlines.toArray(),
    database.handovers.toArray(),
    database.serviceLogs.toArray(),
    database.attachments.toArray(),
  ]);

  const toQueue: Array<{
    table: SyncableTableName;
    recordId: string;
    operation: 'upsert' | 'delete';
    updatedAt: string;
  }> = [];

  for (const p of purchases) {
    if (!p.serverUpdatedAt) {
      if (!p.deviceId) {
        await database.purchases.put({ ...p, deviceId });
      }
      toQueue.push({
        table: 'purchases',
        recordId: p.id,
        operation: p.deletedAt ? 'delete' : 'upsert',
        updatedAt: p.updatedAt,
      });
    }
  }
  for (const d of deadlines) {
    if (!d.serverUpdatedAt) {
      toQueue.push({
        table: 'deadlines',
        recordId: d.id,
        operation: d.deletedAt ? 'delete' : 'upsert',
        updatedAt: d.updatedAt || nowIso,
      });
    }
  }
  for (const h of handovers) {
    if (!h.serverUpdatedAt) {
      toQueue.push({
        table: 'handovers',
        recordId: h.id,
        operation: h.deletedAt ? 'delete' : 'upsert',
        updatedAt: h.updatedAt,
      });
    }
  }
  for (const s of serviceLogs) {
    if (!s.serverUpdatedAt) {
      toQueue.push({
        table: 'serviceLogs',
        recordId: s.id,
        operation: s.deletedAt ? 'delete' : 'upsert',
        updatedAt: s.updatedAt || nowIso,
      });
    }
  }
  for (const a of attachments) {
    if (!a.serverUpdatedAt) {
      toQueue.push({
        table: 'attachments',
        recordId: a.id,
        operation: a.deletedAt ? 'delete' : 'upsert',
        updatedAt: a.updatedAt || a.capturedAt,
      });
    }
  }

  await enqueueOutboxMutations(toQueue, database, nowIso);
  return toQueue.length;
}
