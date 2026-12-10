import { db, getOrCreateBackupState } from '../../db/schema';
import type {
  AttachmentBlob,
  Deadline,
  PurchaseRecord,
  RepairHandover,
  ServiceLog,
} from '../../db/types';
import { getCurrentSupabaseUser } from './supabaseAuth';
import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';

export const RECEIPT_STORAGE_BUCKET = 'receipt-vault';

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

function purchaseToRow(uid: string, p: PurchaseRecord): Record<string, unknown> {
  return {
    user_id: uid,
    id: p.id,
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
  };
}

function rowToPurchase(row: Record<string, unknown>): PurchaseRecord {
  const out: PurchaseRecord = {
    id: String(row.id),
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
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at || row.created_at),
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

function deadlineToRow(uid: string, d: Deadline, now: string): Record<string, unknown> {
  return {
    user_id: uid,
    id: d.id,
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
    updated_at: now,
  };
}

function rowToDeadline(row: Record<string, unknown>): Deadline {
  const out: Deadline = {
    id: String(row.id),
    purchaseId: String(row.purchase_id),
    type: row.type as Deadline['type'],
    componentLabel: String(row.component_label || 'Warranty'),
    dueDate: String(row.due_date),
    source: row.source as Deadline['source'],
    manuallyOverridden: Boolean(row.manually_overridden),
    status: row.status as Deadline['status'],
  };
  if (typeof row.recurrence_months === 'number') {
    out.recurrenceMonths = row.recurrence_months;
  }
  return out;
}

function handoverToRow(uid: string, h: RepairHandover): Record<string, unknown> {
  return {
    user_id: uid,
    id: h.id,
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
  };
}

function rowToHandover(row: Record<string, unknown>): RepairHandover {
  const out: RepairHandover = {
    id: String(row.id),
    purchaseId: String(row.purchase_id),
    serviceCenterName: String(row.service_center_name || 'Authorized Service Center'),
    dropOffDate: String(row.drop_off_date),
    status: row.status as RepairHandover['status'],
    preHandoverPhotoIds: Array.isArray(row.pre_handover_photo_ids)
      ? (row.pre_handover_photo_ids as string[])
      : [],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at || row.created_at),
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

function serviceLogToRow(uid: string, s: ServiceLog, now: string): Record<string, unknown> {
  return {
    user_id: uid,
    id: s.id,
    purchase_id: s.purchaseId,
    deadline_id: s.deadlineId ?? null,
    serviced_date: s.servicedDate,
    provider_name: s.providerName ?? null,
    cost_minor: typeof s.costMinor === 'number' && Number.isFinite(s.costMinor) ? Math.round(s.costMinor) : null,
    notes: s.notes ?? null,
    attachment_id: s.attachmentId ?? null,
    updated_at: now,
  };
}

function rowToServiceLog(row: Record<string, unknown>): ServiceLog {
  const out: ServiceLog = {
    id: String(row.id),
    purchaseId: String(row.purchase_id),
    servicedDate: String(row.serviced_date),
  };
  if (typeof row.deadline_id === 'string' && row.deadline_id) out.deadlineId = row.deadline_id;
  if (typeof row.provider_name === 'string' && row.provider_name) out.providerName = row.provider_name;
  if (typeof row.cost_minor === 'number') out.costMinor = row.cost_minor;
  if (typeof row.notes === 'string' && row.notes) out.notes = row.notes;
  if (typeof row.attachment_id === 'string' && row.attachment_id) out.attachmentId = row.attachment_id;
  return out;
}

export function buildAttachmentStoragePath(uid: string, att: Pick<AttachmentBlob, 'id' | 'purchaseId'>): string {
  return `${uid}/${att.purchaseId}/${att.id}`;
}

function attachmentToRow(uid: string, att: AttachmentBlob, storagePath: string): Record<string, unknown> {
  return {
    user_id: uid,
    id: att.id,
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
  };
}

async function uploadAttachmentsToStorage(
  uid: string,
  attachments: AttachmentBlob[],
): Promise<number> {
  if (attachments.length === 0) return 0;
  const supabase = getSupabaseClient();
  const metadataRows: Array<Record<string, unknown>> = [];

  const existingSizes = new Map<string, number>();
  try {
    const { data: existingRows } = await supabase
      .from('attachments')
      .select('id, byte_size')
      .eq('user_id', uid);
    if (Array.isArray(existingRows)) {
      for (const row of existingRows as Array<{ id?: unknown; byte_size?: unknown }>) {
        if (typeof row.id === 'string' && typeof row.byte_size === 'number') {
          existingSizes.set(row.id, row.byte_size);
        }
      }
    }
  } catch {
    // Fall back to full upload if pre-check is unavailable
  }

  for (const att of attachments) {
    if (!att.blob || att.blob.byteLength === 0) continue;
    const storagePath = buildAttachmentStoragePath(uid, att);
    const alreadySynced = existingSizes.get(att.id) === att.byteSize;
    if (!alreadySynced) {
      const bytes = new Uint8Array(att.blob);
      const { error: uploadError } = await supabase.storage
        .from(RECEIPT_STORAGE_BUCKET)
        .upload(storagePath, bytes, {
          contentType: att.mimeType || 'application/octet-stream',
          upsert: true,
        });

      if (uploadError) {
        throw new Error(`Storage upload failed for ${att.fileName || att.id}: ${uploadError.message}`);
      }
    }
    metadataRows.push(attachmentToRow(uid, att, storagePath));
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
 * Queries the signed-in user's Supabase Postgres + Storage usage summary.
 */
export async function fetchCloudVaultSummary(uid: string): Promise<CloudVaultSummary> {
  const supabase = getSupabaseClient();
  const [{ data: purchases, error: pErr }, { data: attachments, error: aErr }] = await Promise.all([
    supabase.from('purchases').select('amount_minor').eq('user_id', uid),
    supabase.from('attachments').select('byte_size').eq('user_id', uid),
  ]);

  if (pErr) throw new Error(pErr.message);
  if (aErr) throw new Error(aErr.message);

  const pRows = (purchases || []) as Array<{ amount_minor?: number }>;
  const aRows = (attachments || []) as Array<{ byte_size?: number }>;

  return {
    itemCount: pRows.length,
    totalAmountMinor: pRows.reduce((sum, r) => sum + Number(r.amount_minor || 0), 0),
    attachmentCount: aRows.length,
    totalStorageBytes: aRows.reduce((sum, r) => sum + Number(r.byte_size || 0), 0),
  };
}

/**
 * Full-vault sync to Supabase Postgres + private Storage bucket (`receipt-vault`).
 */
export async function syncVaultToSupabase(
  uid: string,
  options: { includeAttachments?: boolean } = {},
): Promise<CloudSyncResult> {
  const supabase = getSupabaseClient();
  const now = new Date().toISOString();
  const includeAttachments = options.includeAttachments !== false;

  const [purchases, deadlines, handovers, serviceLogs, attachments] = await Promise.all([
    db.purchases.toArray(),
    db.deadlines.toArray(),
    db.handovers.toArray(),
    db.serviceLogs.toArray(),
    includeAttachments ? db.attachments.toArray() : Promise.resolve([]),
  ]);

  if (purchases.length > 0) {
    const { error } = await supabase
      .from('purchases')
      .upsert(purchases.map((p) => purchaseToRow(uid, p)), { onConflict: 'user_id,id' });
    if (error) throw new Error(error.message);
  }

  if (deadlines.length > 0) {
    const { error } = await supabase
      .from('deadlines')
      .upsert(deadlines.map((d) => deadlineToRow(uid, d, now)), { onConflict: 'user_id,id' });
    if (error) throw new Error(error.message);
  }

  if (handovers.length > 0) {
    const { error } = await supabase
      .from('handovers')
      .upsert(handovers.map((h) => handoverToRow(uid, h)), { onConflict: 'user_id,id' });
    if (error) throw new Error(error.message);
  }

  if (serviceLogs.length > 0) {
    const { error } = await supabase
      .from('service_logs')
      .upsert(serviceLogs.map((s) => serviceLogToRow(uid, s, now)), { onConflict: 'user_id,id' });
    if (error) throw new Error(error.message);
  }

  const attachmentsSynced = includeAttachments
    ? await uploadAttachmentsToStorage(uid, attachments)
    : 0;

  const state = await getOrCreateBackupState(db);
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
 * Restores structured vault records from Supabase Postgres and downloads missing
 * receipt photos/PDFs from Supabase Storage (`receipt-vault`) into local Dexie.
 */
export async function restoreVaultFromSupabase(
  uid: string,
  options: { includeAttachments?: boolean } = {},
): Promise<CloudRestoreResult> {
  const supabase = getSupabaseClient();
  const includeAttachments = options.includeAttachments !== false;

  const [purchaseRes, deadlineRes, handoverRes, serviceLogRes, attachmentMetaRes] =
    await Promise.all([
      supabase.from('purchases').select('*').eq('user_id', uid),
      supabase.from('deadlines').select('*').eq('user_id', uid),
      supabase.from('handovers').select('*').eq('user_id', uid),
      supabase.from('service_logs').select('*').eq('user_id', uid),
      includeAttachments
        ? supabase.from('attachments').select('*').eq('user_id', uid)
        : Promise.resolve({ data: [], error: null }),
    ]);

  if (purchaseRes.error) throw new Error(purchaseRes.error.message);
  if (deadlineRes.error) throw new Error(deadlineRes.error.message);
  if (handoverRes.error) throw new Error(handoverRes.error.message);
  if (serviceLogRes.error) throw new Error(serviceLogRes.error.message);
  if (attachmentMetaRes.error) throw new Error(attachmentMetaRes.error.message);

  const remotePurchases = ((purchaseRes.data || []) as Array<Record<string, unknown>>).map(
    rowToPurchase,
  );
  const deadlines = ((deadlineRes.data || []) as Array<Record<string, unknown>>).map(rowToDeadline);
  const remoteHandovers = ((handoverRes.data || []) as Array<Record<string, unknown>>).map(
    rowToHandover,
  );
  const serviceLogs = ((serviceLogRes.data || []) as Array<Record<string, unknown>>).map(
    rowToServiceLog,
  );

  const [existingPurchases, existingHandovers] = await Promise.all([
    db.purchases.toArray(),
    db.handovers.toArray(),
  ]);
  const existingPurchaseMap = new Map(existingPurchases.map((p) => [p.id, p]));
  const existingHandoverMap = new Map(existingHandovers.map((h) => [h.id, h]));

  const purchasesToApply = remotePurchases.filter((remote) => {
    const local = existingPurchaseMap.get(remote.id);
    return !(local?.updatedAt && remote.updatedAt && local.updatedAt > remote.updatedAt);
  });
  const handoversToApply = remoteHandovers.filter((remote) => {
    const local = existingHandoverMap.get(remote.id);
    return !(local?.updatedAt && remote.updatedAt && local.updatedAt > remote.updatedAt);
  });

  const restoredAttachments: AttachmentBlob[] = [];
  if (includeAttachments && Array.isArray(attachmentMetaRes.data)) {
    for (const row of attachmentMetaRes.data as Array<Record<string, unknown>>) {
      const id = String(row.id);
      const existing = await db.attachments.get(id);
      if (existing && existing.blob.byteLength > 0) {
        continue;
      }
      const storagePath = String(row.storage_path || '');
      if (!storagePath) continue;
      const { data: blobData, error: dlErr } = await supabase.storage
        .from(RECEIPT_STORAGE_BUCKET)
        .download(storagePath);
      if (dlErr || !blobData) continue;

      const buffer = await blobData.arrayBuffer();
      const att: AttachmentBlob = {
        id,
        purchaseId: String(row.purchase_id),
        kind: row.kind as AttachmentBlob['kind'],
        mimeType: String(row.mime_type || 'application/octet-stream'),
        byteSize: Number(row.byte_size || buffer.byteLength),
        blob: buffer,
        capturedAt: String(row.captured_at),
      };
      if (typeof row.file_name === 'string' && row.file_name) att.fileName = row.file_name;
      if (typeof row.width === 'number') att.width = row.width;
      if (typeof row.height === 'number') att.height = row.height;
      if (Array.isArray(row.redaction_boxes)) {
        att.redactionBoxes = row.redaction_boxes as AttachmentBlob['redactionBoxes'];
      }
      restoredAttachments.push(att);
    }
  }

  await db.transaction(
    'rw',
    [db.purchases, db.deadlines, db.handovers, db.serviceLogs, db.attachments],
    async () => {
      if (purchasesToApply.length > 0) await db.purchases.bulkPut(purchasesToApply);
      if (deadlines.length > 0) await db.deadlines.bulkPut(deadlines);
      if (handoversToApply.length > 0) await db.handovers.bulkPut(handoversToApply);
      if (serviceLogs.length > 0) await db.serviceLogs.bulkPut(serviceLogs);
      if (restoredAttachments.length > 0) await db.attachments.bulkPut(restoredAttachments);
    },
  );

  const now = new Date().toISOString();
  const state = await getOrCreateBackupState(db);
  await db.reminderBackupState.put({
    ...state,
    supabaseUserId: uid,
    supabaseLastSyncAt: now,
  });

  return {
    purchasesRestored: purchasesToApply.length,
    deadlinesRestored: deadlines.length,
    handoversRestored: handoversToApply.length,
    serviceLogsRestored: serviceLogs.length,
    attachmentsRestored: restoredAttachments.length,
  };
}

/**
 * Best-effort background push when a purchase and its child records/attachments are saved locally.
 */
export function backgroundSyncPurchaseToSupabase(
  purchaseId: string,
  options: { includeAttachments?: boolean } = {},
): void {
  const user = getCurrentSupabaseUser();
  if (!user || !isSupabaseConfigured() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return;
  }

  const includeAttachments = options.includeAttachments !== false;
  void (async () => {
    try {
      const supabase = getSupabaseClient();
      const now = new Date().toISOString();
      const [purchase, deadlines, handovers, serviceLogs, attachments] = await Promise.all([
        db.purchases.get(purchaseId),
        db.deadlines.where('purchaseId').equals(purchaseId).toArray(),
        db.handovers.where('purchaseId').equals(purchaseId).toArray(),
        db.serviceLogs.where('purchaseId').equals(purchaseId).toArray(),
        includeAttachments ? db.attachments.where('purchaseId').equals(purchaseId).toArray() : Promise.resolve([]),
      ]);

      let hasError = false;
      if (purchase) {
        const { error } = await supabase
          .from('purchases')
          .upsert(purchaseToRow(user.uid, purchase), { onConflict: 'user_id,id' });
        if (error) hasError = true;
      }
      if (deadlines.length > 0) {
        const { error } = await supabase
          .from('deadlines')
          .upsert(deadlines.map((d) => deadlineToRow(user.uid, d, now)), { onConflict: 'user_id,id' });
        if (error) hasError = true;
      }
      if (handovers.length > 0) {
        const { error } = await supabase
          .from('handovers')
          .upsert(handovers.map((h) => handoverToRow(user.uid, h)), { onConflict: 'user_id,id' });
        if (error) hasError = true;
      }
      if (serviceLogs.length > 0) {
        const { error } = await supabase
          .from('service_logs')
          .upsert(serviceLogs.map((s) => serviceLogToRow(user.uid, s, now)), {
            onConflict: 'user_id,id',
          });
        if (error) hasError = true;
      }
      if (includeAttachments && attachments.length > 0) {
        await uploadAttachmentsToStorage(user.uid, attachments);
      }

      if (!hasError) {
        const state = await getOrCreateBackupState(db);
        await db.reminderBackupState.put({
          ...state,
          supabaseUserId: user.uid,
          supabaseLastSyncAt: now,
        });
      }
    } catch {
      // Never block offline Dexie mutations
    }
  })();
}

/**
 * Deletes a single purchase, its child rows, and its Storage files from Supabase.
 */
export function backgroundDeletePurchaseFromSupabase(
  purchaseId: string,
  deadlineIds: string[],
  handoverIds: string[],
  serviceLogIds: string[],
  attachmentIds: string[] = [],
): void {
  const user = getCurrentSupabaseUser();
  if (!user || !isSupabaseConfigured() || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return;
  }

  void (async () => {
    try {
      const supabase = getSupabaseClient();
      if (attachmentIds.length > 0) {
        const paths = attachmentIds.map((id) => `${user.uid}/${purchaseId}/${id}`);
        await supabase.storage.from(RECEIPT_STORAGE_BUCKET).remove(paths);
        await supabase
          .from('attachments')
          .delete()
          .eq('user_id', user.uid)
          .in('id', attachmentIds);
      }
      if (serviceLogIds.length > 0) {
        await supabase
          .from('service_logs')
          .delete()
          .eq('user_id', user.uid)
          .in('id', serviceLogIds);
      }
      if (handoverIds.length > 0) {
        await supabase
          .from('handovers')
          .delete()
          .eq('user_id', user.uid)
          .in('id', handoverIds);
      }
      if (deadlineIds.length > 0) {
        await supabase
          .from('deadlines')
          .delete()
          .eq('user_id', user.uid)
          .in('id', deadlineIds);
      }
      await supabase.from('purchases').delete().eq('user_id', user.uid).eq('id', purchaseId);
    } catch {
      // Never block local deletes
    }
  })();
}

/**
 * Attaches Supabase Realtime Postgres Changes listeners for `purchases`, `deadlines`,
 * `handovers`, and `service_logs` scoped to `user_id=eq.${uid}`.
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
          if (existing?.updatedAt && remote.updatedAt && existing.updatedAt > remote.updatedAt) {
            return false;
          }
          if (!existing || JSON.stringify(existing) !== JSON.stringify(remote)) {
            await db.purchases.put(remote);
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
          if (!existing || JSON.stringify(existing) !== JSON.stringify(remote)) {
            await db.deadlines.put(remote);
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
          if (existing?.updatedAt && remote.updatedAt && existing.updatedAt > remote.updatedAt) {
            return false;
          }
          if (!existing || JSON.stringify(existing) !== JSON.stringify(remote)) {
            await db.handovers.put(remote);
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
          if (!existing || JSON.stringify(existing) !== JSON.stringify(remote)) {
            await db.serviceLogs.put(remote);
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
