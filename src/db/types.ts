export type StoreType = 'offline' | 'online';

export type PakkaBillStatus = 'verified' | 'incomplete' | 'kacha_warning' | 'exempt';

export type ItemCategory =
  | 'major_appliance'
  | 'mobile_laptop'
  | 'water_purifier_kitchen'
  | 'power_backup_audio'
  | 'vehicle'
  | 'furniture_mattress'
  | 'other';

export interface SyncMetadata {
  userId?: string;
  deviceId?: string;
  createdAt?: string;
  updatedAt?: string;
  deletedAt?: string | null;
  version?: number;
  serverUpdatedAt?: string;
}

export type SyncableTableName =
  | 'purchases'
  | 'deadlines'
  | 'handovers'
  | 'serviceLogs'
  | 'attachments';

export interface SyncOutboxEntry {
  id: string; // `${table}:${recordId}` coalescing key
  table: SyncableTableName;
  recordId: string;
  operation: 'upsert' | 'delete';
  updatedAt: string;
  queuedAt: string;
  attempts: number;
  nextRetryAt: string;
  lastError?: string;
  status: 'pending' | 'failed';
}

export interface ProtectionPlan {
  providerName: string;
  policyNumber: string;
  claimPhoneOrUrl: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
}

export interface PurchaseRecord extends SyncMetadata {
  id: string;
  productName: string;
  brandId?: string;
  brandName: string;
  category: ItemCategory;
  storeName: string;
  normalizedStoreName: string;
  storeType: StoreType;
  purchaseDate: string; // YYYY-MM-DD (IST)
  mfgDate?: string; // YYYY-MM (informational/fallback only; warranty starts from purchaseDate)
  expectedEndOfLife?: string; // YYYY-MM-DD
  bisRegistrationNumber?: string; // e.g. R-41012345 or CM/L-1234567
  amountMinor: number; // integer paise
  currency: 'INR';
  invoiceNumber?: string;
  sellerGstin?: string;
  pakkaBillStatus: PakkaBillStatus;
  protectionPlan?: ProtectionPlan;
  paymentMode?: string;
  modelNumber?: string;
  serialOrImei?: string;
  notes?: string;
  tags: string[];
  duplicateFlag: boolean;
  createdAt: string;
  updatedAt: string;
}

export type AttachmentKind =
  | 'invoice'
  | 'warranty_card'
  | 'serial_photo'
  | 'installation_report'
  | 'job_card'
  | 'handover_photo'
  | 'rejection_letter'
  | 'pdf_invoice'
  | 'box_rating_plate';

export interface RedactionBox {
  x: number; // normalized 0..1 or canvas px depending on context; stored normalized 0..1
  y: number;
  width: number;
  height: number;
}

export interface AttachmentBlob extends SyncMetadata {
  id: string;
  purchaseId: string;
  kind: AttachmentKind;
  mimeType: string;
  fileName?: string;
  width?: number;
  height?: number;
  byteSize: number;
  blob: ArrayBuffer;
  redactionBoxes?: RedactionBox[];
  capturedAt: string; // UTC ISO
}

export type DeadlineType =
  | 'return'
  | 'warranty'
  | 'extended_warranty'
  | 'amc'
  | 'service'
  | 'renewal';

export type DeadlineStatus = 'active' | 'completed' | 'expired';

export interface Deadline extends SyncMetadata {
  id: string;
  purchaseId: string;
  type: DeadlineType;
  componentLabel: string;
  dueDate: string; // YYYY-MM-DD
  recurrenceMonths?: number;
  source: 'preset' | 'manual' | 'ocr' | 'service_cycle';
  manuallyOverridden: boolean;
  status: DeadlineStatus;
}

export type RepairHandoverStatus =
  | 'in_repair'
  | 'resolved'
  | 'claim_rejected'
  | 'escalated_nodal'
  | 'escalated_nch'
  | 'escalated_ejagriti';

export interface RepairHandover extends SyncMetadata {
  id: string;
  purchaseId: string;
  ticketNumber?: string;
  serviceCenterName: string;
  dropOffDate: string; // YYYY-MM-DD
  promisedDate?: string; // YYYY-MM-DD
  rejectionDate?: string; // YYYY-MM-DD
  status: RepairHandoverStatus;
  preHandoverPhotoIds: string[];
  jobCardAttachmentId?: string;
  rejectionReason?: string;
  nchDocketNumber?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ServiceLog extends SyncMetadata {
  id: string;
  purchaseId: string;
  deadlineId?: string;
  servicedDate: string; // YYYY-MM-DD
  providerName?: string;
  costMinor?: number;
  notes?: string;
  attachmentId?: string;
}

export interface BrandSupport {
  brandId: string;
  displayName: string;
  category: ItemCategory;
  aliases: string[];
  tollFreeNumber?: string;
  whatsappSupportUrl?: string;
  serviceLocatorUrl?: string;
  nodalOfficerEmail?: string;
  grievancePortalUrl?: string;
  verifiedAt: string; // YYYY-MM-DD
  version: string;
}

export interface ReminderBackupState {
  id: 'singleton';
  deviceId?: string;
  userName?: string;
  userPhone?: string;
  loggedInAt?: string;
  lastIcsExportAt?: string;
  lastZipExportAt?: string;
  driveConnected: boolean;
  driveFileId?: string;
  driveRevision?: string;
  lastDriveSyncAt?: string;
  supabaseUserId?: string;
  supabaseLastSyncAt?: string;
  supabaseSyncCursor?: string;
  forwardingEmail: string;
  onboardingCompleted: boolean;
  whatsappSyncToken?: string;
  remindersEnabled?: boolean;
  reminderLeadDays?: number[];
  consumableNudgesEnabled?: boolean;
  reminderPermissionStatus?: 'unknown' | 'granted' | 'denied' | 'calendar_fallback';
  reminderPermissionExplainedAt?: string;
  lastRescheduledAt?: string;
  lastRescheduledAppVersion?: string;
  storagePersisted?: boolean;
  storageCheckedAt?: string;
  backupReminderDismissedAt?: string;
  appLockEnabled?: boolean;
  appLockMode?: 'pin' | 'biometric';
  appLockPinHash?: string;
  appLockPinSalt?: string;
  appLockTimeoutSeconds?: number;
  keepOriginalImages?: boolean;
  crashReportingEnabled?: boolean;
}
