import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  FileText,
  Info,
  ShieldCheck,
  ScanLine,
  Trash2,
  Sparkles,
  QrCode,
  Upload,
  X,
} from 'lucide-react';
import { db, getOrCreateBackupState, getOrCreateDeviceId } from '../../db/schema';
import type {
  AttachmentBlob,
  AttachmentKind,
  Deadline,
  ItemCategory,
  PurchaseRecord,
  StoreType,
  SyncableTableName,
} from '../../db/types';
import { createUuid, formatInrFromPaise, paiseFromRupees } from '../../lib/inr';
import { todayIstDateString } from '../../lib/date';
import { evaluatePakkaBill } from '../pakkabill/validator';
import { analyzeLifecycleLabel } from './lifecycleScanner';
import {
  CATEGORY_PRESETS,
  buildDefaultDeadlines,
  resolveDeadlineStatus,
} from '../deadlines/engine';
import { findBrandInCatalog } from '../claims/brandCatalog';
import { getCurrentSupabaseUser } from '../supabase/supabaseAuth';
import { enqueueOutboxMutations, stampSyncMetadata } from '../supabase/syncEngine';
import { rescheduleAllLocalReminders } from '../reminders/notificationScheduler';
import { prepareFileForVault } from './imageCompression';
import {
  assessGstinInput,
  parseIndianInvoiceText,
  type FieldConfidence,
  type FieldConfidenceHint,
  type InvoiceOcrExtraction,
  type ReviewFieldKey,
} from './ocrParser';
import { runDocumentOcr, type OcrLanguage } from './ocrRunner';
import { GlassCard, StatusTag } from '../../components';

export interface PendingAttachmentDraft {
  id: string;
  kind: AttachmentKind;
  mimeType: string;
  fileName: string;
  byteSize: number;
  width?: number;
  height?: number;
  buffer: ArrayBuffer;
  sourceFile?: File;
  existing?: boolean;
  capturedAt?: string;
}

type ConfidenceFieldKey =
  | 'productName'
  | 'brandName'
  | 'category'
  | 'storeName'
  | 'purchaseDate'
  | 'amountRupees'
  | 'invoiceNumber'
  | 'sellerGstin'
  | 'modelNumber'
  | 'serialOrImei'
  | 'paymentMode';

type EditableFieldKey =
  | ConfidenceFieldKey
  | 'storeType'
  | 'mfgDate'
  | 'bisReg'
  | 'labelText'
  | 'hasTaxBreakup';

interface AttachmentScanJob {
  status: 'queued' | 'scanning' | 'done' | 'error';
  percent: number;
  message: string;
  scanMode: 'bill' | 'thermal' | 'box_label';
  language?: OcrLanguage;
  filledCount?: number;
  durationMs?: number;
}

const CONFIDENCE_RANK: Record<FieldConfidence, number> = {
  low: 1,
  medium: 2,
  high: 3,
};

const ConfidenceChip: React.FC<{ level?: FieldConfidence; missing?: boolean }> = ({
  level,
  missing,
}) => {
  if (missing) {
    return <StatusTag tone="coral">Missing</StatusTag>;
  }
  if (!level) return null;
  const tone = level === 'high' ? 'mint' : level === 'medium' ? 'amber' : 'lavender';
  return (
    <StatusTag tone={tone}>
      {level === 'high' ? 'High' : level === 'medium' ? 'Med' : 'Low'}
    </StatusTag>
  );
};

function normalizeSavedPaymentMode(raw?: string): string {
  const trimmed = raw?.trim() || '';
  if (!trimmed) return '';
  return /^cash$/i.test(trimmed) ? 'Cash' : 'Online';
}

function buildDraftsFromExisting(
  existingAttachments?: AttachmentBlob[],
): PendingAttachmentDraft[] {
  return (existingAttachments ?? []).map((att) => ({
    id: att.id,
    kind: att.kind,
    mimeType: att.mimeType,
    fileName: att.fileName || `${att.kind.replace(/_/g, '-')}`,
    byteSize: att.byteSize,
    width: att.width,
    height: att.height,
    buffer: att.blob,
    sourceFile:
      att.blob && att.blob.byteLength > 0
        ? new File([att.blob], att.fileName || `${att.kind}.bin`, { type: att.mimeType })
        : undefined,
    existing: true,
    capturedAt: att.capturedAt,
  }));
}

const ALL_BILL_FORMATS_ACCEPT =
  'image/*,application/pdf,.pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,.bmp,.gif,.tif,.tiff,.txt,.csv,.html,.htm,.xml,.json,.doc,.docx';

interface CaptureVerifyScreenProps {
  userName?: string;
  autoStartCamera?: boolean;
  initialSharedFiles?: File[];
  initialSharedNote?: string;
  onClearSharedFiles?: () => void;
  editingPurchase?: PurchaseRecord;
  existingAttachments?: AttachmentBlob[];
  existingDeadlines?: Deadline[];
  onSaved: (purchaseId: string) => void | Promise<void>;
  onClose?: () => void;
}

export const CaptureVerifyScreen: React.FC<CaptureVerifyScreenProps> = ({
  userName,
  autoStartCamera = false,
  initialSharedFiles,
  initialSharedNote,
  onClearSharedFiles,
  editingPurchase,
  existingAttachments,
  existingDeadlines,
  onSaved,
  onClose,
}) => {
  const isEditing = Boolean(editingPurchase);
  const [scanMode, setScanMode] = useState<'bill' | 'box_label'>('bill');
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraStatus, setCameraStatus] = useState<'idle' | 'starting' | 'streaming'>('idle');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<PendingAttachmentDraft[]>(() =>
    buildDraftsFromExisting(existingAttachments),
  );
  const [attachmentKind, setAttachmentKind] = useState<AttachmentKind>('invoice');

  const [productName, setProductName] = useState(editingPurchase?.productName ?? '');
  const [brandName, setBrandName] = useState(
    editingPurchase?.brandName && editingPurchase.brandName !== 'Other'
      ? editingPurchase.brandName
      : '',
  );
  const [category, setCategory] = useState<ItemCategory>(
    editingPurchase?.category ?? 'major_appliance',
  );
  const [storeName, setStoreName] = useState(editingPurchase?.storeName ?? '');
  const [storeType, setStoreType] = useState<StoreType>(
    editingPurchase?.storeType ?? 'offline',
  );
  const [purchaseDate, setPurchaseDate] = useState(
    editingPurchase?.purchaseDate ?? todayIstDateString(),
  );
  const [amountRupees, setAmountRupees] = useState(
    editingPurchase ? String(Number((editingPurchase.amountMinor / 100).toFixed(2))) : '',
  );
  const [invoiceNumber, setInvoiceNumber] = useState(editingPurchase?.invoiceNumber ?? '');
  const [sellerGstin, setSellerGstin] = useState(editingPurchase?.sellerGstin ?? '');
  const [paymentMode, setPaymentMode] = useState(
    normalizeSavedPaymentMode(editingPurchase?.paymentMode),
  );
  const [hasTaxBreakup, setHasTaxBreakup] = useState(
    editingPurchase
      ? editingPurchase.pakkaBillStatus === 'verified' || Boolean(editingPurchase.sellerGstin)
      : true,
  );
  const [isExempt, setIsExempt] = useState(
    editingPurchase?.pakkaBillStatus === 'exempt',
  );

  // OCR & Barcode Scanner state (supports concurrent per-attachment scans)
  const [ocrLanguage, setOcrLanguage] = useState<OcrLanguage>('eng');
  const [thermalBoost, setThermalBoost] = useState(false);
  const [scanJobs, setScanJobs] = useState<Record<string, AttachmentScanJob>>({});
  const [ocrNote, setOcrNote] = useState<string | null>(null);
  const [hasScannedOcr, setHasScannedOcr] = useState(false);
  const [detectedBarcodes, setDetectedBarcodes] = useState<string[]>([]);
  const [fieldConfidence, setFieldConfidence] = useState<
    Partial<Record<ConfidenceFieldKey, FieldConfidence>>
  >({});
  const [reviewHints, setReviewHints] = useState<
    Partial<Record<ReviewFieldKey, FieldConfidenceHint>>
  >({});

  // Box / Rating-Plate Lifecycle fields
  const [labelText, setLabelText] = useState('');
  const [mfgDate, setMfgDate] = useState(editingPurchase?.mfgDate ?? '');
  const [bisReg, setBisReg] = useState(editingPurchase?.bisRegistrationNumber ?? '');
  const [modelNumber, setModelNumber] = useState(editingPurchase?.modelNumber ?? '');
  const [serialOrImei, setSerialOrImei] = useState(editingPurchase?.serialOrImei ?? '');

  // Third-Party Extended Warranty / Protection Plan
  const [addProtection, setAddProtection] = useState(
    Boolean(editingPurchase?.protectionPlan),
  );
  const [protProvider, setProtProvider] = useState(
    editingPurchase?.protectionPlan?.providerName ?? 'Onsitego',
  );
  const [protPolicy, setProtPolicy] = useState(
    editingPurchase?.protectionPlan?.policyNumber ?? '',
  );
  const [protHelpline, setProtHelpline] = useState(
    editingPurchase?.protectionPlan?.claimPhoneOrUrl ?? '',
  );
  const [protEndDate, setProtEndDate] = useState(
    editingPurchase?.protectionPlan?.endDate ?? '',
  );

  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [autofillSummary, setAutofillSummary] = useState<{
    count: number;
    labels: string[];
  } | null>(null);

  const manualEditsRef = useRef<Set<EditableFieldKey>>(
    new Set(
      editingPurchase
        ? ([
            editingPurchase.productName && 'productName',
            editingPurchase.brandName && editingPurchase.brandName !== 'Other' && 'brandName',
            'category',
            editingPurchase.storeName && 'storeName',
            'storeType',
            editingPurchase.purchaseDate && 'purchaseDate',
            'amountRupees',
            editingPurchase.invoiceNumber && 'invoiceNumber',
            editingPurchase.sellerGstin && 'sellerGstin',
            editingPurchase.paymentMode && 'paymentMode',
            editingPurchase.modelNumber && 'modelNumber',
            editingPurchase.serialOrImei && 'serialOrImei',
            editingPurchase.mfgDate && 'mfgDate',
            editingPurchase.bisRegistrationNumber && 'bisReg',
          ].filter(Boolean) as EditableFieldKey[])
        : [],
    ),
  );
  const fieldConfidenceRef = useRef<Partial<Record<ConfidenceFieldKey, FieldConfidence>>>({});
  const activeAttachmentIdsRef = useRef<Set<string>>(
    new Set((existingAttachments ?? []).map((a) => a.id)),
  );
  const activeScanCountRef = useRef(0);
  const autoScrolledRef = useRef(false);
  const detailsSectionRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mountedRef = useRef(true);
  const defaultPurchaseDateRef = useRef(editingPurchase ? '' : todayIstDateString());

  const stopLiveCamera = useCallback(() => {
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraOpen(false);
    setCameraStatus('idle');
  }, []);

  const startLiveCamera = useCallback(async (fromAutoStart = false) => {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setCameraOpen(false);
      setCameraStatus('idle');
      if (!fromAutoStart) {
        setCameraError('Live camera preview is unavailable here. Tap Snap or Add files below.');
      }
      return;
    }
    setCameraError(null);
    setCameraStatus('starting');
    setCameraOpen(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      if (!mountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        try {
          await videoRef.current.play();
        } catch {
          // Ignore autoplay/play restrictions; user can still capture or use Snap
        }
      }
      setCameraStatus('streaming');
    } catch {
      if (!mountedRef.current) return;
      setCameraOpen(false);
      setCameraStatus('idle');
      setCameraError('Camera access was blocked or unavailable. Tap Snap or Add files below.');
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (cameraOpen && videoRef.current && mediaStreamRef.current) {
      if (videoRef.current.srcObject !== mediaStreamRef.current) {
        videoRef.current.srcObject = mediaStreamRef.current;
      }
      try {
        void Promise.resolve(videoRef.current.play()).catch(() => undefined);
      } catch {
        // Ignore synchronous play errors in headless environments
      }
    }
  }, [cameraOpen, cameraStatus]);

  useEffect(() => {
    if (
      autoStartCamera &&
      !isEditing &&
      (!initialSharedFiles || initialSharedFiles.length === 0)
    ) {
      void startLiveCamera(true);
    }
    // Run on mount / explicit autoStartCamera activation
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStartCamera, isEditing]);

  // Always hold latest form state so async concurrent OCR never checks stale closures
  const latestFormRef = useRef({
    productName,
    brandName,
    category,
    storeName,
    storeType,
    purchaseDate,
    amountRupees,
    invoiceNumber,
    sellerGstin,
    paymentMode,
    modelNumber,
    serialOrImei,
    labelText,
    mfgDate,
    bisReg,
  });
  latestFormRef.current = {
    productName,
    brandName,
    category,
    storeName,
    storeType,
    purchaseDate,
    amountRupees,
    invoiceNumber,
    sellerGstin,
    paymentMode,
    modelNumber,
    serialOrImei,
    labelText,
    mfgDate,
    bisReg,
  };

  const markManualEdit = (key: EditableFieldKey, value?: string) => {
    if (value !== undefined && !value.trim()) {
      manualEditsRef.current.delete(key);
    } else {
      manualEditsRef.current.add(key);
    }
  };

  const scrollToDetails = () => {
    detailsSectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  };

  const applyOcrExtraction = (
    ext: InvoiceOcrExtraction,
    rawText: string,
    forceOverwrite = false,
  ): string[] => {
    const latest = latestFormRef.current;
    const prevConf = fieldConfidenceRef.current;
    const nextConf: Partial<Record<ConfidenceFieldKey, FieldConfidence>> = { ...prevConf };
    const filledLabels: string[] = [];

    if (forceOverwrite) {
      manualEditsRef.current.clear();
    }

    const canAutofill = (
      key: EditableFieldKey,
      currentlyEmpty: boolean,
      incomingConf?: FieldConfidence,
    ) => {
      if (forceOverwrite) return true;
      if (currentlyEmpty) return true;
      if (manualEditsRef.current.has(key)) return false;
      if (!incomingConf) return true;
      const existingConf = prevConf[key as ConfidenceFieldKey];
      if (!existingConf) return true;
      return CONFIDENCE_RANK[incomingConf] >= CONFIDENCE_RANK[existingConf];
    };

    if (
      ext.productName &&
      canAutofill('productName', !latest.productName.trim(), ext.productName.confidence)
    ) {
      setProductName(ext.productName.value);
      latestFormRef.current.productName = ext.productName.value;
      manualEditsRef.current.delete('productName');
      nextConf.productName = ext.productName.confidence;
      filledLabels.push('Product');
    }
    if (
      ext.brandName &&
      canAutofill('brandName', !latest.brandName.trim(), ext.brandName.confidence)
    ) {
      setBrandName(ext.brandName.value);
      latestFormRef.current.brandName = ext.brandName.value;
      manualEditsRef.current.delete('brandName');
      nextConf.brandName = ext.brandName.confidence;
      filledLabels.push('Brand');
    }
    if (
      ext.category &&
      canAutofill('category', !prevConf.category, ext.category.confidence)
    ) {
      setCategory(ext.category.value);
      latestFormRef.current.category = ext.category.value;
      manualEditsRef.current.delete('category');
      nextConf.category = ext.category.confidence;
      filledLabels.push('Category');
    }
    if (
      ext.storeName &&
      canAutofill('storeName', !latest.storeName.trim(), ext.storeName.confidence)
    ) {
      setStoreName(ext.storeName.value);
      latestFormRef.current.storeName = ext.storeName.value;
      manualEditsRef.current.delete('storeName');
      nextConf.storeName = ext.storeName.confidence;
      filledLabels.push('Store');
    }
    if (
      ext.storeType &&
      canAutofill('storeType', !latest.storeName.trim(), ext.storeType.confidence)
    ) {
      setStoreType(ext.storeType.value);
      latestFormRef.current.storeType = ext.storeType.value;
      manualEditsRef.current.delete('storeType');
    }
    if (
      ext.purchaseDate &&
      /^\d{4}-\d{2}-\d{2}$/.test(ext.purchaseDate.value) &&
      canAutofill(
        'purchaseDate',
        latest.purchaseDate === defaultPurchaseDateRef.current,
        ext.purchaseDate.confidence,
      )
    ) {
      setPurchaseDate(ext.purchaseDate.value);
      latestFormRef.current.purchaseDate = ext.purchaseDate.value;
      manualEditsRef.current.delete('purchaseDate');
      nextConf.purchaseDate = ext.purchaseDate.confidence;
      filledLabels.push('Date');
    }
    if (
      ext.amountRupees &&
      canAutofill('amountRupees', !latest.amountRupees.trim(), ext.amountRupees.confidence)
    ) {
      setAmountRupees(ext.amountRupees.value);
      latestFormRef.current.amountRupees = ext.amountRupees.value;
      manualEditsRef.current.delete('amountRupees');
      nextConf.amountRupees = ext.amountRupees.confidence;
      filledLabels.push('Amount');
    }
    if (
      ext.invoiceNumber &&
      canAutofill('invoiceNumber', !latest.invoiceNumber.trim(), ext.invoiceNumber.confidence)
    ) {
      setInvoiceNumber(ext.invoiceNumber.value);
      latestFormRef.current.invoiceNumber = ext.invoiceNumber.value;
      manualEditsRef.current.delete('invoiceNumber');
      nextConf.invoiceNumber = ext.invoiceNumber.confidence;
      filledLabels.push('Invoice No');
    }
    if (
      ext.sellerGstin &&
      canAutofill('sellerGstin', !latest.sellerGstin.trim(), ext.sellerGstin.confidence)
    ) {
      setSellerGstin(ext.sellerGstin.value);
      latestFormRef.current.sellerGstin = ext.sellerGstin.value;
      manualEditsRef.current.delete('sellerGstin');
      nextConf.sellerGstin = ext.sellerGstin.confidence;
      filledLabels.push('GSTIN');
    }
    if (
      ext.paymentMode &&
      canAutofill('paymentMode', !latest.paymentMode.trim(), ext.paymentMode.confidence)
    ) {
      const normalizedMode = /^cash$/i.test(ext.paymentMode.value.trim()) ? 'Cash' : 'Online';
      setPaymentMode(normalizedMode);
      latestFormRef.current.paymentMode = normalizedMode;
      manualEditsRef.current.delete('paymentMode');
      nextConf.paymentMode = ext.paymentMode.confidence;
      filledLabels.push('Payment');
    }
    if (
      ext.modelNumber &&
      canAutofill('modelNumber', !latest.modelNumber.trim(), ext.modelNumber.confidence)
    ) {
      setModelNumber(ext.modelNumber.value);
      latestFormRef.current.modelNumber = ext.modelNumber.value;
      manualEditsRef.current.delete('modelNumber');
      nextConf.modelNumber = ext.modelNumber.confidence;
      filledLabels.push('Model');
    }
    if (
      ext.serialOrImei &&
      canAutofill('serialOrImei', !latest.serialOrImei.trim(), ext.serialOrImei.confidence)
    ) {
      setSerialOrImei(ext.serialOrImei.value);
      latestFormRef.current.serialOrImei = ext.serialOrImei.value;
      manualEditsRef.current.delete('serialOrImei');
      nextConf.serialOrImei = ext.serialOrImei.confidence;
      filledLabels.push('Serial/IMEI');
    }
    if (ext.hasTaxMention && canAutofill('hasTaxBreakup', false)) {
      setHasTaxBreakup(true);
    }
    if (rawText && (forceOverwrite || !latest.labelText.trim())) {
      const nextLabel = latest.labelText.trim() && !forceOverwrite
        ? latest.labelText
        : rawText.slice(0, 600);
      setLabelText(nextLabel);
      latestFormRef.current.labelText = nextLabel;
    } else if (rawText && !manualEditsRef.current.has('labelText')) {
      const mergedLabel = `${latest.labelText.trim()}\n---\n${rawText}`.slice(0, 1200);
      setLabelText(mergedLabel);
      latestFormRef.current.labelText = mergedLabel;
    }
    if (ext.lifecycle.mfgDate && canAutofill('mfgDate', !latest.mfgDate)) {
      setMfgDate(ext.lifecycle.mfgDate);
      latestFormRef.current.mfgDate = ext.lifecycle.mfgDate;
    }
    if (
      ext.lifecycle.bisRegistrationNumber &&
      canAutofill('bisReg', !latest.bisReg.trim())
    ) {
      setBisReg(ext.lifecycle.bisRegistrationNumber);
      latestFormRef.current.bisReg = ext.lifecycle.bisRegistrationNumber;
    }
    if (ext.barcodes.length > 0) {
      setDetectedBarcodes((prev) => Array.from(new Set([...prev, ...ext.barcodes])));
    }

    fieldConfidenceRef.current = nextConf;
    setFieldConfidence(nextConf);
    if (ext.confidenceHints) {
      setReviewHints(ext.confidenceHints);
    }
    setHasScannedOcr(true);

    const totalAutofilled = Object.keys(nextConf).length;
    if (totalAutofilled > 0 || filledLabels.length > 0) {
      setAutofillSummary((prev) => ({
        count: Math.max(totalAutofilled, filledLabels.length),
        labels: Array.from(new Set([...(prev?.labels ?? []), ...filledLabels])),
      }));
    }
    return filledLabels;
  };

  const resolveEffectiveOcrMode = (
    baseMode: 'bill' | 'box_label' = scanMode,
    useThermal = thermalBoost,
  ): 'bill' | 'thermal' | 'box_label' => {
    if (baseMode === 'box_label') return 'box_label';
    return useThermal ? 'thermal' : 'bill';
  };

  const runOcrForAttachment = async (
    attachmentId: string,
    file: File,
    options?: {
      forceOverwrite?: boolean;
      mode?: 'bill' | 'thermal' | 'box_label';
      language?: OcrLanguage;
      displayFileName?: string;
    },
  ) => {
    const mode = options?.mode ?? resolveEffectiveOcrMode();
    const language = options?.language ?? ocrLanguage;
    const forceOverwrite = options?.forceOverwrite ?? false;
    const displayFileName = options?.displayFileName || file.name;
    activeAttachmentIdsRef.current.add(attachmentId);
    activeScanCountRef.current += 1;

    setScanJobs((prev) => ({
      ...prev,
      [attachmentId]: {
        status: 'scanning',
        percent: 8,
        message: 'Preparing scan...',
        scanMode: mode,
        language,
      },
    }));

    try {
      const res = await runDocumentOcr(
        file,
        (percent, status) => {
          if (!activeAttachmentIdsRef.current.has(attachmentId)) return;
          setScanJobs((prev) => ({
            ...prev,
            [attachmentId]: {
              status: percent >= 100 ? 'done' : 'scanning',
              percent,
              message: status,
              scanMode: mode,
              language,
            },
          }));
        },
        { mode, language },
      );

      // Ignore result if user removed this attachment while it was scanning
      if (!activeAttachmentIdsRef.current.has(attachmentId)) return;

      const filled = applyOcrExtraction(res.extraction, res.rawText, forceOverwrite);
      setScanJobs((prev) => ({
        ...prev,
        [attachmentId]: {
          status: 'done',
          percent: 100,
          message:
            filled.length > 0
              ? `${filled.length} field(s) extracted`
              : res.barcodes.length > 0
                ? `${res.barcodes.length} barcode(s)`
                : 'Scanned',
          scanMode: mode,
          language: res.language,
          filledCount: filled.length,
          durationMs: res.durationMs,
        },
      }));

      if (res.note) {
        setOcrNote(
          filled.length > 0
            ? `${res.note} Auto-filled ${filled.length} detail(s) in Purchase & Warranty Details.`
            : res.note,
        );
      } else if (res.source !== 'fallback_empty') {
        const sourceLabel =
          res.source === 'pdf_text'
            ? 'Digital PDF'
            : res.source === 'barcode_only'
              ? 'Barcode'
              : 'Camera OCR';
        setOcrNote(
          filled.length > 0
            ? `Auto-filled ${filled.length} detail(s) (${filled.join(', ')}) into Purchase & Warranty Details via ${sourceLabel}${res.barcodes.length ? ` + ${res.barcodes.length} barcode(s)` : ''} in ${(res.durationMs / 1000).toFixed(1)}s.`
            : `Scanned ${displayFileName} via ${sourceLabel} in ${(res.durationMs / 1000).toFixed(1)}s — review or enter missing fields below.`,
        );
      }

      if (filled.length > 0 && activeScanCountRef.current <= 1 && !autoScrolledRef.current) {
        autoScrolledRef.current = true;
        scrollToDetails();
      }
    } catch {
      if (!activeAttachmentIdsRef.current.has(attachmentId)) return;
      setScanJobs((prev) => ({
        ...prev,
        [attachmentId]: {
          status: 'error',
          percent: 0,
          message: 'Scan failed — enter details manually',
          scanMode: mode,
          language,
        },
      }));
    } finally {
      activeScanCountRef.current = Math.max(0, activeScanCountRef.current - 1);
    }
  };

  useEffect(() => {
    const hasNote = Boolean(initialSharedNote);
    const hasFiles = Boolean(initialSharedFiles && initialSharedFiles.length > 0);
    if (!hasNote && !hasFiles) return;

    if (initialSharedNote) {
      setProductName((prev) => prev || initialSharedNote.slice(0, 80));
    }

    if (hasFiles && initialSharedFiles) {
      (async () => {
        const incoming = initialSharedFiles.slice(0, 6);
        const backupState = await getOrCreateBackupState(db);
        const keepOriginal = Boolean(backupState.keepOriginalImages);
        const prepared: PendingAttachmentDraft[] = [];
        const existingNames = attachments.map((a) => a.fileName);
        for (const file of incoming) {
          const item = await prepareFileForVault(file, {
            userName,
            existingNames: [...existingNames, ...prepared.map((p) => p.fileName)],
            keepOriginal,
          });
          const id = createUuid();
          activeAttachmentIdsRef.current.add(id);
          prepared.push({
            id,
            kind: file.type === 'application/pdf' ? 'pdf_invoice' : 'invoice',
            sourceFile: file,
            ...item,
          });
        }
        setAttachments((prev) => [...prev, ...prepared].slice(0, 6));
        onClearSharedFiles?.();
        // Scan all shared files concurrently
        prepared.forEach((draft) => {
          if (draft.sourceFile) {
            void runOcrForAttachment(draft.id, draft.sourceFile, {
              mode: scanMode,
              displayFileName: draft.fileName,
            });
          }
        });
      })();
    } else {
      onClearSharedFiles?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSharedFiles, initialSharedNote, onClearSharedFiles]);

  const handleFilesSelected = async (files: FileList | File[] | null) => {
    const incoming = files ? Array.from(files) : [];
    if (incoming.length === 0) return;

    // Reserve attachment slots immediately so rapid back-to-back camera snaps never collide
    const remaining = Math.max(0, 6 - activeAttachmentIdsRef.current.size);
    const list = incoming.slice(0, remaining);
    if (list.length === 0) return;

    const currentMode = scanMode;
    const assigned = list.map((file) => {
      const id = createUuid();
      activeAttachmentIdsRef.current.add(id);
      return { id, file };
    });

    const backupState = await getOrCreateBackupState(db);
    const keepOriginal = Boolean(backupState.keepOriginalImages);
    const drafts: PendingAttachmentDraft[] = [];
    const existingNames = attachments.map((a) => a.fileName);
    for (const { id, file: f } of assigned) {
      const prep = await prepareFileForVault(f, {
        userName,
        existingNames: [...existingNames, ...drafts.map((d) => d.fileName)],
        keepOriginal,
      });
      const defaultKind =
        currentMode === 'box_label' && attachmentKind === 'invoice'
          ? 'box_rating_plate'
          : f.type === 'application/pdf' && attachmentKind === 'invoice'
            ? 'pdf_invoice'
            : attachmentKind;
      drafts.push({
        id,
        kind: defaultKind,
        sourceFile: f,
        ...prep,
      });
    }

    setAttachments((prev) => [...prev, ...drafts].slice(0, 6));

    // Launch all selected/captured scans simultaneously without blocking subsequent camera snaps
    drafts.forEach((draft) => {
      if (draft.sourceFile) {
        void runOcrForAttachment(draft.id, draft.sourceFile, {
          mode: currentMode,
          displayFileName: draft.fileName,
        });
      }
    });
  };

  const handleAnalyzeBoxLabel = () => {
    const parsed = parseIndianInvoiceText(labelText);
    const filled = applyOcrExtraction(parsed, labelText, false);
    const analysis = analyzeLifecycleLabel({
      rawText: labelText,
      mfgDate: mfgDate || undefined,
      purchaseDate,
      category,
    });
    if (analysis.mfgDate) setMfgDate(analysis.mfgDate);
    if (analysis.bisRegistrationNumber) setBisReg(analysis.bisRegistrationNumber);
    if (analysis.modelNumber && canFillValue(modelNumber, 'modelNumber')) {
      setModelNumber(analysis.modelNumber);
    }
    if (analysis.serialOrImei && canFillValue(serialOrImei, 'serialOrImei')) {
      setSerialOrImei(analysis.serialOrImei);
    }
    if (filled.length > 0) {
      setOcrNote(
        `Auto-filled ${filled.length} detail(s) (${filled.join(', ')}) into Purchase & Warranty Details from label text.`,
      );
      scrollToDetails();
    }
  };

  function canFillValue(currentVal: string, key: EditableFieldKey): boolean {
    return !currentVal.trim() || !manualEditsRef.current.has(key);
  }

  const amountMinor = paiseFromRupees(amountRupees);
  const pakkaAssessment = evaluatePakkaBill({
    amountMinor,
    sellerGstin,
    invoiceNumber,
    storeName,
    purchaseDate,
    hasTaxMention: hasTaxBreakup,
    isExemptOrSecondhand: isExempt,
  });

  const lifecyclePreview = analyzeLifecycleLabel({
    rawText: labelText,
    mfgDate: mfgDate || undefined,
    purchaseDate,
    category,
  });

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const missingRequired: string[] = [];
    if (!productName.trim()) missingRequired.push('Product Name');
    if (!storeName.trim()) missingRequired.push('Seller Name');
    if (!paymentMode.trim()) missingRequired.push('Payment Mode');
    if (
      !amountRupees.trim() ||
      Number.isNaN(Number(amountRupees)) ||
      Number(amountRupees) < 0
    ) {
      missingRequired.push('Amount');
    }
    if (missingRequired.length > 0) {
      setValidationError(`Please fill mandatory details: ${missingRequired.join(', ')}.`);
      return;
    }
    setValidationError(null);

    setSaving(true);
    try {
      const effectivePurchaseDate = purchaseDate.trim() || todayIstDateString();
      const normalizedStore = storeName.trim().toLowerCase();
      const existing = await db.purchases
        .where('normalizedStoreName')
        .equals(normalizedStore)
        .toArray();
      const isDup = existing.some(
        (item) =>
          !item.deletedAt &&
          item.id !== editingPurchase?.id &&
          ((invoiceNumber.trim() && item.invoiceNumber === invoiceNumber.trim()) ||
            (item.purchaseDate === effectivePurchaseDate &&
              item.amountMinor === amountMinor &&
              amountMinor > 0)),
      );
      if (isDup && !duplicateWarning) {
        setDuplicateWarning(
          'A matching purchase from this store/date/invoice already exists. Click Save again to store anyway.',
        );
        setSaving(false);
        return;
      }

      const now = new Date().toISOString();
      const today = todayIstDateString();
      const matchedBrand = brandName.trim() ? findBrandInCatalog(brandName) : undefined;
      const purchaseId = editingPurchase ? editingPurchase.id : createUuid();

      const deviceId = await getOrCreateDeviceId(db);
      const userId = getCurrentSupabaseUser()?.uid ?? editingPurchase?.userId;

      const rawPurchase: PurchaseRecord = {
        id: purchaseId,
        userId,
        deviceId,
        productName: productName.trim(),
        brandId: matchedBrand?.brandId,
        brandName: matchedBrand?.displayName || brandName.trim() || 'Other',
        category,
        storeName: storeName.trim(),
        normalizedStoreName: normalizedStore,
        storeType,
        purchaseDate: effectivePurchaseDate,
        mfgDate: mfgDate.trim() || undefined,
        expectedEndOfLife: lifecyclePreview.expectedEndOfLife,
        bisRegistrationNumber: bisReg.trim() || lifecyclePreview.bisRegistrationNumber,
        amountMinor,
        currency: editingPurchase?.currency || 'INR',
        invoiceNumber: invoiceNumber.trim() || undefined,
        sellerGstin: sellerGstin.trim().toUpperCase() || undefined,
        pakkaBillStatus: pakkaAssessment.status,
        protectionPlan:
          addProtection && protPolicy.trim() && protEndDate
            ? {
                providerName: protProvider.trim() || 'Third-Party Plan',
                policyNumber: protPolicy.trim(),
                claimPhoneOrUrl: protHelpline.trim(),
                startDate: effectivePurchaseDate,
                endDate: protEndDate,
              }
            : undefined,
        modelNumber: modelNumber.trim() || undefined,
        serialOrImei: serialOrImei.trim() || undefined,
        paymentMode: paymentMode.trim() || undefined,
        tags: editingPurchase?.tags ?? [],
        duplicateFlag: editingPurchase ? editingPurchase.duplicateFlag || isDup : isDup,
        createdAt: editingPurchase?.createdAt ?? now,
        updatedAt: editingPurchase?.updatedAt ?? now,
        deletedAt: null,
        version: editingPurchase?.version ?? 0,
      };
      const purchase = stampSyncMetadata(rawPurchase, {
        deviceId,
        userId,
        nowIso: now,
        deletedAt: null,
        fallbackCreatedAt: editingPurchase?.createdAt ?? now,
      });

      let deadlinesToPut: Deadline[] = [];
      const deadlineIdsToDelete: string[] = [];

      if (!editingPurchase) {
        deadlinesToPut = buildDefaultDeadlines(purchase, today);
      } else {
        const currentDeadlines = (existingDeadlines ?? []).filter((d) => !d.deletedAt);
        const dateOrCategoryChanged =
          purchase.purchaseDate !== editingPurchase.purchaseDate ||
          purchase.category !== editingPurchase.category;

        if (dateOrCategoryChanged) {
          for (const d of currentDeadlines) {
            if (
              d.type !== 'extended_warranty' &&
              d.source === 'preset' &&
              !d.manuallyOverridden &&
              d.status !== 'completed'
            ) {
              deadlineIdsToDelete.push(d.id);
            }
          }
          deadlinesToPut.push(
            ...buildDefaultDeadlines(purchase, today).filter(
              (d) => d.type !== 'extended_warranty',
            ),
          );
        }

        const existingExt = currentDeadlines.find((d) => d.type === 'extended_warranty');
        const nextPlan = purchase.protectionPlan;
        const planChanged =
          JSON.stringify(editingPurchase.protectionPlan ?? null) !==
          JSON.stringify(nextPlan ?? null);

        if (nextPlan?.endDate) {
          if (planChanged || !existingExt) {
            deadlinesToPut.push({
              ...existingExt,
              id: existingExt?.id ?? createUuid(),
              purchaseId,
              type: 'extended_warranty',
              componentLabel: `${nextPlan.providerName} Protection Plan`,
              dueDate: nextPlan.endDate,
              source: 'manual',
              manuallyOverridden: existingExt?.manuallyOverridden ?? false,
              status: resolveDeadlineStatus(
                nextPlan.endDate,
                existingExt?.status === 'completed' ? 'completed' : 'active',
                today,
              ),
            });
          }
        } else if (existingExt) {
          deadlineIdsToDelete.push(existingExt.id);
        }
      }

      const stampedDeadlinesToPut = deadlinesToPut.map((d) =>
        stampSyncMetadata(d, { deviceId, userId, nowIso: now, deletedAt: null }),
      );

      const softDeletedDeadlines: Deadline[] = [];
      if (deadlineIdsToDelete.length > 0) {
        const currentById = new Map((existingDeadlines ?? []).map((d) => [d.id, d]));
        for (const id of deadlineIdsToDelete) {
          const prev = currentById.get(id);
          if (prev && !prev.deletedAt) {
            softDeletedDeadlines.push(
              stampSyncMetadata(prev, { deviceId, userId, nowIso: now, deletedAt: now }),
            );
          }
        }
      }

      const keptIds = new Set(attachments.map((att) => att.id));
      const removedAttachments = (existingAttachments ?? []).filter(
        (att) => !keptIds.has(att.id) && !att.deletedAt,
      );
      const softDeletedAttachments: AttachmentBlob[] = removedAttachments.map((att) =>
        stampSyncMetadata<AttachmentBlob>(
          { ...att, blob: new ArrayBuffer(0), byteSize: 0 },
          {
            deviceId,
            userId,
            nowIso: now,
            deletedAt: now,
            fallbackCreatedAt: att.capturedAt,
          },
        ),
      );

      const blobRows: AttachmentBlob[] = attachments
        .filter((att) => !att.existing)
        .map((att) =>
          stampSyncMetadata<AttachmentBlob>(
            {
              id: att.id,
              purchaseId,
              kind: att.kind,
              mimeType: att.mimeType,
              fileName: att.fileName,
              width: att.width,
              height: att.height,
              byteSize: att.byteSize,
              blob: att.buffer,
              capturedAt: att.capturedAt ?? now,
            },
            {
              deviceId,
              userId,
              nowIso: now,
              deletedAt: null,
              fallbackCreatedAt: att.capturedAt ?? now,
            },
          ),
        );

      const outboxItems: Array<{
        table: SyncableTableName;
        recordId: string;
        operation: 'upsert' | 'delete';
        updatedAt: string;
      }> = [
        {
          table: 'purchases',
          recordId: purchase.id,
          operation: 'upsert',
          updatedAt: purchase.updatedAt,
        },
      ];
      for (const d of stampedDeadlinesToPut) {
        outboxItems.push({
          table: 'deadlines',
          recordId: d.id,
          operation: 'upsert',
          updatedAt: d.updatedAt!,
        });
      }
      for (const d of softDeletedDeadlines) {
        outboxItems.push({
          table: 'deadlines',
          recordId: d.id,
          operation: 'delete',
          updatedAt: d.updatedAt!,
        });
      }
      for (const a of blobRows) {
        outboxItems.push({
          table: 'attachments',
          recordId: a.id,
          operation: 'upsert',
          updatedAt: a.updatedAt!,
        });
      }
      for (const a of softDeletedAttachments) {
        outboxItems.push({
          table: 'attachments',
          recordId: a.id,
          operation: 'delete',
          updatedAt: a.updatedAt!,
        });
      }

      await db.transaction(
        'rw',
        [db.purchases, db.deadlines, db.attachments, db.syncOutbox],
        async () => {
          await db.purchases.put(purchase);
          const allDeadlinesToPut = [...softDeletedDeadlines, ...stampedDeadlinesToPut];
          if (allDeadlinesToPut.length > 0) {
            await db.deadlines.bulkPut(allDeadlinesToPut);
          }
          const allAttachmentsToPut = [...softDeletedAttachments, ...blobRows];
          if (allAttachmentsToPut.length > 0) {
            await db.attachments.bulkPut(allAttachmentsToPut);
          }
          await enqueueOutboxMutations(outboxItems, db, now);
        },
      );

      void rescheduleAllLocalReminders({ database: db }).catch(() => undefined);
      await onSaved(purchaseId);
    } finally {
      setSaving(false);
    }
  };

  const pakkaBannerBg =
    pakkaAssessment.status === 'verified'
      ? 'var(--tag-mint)'
      : pakkaAssessment.status === 'kacha_warning'
        ? 'var(--tag-lavender)'
        : pakkaAssessment.status === 'exempt'
          ? 'var(--tag-lavender)'
          : 'var(--tag-amber)';

  const activeScanJobs = Object.values(scanJobs).filter(
    (j) => j.status === 'queued' || j.status === 'scanning',
  );
  const isScanningAny = activeScanJobs.length > 0;
  const primaryActiveJob = activeScanJobs[0];
  const gstinValidation = assessGstinInput(sellerGstin);

  const handleLanguageChange = (nextLang: OcrLanguage) => {
    setOcrLanguage(nextLang);
    const latestScanable = [...attachments].reverse().find((att) => att.sourceFile);
    if (latestScanable?.sourceFile) {
      const existingJob = scanJobs[latestScanable.id];
      const busy = existingJob?.status === 'scanning' || existingJob?.status === 'queued';
      if (!busy) {
        void runOcrForAttachment(latestScanable.id, latestScanable.sourceFile, {
          forceOverwrite: false,
          mode: resolveEffectiveOcrMode(),
          language: nextLang,
          displayFileName: latestScanable.fileName,
        });
      }
    }
  };

  const handleThermalBoostToggle = () => {
    const nextThermal = !thermalBoost;
    setThermalBoost(nextThermal);
    const latestScanable = [...attachments].reverse().find((att) => att.sourceFile);
    if (latestScanable?.sourceFile && scanMode !== 'box_label') {
      const existingJob = scanJobs[latestScanable.id];
      const busy = existingJob?.status === 'scanning' || existingJob?.status === 'queued';
      if (!busy) {
        void runOcrForAttachment(latestScanable.id, latestScanable.sourceFile, {
          forceOverwrite: false,
          mode: resolveEffectiveOcrMode('bill', nextThermal),
          language: ocrLanguage,
          displayFileName: latestScanable.fileName,
        });
      }
    }
  };

  const handleCaptureFromLiveCamera = async () => {
    const video = videoRef.current;
    if (!video || typeof document === 'undefined') return;
    const width = video.videoWidth || 1280;
    const height = video.videoHeight || 960;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.92),
    );
    if (!blob) return;
    const capturedFile = new File([blob], `camera-bill-${Date.now()}.jpg`, {
      type: 'image/jpeg',
    });
    void handleFilesSelected([capturedFile]);
  };

  return (
    <form onSubmit={handleSave} className="stagger-list" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Header */}
      <div className="row-between">
        <div>
          <div className="lab">{isEditing ? 'Edit vault bill' : 'At the counter'}</div>
          <div className="h" style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.15 }}>
            {isEditing ? 'Edit bill details' : 'Pakka Bill check'}
          </div>
        </div>
        {onClose && (
          <button
            type="button"
            aria-label="Close"
            className="glass icon-circle glass-interactive"
            onClick={() => {
              stopLiveCamera();
              onClose();
            }}
          >
            <X size={20} strokeWidth={2.4} />
          </button>
        )}
      </div>

      {/* Mode Switcher */}
      <div
        className="glass"
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: 6,
          padding: 5,
          borderRadius: 'var(--radius-pill)',
        }}
      >
        <button
          type="button"
          className={`pill-btn pill-btn-sm ${scanMode === 'bill' ? 'pill-btn-dark' : ''}`}
          style={{
            border: 'none',
            background: scanMode === 'bill' ? 'var(--ink-primary)' : 'transparent',
            color: scanMode === 'bill' ? 'var(--lime)' : 'var(--ink-secondary)',
          }}
          onClick={() => setScanMode('bill')}
        >
          Bill
        </button>
        <button
          type="button"
          className={`pill-btn pill-btn-sm ${scanMode === 'box_label' ? 'pill-btn-dark' : ''}`}
          style={{
            border: 'none',
            background: scanMode === 'box_label' ? 'var(--ink-primary)' : 'transparent',
            color: scanMode === 'box_label' ? 'var(--lime)' : 'var(--ink-secondary)',
          }}
          onClick={() => setScanMode('box_label')}
        >
          Box label
        </button>
      </div>

      {/* Scanner / Live Camera Viewfinder Card */}
      <GlassCard
        variant="hero"
        style={{
          height: cameraOpen ? 290 : 196,
          padding: 0,
          transition: 'height 0.25s var(--ease-spring)',
        }}
      >
        {cameraOpen ? (
          <>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              aria-label="Live camera preview"
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                background: '#16131f',
              }}
            />
            <button
              type="button"
              aria-label="Close camera"
              title="Close camera"
              onClick={stopLiveCamera}
              style={{
                position: 'absolute',
                top: 12,
                right: 12,
                zIndex: 7,
                width: 38,
                height: 38,
                borderRadius: 19,
                border: '1px solid rgba(255,255,255,0.35)',
                background: 'rgba(22, 19, 31, 0.78)',
                color: '#ffffff',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={18} strokeWidth={2.5} />
            </button>
            {cameraStatus === 'starting' && (
              <div
                style={{
                  position: 'absolute',
                  left: '50%',
                  top: '50%',
                  transform: 'translate(-50%, -50%)',
                  zIndex: 3,
                  background: 'rgba(22, 19, 31, 0.82)',
                  color: 'var(--lime)',
                  padding: '6px 14px',
                  borderRadius: 999,
                  fontSize: 12,
                  fontWeight: 700,
                }}
              >
                Starting camera...
              </div>
            )}
          </>
        ) : (
          <div
            style={{
              position: 'absolute',
              left: '50%',
              top: 18,
              width: 196,
              height: 132,
              background: '#fff',
              borderRadius: 10,
              transform: 'translateX(-50%) rotate(-2.5deg)',
              boxShadow: 'var(--shadow-paper)',
              padding: 14,
            }}
            aria-hidden="true"
          >
            <div style={{ height: 8, width: 86, background: '#cfcae0', borderRadius: 4 }} />
            <div style={{ height: 6, width: 130, background: '#e3dff0', borderRadius: 3, marginTop: 10 }} />
            <div style={{ height: 6, width: 112, background: '#e3dff0', borderRadius: 3, marginTop: 8 }} />
            <div style={{ height: 6, width: 142, background: '#e3dff0', borderRadius: 3, marginTop: 8 }} />
            <div className="h" style={{ marginTop: 10, fontSize: 19, fontWeight: 700, textAlign: 'right' }}>
              {amountMinor > 0 ? formatInrFromPaise(amountMinor) : '₹0'}
            </div>
          </div>
        )}

        {/* X-Ray Scanning Animation Overlay while extracting */}
        {isScanningAny ? (
          <>
            <div className="xray-overlay" data-testid="xray-scan-overlay" aria-hidden="true">
              <div className="xray-beam" />
            </div>
            <div className="xray-badge">
              <span className="xray-dot" />
              <span>X-Ray Extracting...</span>
            </div>
          </>
        ) : (
          !cameraOpen && (
            <div
              style={{
                position: 'absolute',
                left: 54,
                right: 54,
                top: 86,
                height: 3,
                borderRadius: 2,
                background: 'var(--lime)',
                boxShadow: '0 0 0 6px rgba(212, 242, 90, 0.35)',
              }}
              aria-hidden="true"
            />
          )
        )}

        {/* Viewfinder Corner Brackets */}
        <div style={{ position: 'absolute', left: 18, top: 18, width: 26, height: 26, borderLeft: `3.5px solid ${cameraOpen || isScanningAny ? 'var(--lime)' : 'var(--ink-primary)'}`, borderTop: `3.5px solid ${cameraOpen || isScanningAny ? 'var(--lime)' : 'var(--ink-primary)'}`, borderRadius: '10px 0 0 0', zIndex: 5, pointerEvents: 'none' }} />
        {!cameraOpen && (
          <div style={{ position: 'absolute', right: 18, top: 18, width: 26, height: 26, borderRight: `3.5px solid ${isScanningAny ? 'var(--lime)' : 'var(--ink-primary)'}`, borderTop: `3.5px solid ${isScanningAny ? 'var(--lime)' : 'var(--ink-primary)'}`, borderRadius: '0 10px 0 0', zIndex: 5, pointerEvents: 'none' }} />
        )}
        <div style={{ position: 'absolute', left: 18, bottom: 58, width: 26, height: 26, borderLeft: `3.5px solid ${cameraOpen || isScanningAny ? 'var(--lime)' : 'var(--ink-primary)'}`, borderBottom: `3.5px solid ${cameraOpen || isScanningAny ? 'var(--lime)' : 'var(--ink-primary)'}`, borderRadius: '0 0 0 10px', zIndex: 5, pointerEvents: 'none' }} />
        <div style={{ position: 'absolute', right: 18, bottom: 58, width: 26, height: 26, borderRight: `3.5px solid ${cameraOpen || isScanningAny ? 'var(--lime)' : 'var(--ink-primary)'}`, borderBottom: `3.5px solid ${cameraOpen || isScanningAny ? 'var(--lime)' : 'var(--ink-primary)'}`, borderRadius: '0 0 10px 0', zIndex: 5, pointerEvents: 'none' }} />

        {/* Camera Action Bar */}
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 12,
            zIndex: 6,
            display: 'flex',
            justifyContent: 'center',
            gap: 10,
            padding: '0 14px',
          }}
        >
          {cameraOpen ? (
            <button
              type="button"
              className="pill-btn pill-btn-sm pill-btn-lime"
              disabled={cameraStatus === 'starting'}
              onClick={() => void handleCaptureFromLiveCamera()}
            >
              <Camera size={14} /> Capture
            </button>
          ) : (
            <button
              type="button"
              className="pill-btn pill-btn-sm pill-btn-dark"
              style={{ color: 'var(--lime)' }}
              onClick={() => void startLiveCamera()}
            >
              <Camera size={14} /> Start Camera
            </button>
          )}
          <label className="pill-btn pill-btn-sm pill-btn-lime" style={{ cursor: 'pointer' }}>
            <Camera size={14} /> Snap
            <input
              type="file"
              accept="image/*"
              capture="environment"
              style={{ display: 'none' }}
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                e.currentTarget.value = '';
                void handleFilesSelected(picked);
              }}
            />
          </label>
        </div>
      </GlassCard>

      {cameraError && (
        <div className="muted" style={{ fontSize: 12, paddingLeft: 4 }}>
          {cameraError}
        </div>
      )}

      {/* Add Files Option Directly Below Camera (All Bill Formats) */}
      <label
        className="glass glass-card glass-interactive"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: '12px 16px',
          cursor: 'pointer',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
          <div
            style={{
              width: 38,
              height: 38,
              borderRadius: 14,
              background: 'var(--tag-lavender)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flex: 'none',
            }}
          >
            <Upload size={17} color="var(--ink-primary)" />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 14 }}>Add files</div>
            <div className="muted text-truncate" style={{ fontSize: 12 }}>
              PDF, JPG, PNG, HEIC or text bill
            </div>
          </div>
        </div>
        <StatusTag tone="lavender">{attachments.length}/6</StatusTag>
        <input
          type="file"
          aria-label="Add files (all bill formats)"
          accept={ALL_BILL_FORMATS_ACCEPT}
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            e.currentTarget.value = '';
            void handleFilesSelected(picked);
          }}
        />
      </label>

      {/* Compact Scan Options Bar */}
      <div
        className="glass"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          padding: '10px 14px',
          borderRadius: 'var(--radius-subcard)',
        }}
      >
        <div className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span className="lab">OCR:</span>
            <button
              type="button"
              className={`pill-btn pill-btn-sm ${ocrLanguage === 'eng' ? 'pill-btn-dark' : ''}`}
              style={ocrLanguage === 'eng' ? { color: 'var(--lime)' } : undefined}
              aria-pressed={ocrLanguage === 'eng'}
              onClick={() => handleLanguageChange('eng')}
            >
              English
            </button>
            <button
              type="button"
              className={`pill-btn pill-btn-sm ${ocrLanguage === 'eng+hin' ? 'pill-btn-dark' : ''}`}
              style={ocrLanguage === 'eng+hin' ? { color: 'var(--lime)' } : undefined}
              aria-pressed={ocrLanguage === 'eng+hin'}
              onClick={() => handleLanguageChange('eng+hin')}
            >
              EN + हिन्दी
            </button>
          </div>
          {scanMode !== 'box_label' && (
            <button
              type="button"
              className={`pill-btn pill-btn-sm ${thermalBoost ? 'pill-btn-dark' : ''}`}
              style={thermalBoost ? { color: 'var(--lime)' } : undefined}
              aria-pressed={thermalBoost}
              onClick={handleThermalBoostToggle}
            >
              <Sparkles size={12} /> Faded / Thermal
            </button>
          )}
        </div>
        {isScanningAny && primaryActiveJob && (
          <div
            data-testid="ocr-progress-banner"
            style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingTop: 2 }}
          >
            <div className="row-between" style={{ fontSize: 11.5, fontWeight: 700 }}>
              <span className="text-truncate">{primaryActiveJob.message}</span>
              <span className="mono">{primaryActiveJob.percent}%</span>
            </div>
            <div
              role="progressbar"
              aria-label="OCR scan progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={primaryActiveJob.percent}
              style={{
                height: 6,
                borderRadius: 999,
                background: 'rgba(22,19,31,0.12)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  width: `${primaryActiveJob.percent}%`,
                  height: '100%',
                  background: 'var(--ink-primary)',
                  transition: 'width 0.2s ease',
                }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Attachment Category + Uploaded Files + Per-Scan Concurrent OCR Progress */}
      {(attachments.length > 0 || ocrNote || detectedBarcodes.length > 0) && (
          <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="row-between">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="lab">Attachments ({attachments.length}/6)</span>
                {activeScanJobs.length > 0 && (
                  <StatusTag tone="amber">{activeScanJobs.length} scanning</StatusTag>
                )}
              </div>
              <select
                aria-label="Attachment Category"
                value={attachmentKind}
                onChange={(e) => setAttachmentKind(e.target.value as AttachmentKind)}
                style={{
                  padding: '6px 10px',
                  borderRadius: 12,
                  border: '1px solid var(--border-glass-strong)',
                  background: 'rgba(255,255,255,0.8)',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                <option value="invoice">Tax Invoice</option>
                <option value="warranty_card">Warranty Card</option>
                <option value="serial_photo">Serial / IMEI Photo</option>
                <option value="installation_report">Installation Report</option>
                <option value="box_rating_plate">Box / Rating Plate</option>
              </select>
            </div>

            {attachments.map((att) => {
              const job = scanJobs[att.id];
              const isBusy = job?.status === 'scanning' || job?.status === 'queued';
              return (
                <div
                  key={att.id}
                  className={isBusy ? 'xray-row-scanning' : undefined}
                  style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}
                >
                  <div className="glass-row-item" style={{ padding: '6px 0' }}>
                    <div style={{ fontSize: 12, flex: 1, minWidth: 0, overflow: 'hidden' }}>
                      <div className="text-truncate">
                        <strong>{att.kind.replace(/_/g, ' ')}</strong> · {att.fileName} (
                        {Math.round(att.byteSize / 1024)} KB)
                      </div>
                      {job && !isBusy && (
                        <div className="muted text-truncate" style={{ fontSize: 11, marginTop: 2 }}>
                          {job.message}
                          {job.durationMs ? ` · ${(job.durationMs / 1000).toFixed(1)}s` : ''}
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 6, flex: 'none' }}>
                      {att.sourceFile && (
                        <button
                          type="button"
                          className="pill-btn pill-btn-sm"
                          disabled={isBusy}
                          onClick={() =>
                            void runOcrForAttachment(att.id, att.sourceFile!, {
                              forceOverwrite: true,
                              mode: resolveEffectiveOcrMode(),
                              language: ocrLanguage,
                              displayFileName: att.fileName,
                            })
                          }
                          title="Re-scan OCR & Barcodes"
                        >
                          <Sparkles size={12} /> {isBusy ? `${job.percent}%` : 'Scan'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="pill-btn pill-btn-sm"
                        aria-label={`Remove ${att.fileName}`}
                        onClick={() => {
                          activeAttachmentIdsRef.current.delete(att.id);
                          setAttachments((prev) => prev.filter((x) => x.id !== att.id));
                          setScanJobs((prev) => {
                            const next = { ...prev };
                            delete next[att.id];
                            return next;
                          });
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                  {isBusy && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '0 4px', minWidth: 0 }}>
                      <div className="row-between" style={{ fontSize: 11, fontWeight: 700, minWidth: 0 }}>
                        <span className="text-truncate" style={{ flex: 1 }}>
                          {job.message}
                        </span>
                        <span className="mono" style={{ flex: 'none' }}>
                          {job.percent}%
                        </span>
                      </div>
                      <div
                        style={{
                          height: 5,
                          borderRadius: 999,
                          background: 'rgba(22,19,31,0.1)',
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            width: `${job.percent}%`,
                            height: '100%',
                            background: 'var(--ink-primary)',
                            transition: 'width 0.2s ease',
                          }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {ocrNote && (
              <div className="toast-banner" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span className="text-wrap">{ocrNote}</span>
                {autofillSummary && autofillSummary.count > 0 && (
                  <div>
                    <button
                      type="button"
                      className="pill-btn pill-btn-sm"
                      onClick={scrollToDetails}
                    >
                      Review in Purchase &amp; Warranty Details
                    </button>
                  </div>
                )}
              </div>
            )}

          {detectedBarcodes.length > 0 && (
            <div className="row-wrap" style={{ alignItems: 'center', minWidth: 0 }}>
              <span className="lab" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <QrCode size={13} /> Barcodes:
              </span>
              {detectedBarcodes.map((code) => (
                <button
                  key={code}
                  type="button"
                  className="tag tag-lavender mono"
                  style={{
                    cursor: 'pointer',
                    maxWidth: '100%',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  onClick={() => {
                    markManualEdit('serialOrImei', code);
                    setSerialOrImei(code);
                  }}
                >
                  {code}
                </button>
              ))}
            </div>
          )}
          </GlassCard>
        )}

      {/* Box Label & Rating-Plate Lifecycle Scanner */}
      {scanMode === 'box_label' && (
        <GlassCard className="view-enter" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="h" style={{ fontWeight: 700, fontSize: 15 }}>
            Box Label &amp; Rating-Plate Scanner
          </div>
          <div className="muted">
            Paste or scan label text to detect 12+ month old stock, extract MFG Date, Product Reg
            codes, and Model/Serial for no-bill Day-1 onboarding.
          </div>
          <div className="field">
            <label htmlFor="label-ocr-text">Label / Rating-Plate Text</label>
            <textarea
              id="label-ocr-text"
              rows={3}
              placeholder="e.g. Model No: LS-Q18YNZA, Serial No: 408KMPV09, MFG Aug 2025, R-41012345"
              value={labelText}
              onChange={(e) => {
                markManualEdit('labelText', e.target.value);
                setLabelText(e.target.value);
              }}
            />
          </div>
          <button type="button" className="pill-btn" onClick={handleAnalyzeBoxLabel}>
            <ScanLine size={14} /> Extract MFG, Reg &amp; Serial
          </button>

          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="mfg-month">MFG Date (YYYY-MM)</label>
              <input
                id="mfg-month"
                type="month"
                value={mfgDate}
                onChange={(e) => {
                  markManualEdit('mfgDate', e.target.value);
                  setMfgDate(e.target.value);
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="bis-reg">Product Reg / Cert No.</label>
              <input
                id="bis-reg"
                placeholder="R-41012345"
                value={bisReg}
                onChange={(e) => {
                  markManualEdit('bisReg', e.target.value);
                  setBisReg(e.target.value);
                }}
              />
            </div>
          </div>

          {lifecyclePreview.oldStockWarning && (
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 18,
                background: lifecyclePreview.oldStockPriority === 'high' ? 'var(--tag-coral)' : 'var(--tag-amber)',
                fontSize: 12.5,
                fontWeight: 600,
              }}
            >
              {lifecyclePreview.oldStockMessage}
            </div>
          )}
        </GlassCard>
      )}

      {/* Live Pakka Bill Assessment (Scan summary rows appear once OCR runs) */}
      <GlassCard style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div
          style={{
            display: 'flex',
            gap: 12,
            alignItems: 'flex-start',
            background: pakkaBannerBg,
            borderLeft:
              pakkaAssessment.status === 'kacha_warning' ? '4px solid var(--violet)' : undefined,
            borderRadius: 18,
            padding: '12px 14px',
          }}
        >
          {pakkaAssessment.status === 'verified' ? (
            <ShieldCheck style={{ flex: 'none', marginTop: 1 }} size={21} strokeWidth={2.3} />
          ) : pakkaAssessment.status === 'kacha_warning' || pakkaAssessment.status === 'exempt' ? (
            <FileText style={{ flex: 'none', marginTop: 1 }} size={19} strokeWidth={2.1} />
          ) : (
            <Info style={{ flex: 'none', marginTop: 1 }} size={19} strokeWidth={2.1} />
          )}
          <div style={{ minWidth: 0 }}>
            <div className="h" style={{ fontWeight: 700, fontSize: 15.5 }}>
              {pakkaAssessment.guidanceTitle}
            </div>
            <div style={{ fontSize: 12.5, lineHeight: 1.4, marginTop: 2 }}>
              {pakkaAssessment.guidanceMessage}
            </div>
          </div>
        </div>

        {hasScannedOcr && (
          <div style={{ minWidth: 0 }}>
            <div className="glass-row-item">
              <span className="lab" style={{ flex: 'none' }}>Product</span>
              <span
                className="text-truncate"
                style={{ fontWeight: 600, fontSize: 13.5, flex: 1, textAlign: 'right' }}
              >
                {productName || 'Not detected'}
              </span>
              <ConfidenceChip level={fieldConfidence.productName} missing={!productName.trim()} />
            </div>
            <div className="glass-row-item">
              <span className="lab" style={{ flex: 'none' }}>Seller</span>
              <span
                className="text-truncate"
                style={{ fontWeight: 600, fontSize: 13.5, flex: 1, textAlign: 'right' }}
              >
                {storeName || 'Not detected'}
              </span>
              <ConfidenceChip
                level={fieldConfidence.storeName}
                missing={!storeName.trim()}
              />
            </div>
            <div className="glass-row-item">
              <span className="lab" style={{ flex: 'none' }}>Date</span>
              <span
                className="text-truncate"
                style={{ fontWeight: 600, fontSize: 13.5, flex: 1, textAlign: 'right' }}
              >
                {purchaseDate || 'Not set'}
              </span>
              <ConfidenceChip
                level={fieldConfidence.purchaseDate}
                missing={!fieldConfidence.purchaseDate}
              />
            </div>
            <div className="glass-row-item">
              <span className="lab" style={{ flex: 'none' }}>Amount</span>
              <span
                className="text-truncate"
                style={{ fontWeight: 600, fontSize: 13.5, flex: 1, textAlign: 'right' }}
              >
                {amountMinor > 0 ? formatInrFromPaise(amountMinor) : 'Not detected'}
              </span>
              <ConfidenceChip
                level={fieldConfidence.amountRupees}
                missing={amountMinor <= 0}
              />
            </div>
            <div className="glass-row-item">
              <span className="lab" style={{ flex: 'none' }}>Invoice no.</span>
              <span
                className="text-truncate"
                style={{ fontWeight: 600, fontSize: 13.5, flex: 1, textAlign: 'right' }}
              >
                {invoiceNumber || 'Not found'}
              </span>
              <ConfidenceChip
                level={fieldConfidence.invoiceNumber}
                missing={!invoiceNumber.trim() && !isExempt}
              />
            </div>
            <div className="glass-row-item">
              <span className="lab" style={{ flex: 'none' }}>Seller GSTIN</span>
              <span
                className="mono text-truncate"
                style={{ fontWeight: 600, fontSize: 12.5, flex: 1, textAlign: 'right' }}
              >
                {sellerGstin || 'Not found'}
              </span>
              <ConfidenceChip
                level={
                  gstinValidation.status === 'invalid_checksum' || gstinValidation.status === 'invalid_format'
                    ? 'low'
                    : fieldConfidence.sellerGstin
                }
                missing={!sellerGstin.trim() && !isExempt}
              />
            </div>
          </div>
        )}

        {/* Exempt / Secondhand Switch */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minHeight: 40 }}>
          <span style={{ fontSize: 13, fontWeight: 600 }}>Exempt or secondhand purchase</span>
          <button
            type="button"
            role="switch"
            aria-checked={isExempt}
            aria-label="Mark as exempt or secondhand"
            className="glass-switch"
            onClick={() => setIsExempt((v) => !v)}
          >
            <span className="glass-switch-knob" />
          </button>
        </div>
      </GlassCard>

      {/* Editable Purchase & Warranty Anchor Form */}
      <div ref={detailsSectionRef}>
        <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="row-between">
            <div className="h" style={{ fontWeight: 700, fontSize: 15.5 }}>
              Purchase &amp; Warranty Details
            </div>
            {autofillSummary && autofillSummary.count > 0 && (
              <StatusTag tone="mint">Auto-filled {autofillSummary.count}</StatusTag>
            )}
          </div>

          <div className="field">
            <label htmlFor="prod-name">
              <span>Product Name *</span>
              <ConfidenceChip level={fieldConfidence.productName} />
            </label>
            <input
              id="prod-name"
              required
              placeholder="e.g. 1.5T Dual Inverter Split AC"
              value={productName}
              onChange={(e) => {
                setValidationError(null);
                markManualEdit('productName', e.target.value);
                setProductName(e.target.value);
              }}
            />
          </div>

          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="brand-name">
                <span>Brand</span>
                <ConfidenceChip level={fieldConfidence.brandName} />
              </label>
              <input
                id="brand-name"
                placeholder="e.g. LG, Samsung"
                value={brandName}
                onChange={(e) => {
                  markManualEdit('brandName', e.target.value);
                  setBrandName(e.target.value);
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="category-select">
                <span>Category</span>
                <ConfidenceChip level={fieldConfidence.category} />
              </label>
              <select
                id="category-select"
                value={category}
                onChange={(e) => {
                  markManualEdit('category');
                  setCategory(e.target.value as ItemCategory);
                }}
              >
                {(Object.keys(CATEGORY_PRESETS) as ItemCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_PRESETS[cat].label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="purchase-date">
                <span>Invoice Date</span>
                <ConfidenceChip
                  level={fieldConfidence.purchaseDate}
                  missing={hasScannedOcr && !fieldConfidence.purchaseDate}
                />
              </label>
              <input
                id="purchase-date"
                type="date"
                value={purchaseDate}
                onChange={(e) => {
                  markManualEdit('purchaseDate', e.target.value);
                  setPurchaseDate(e.target.value);
                }}
              />
              {hasScannedOcr && reviewHints.purchaseDate && (
                <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                  {reviewHints.purchaseDate.hint}
                </div>
              )}
            </div>
            <div className="field">
              <label htmlFor="amount-inr">
                <span>Amount Paid (INR ₹) *</span>
                <ConfidenceChip
                  level={fieldConfidence.amountRupees}
                  missing={hasScannedOcr && amountMinor <= 0}
                />
              </label>
              <input
                id="amount-inr"
                type="number"
                required
                min="0"
                placeholder="42000"
                value={amountRupees}
                onChange={(e) => {
                  setValidationError(null);
                  markManualEdit('amountRupees', e.target.value);
                  setAmountRupees(e.target.value);
                }}
              />
              {hasScannedOcr && reviewHints.amountRupees && (
                <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                  {reviewHints.amountRupees.hint}
                </div>
              )}
            </div>
          </div>

          <div className="form-grid-2">
            <div className="field">
              <label htmlFor="store-name">
                <span>Store / Seller Name *</span>
                <ConfidenceChip
                  level={fieldConfidence.storeName}
                  missing={hasScannedOcr && !storeName.trim()}
                />
              </label>
              <input
                id="store-name"
                required
                placeholder="Croma / Amazon / Dealer"
                value={storeName}
                onChange={(e) => {
                  setValidationError(null);
                  markManualEdit('storeName', e.target.value);
                  setStoreName(e.target.value);
                }}
              />
              {hasScannedOcr && reviewHints.storeName && (
                <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                  {reviewHints.storeName.hint}
                </div>
              )}
            </div>
            <div className="field">
              <label htmlFor="store-type">
                <span>Channel</span>
              </label>
              <select
                id="store-type"
                value={storeType}
                onChange={(e) => {
                  markManualEdit('storeType');
                  setStoreType(e.target.value as StoreType);
                }}
              >
                <option value="offline">Offline Shop</option>
                <option value="online">Online</option>
              </select>
            </div>
          </div>

          <div className="field">
            <label htmlFor="payment-mode">
              <span>Payment Mode *</span>
              <ConfidenceChip level={fieldConfidence.paymentMode} />
            </label>
            <select
              id="payment-mode"
              required
              value={paymentMode}
              onChange={(e) => {
                setValidationError(null);
                markManualEdit('paymentMode', e.target.value);
                setPaymentMode(e.target.value);
              }}
            >
              <option value="">Select payment mode</option>
              <option value="Online">Online</option>
              <option value="Cash">Cash</option>
            </select>
          </div>

          <div
            style={{
              borderTop: '1px solid var(--border-hairline)',
              paddingTop: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div className="section-kicker" style={{ padding: 0 }}>
              Tax &amp; Device IDs (Optional)
            </div>

            <div className="form-grid-2">
              <div className="field">
                <label htmlFor="invoice-no">
                  <span>Invoice Number</span>
                  <ConfidenceChip level={fieldConfidence.invoiceNumber} />
                </label>
                <input
                  id="invoice-no"
                  placeholder="Optional"
                  value={invoiceNumber}
                  onChange={(e) => {
                    markManualEdit('invoiceNumber', e.target.value);
                    setInvoiceNumber(e.target.value);
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="seller-gstin">
                  <span>Seller 15-Char GSTIN</span>
                  <ConfidenceChip
                    level={
                      gstinValidation.status === 'invalid_checksum' || gstinValidation.status === 'invalid_format'
                        ? 'low'
                        : fieldConfidence.sellerGstin
                    }
                    missing={hasScannedOcr && !sellerGstin.trim() && !isExempt}
                  />
                </label>
                <input
                  id="seller-gstin"
                  className="mono"
                  maxLength={15}
                  placeholder="27AAACR5055K1Z5"
                  value={sellerGstin}
                  onChange={(e) => {
                    markManualEdit('sellerGstin', e.target.value);
                    setSellerGstin(e.target.value.toUpperCase());
                  }}
                />
                <div
                  data-testid="gstin-validation-status"
                  style={{
                    fontSize: 11,
                    marginTop: sellerGstin.trim() ? 3 : 0,
                    fontWeight: gstinValidation.status === 'empty' ? 500 : 700,
                    color:
                      gstinValidation.status === 'valid'
                        ? 'var(--ink-primary)'
                        : gstinValidation.status === 'empty'
                          ? 'var(--ink-secondary)'
                          : '#b42318',
                  }}
                >
                  {sellerGstin.trim() ? gstinValidation.message : null}
                </div>
              </div>
            </div>

            <div className="form-grid-2">
              <div className="field">
                <label htmlFor="model-no">
                  <span>Model Number</span>
                  <ConfidenceChip level={fieldConfidence.modelNumber} />
                </label>
                <input
                  id="model-no"
                  placeholder="Optional"
                  value={modelNumber}
                  onChange={(e) => {
                    markManualEdit('modelNumber', e.target.value);
                    setModelNumber(e.target.value);
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="serial-imei">
                  <span>Serial / IMEI</span>
                  <ConfidenceChip level={fieldConfidence.serialOrImei} />
                </label>
                <input
                  id="serial-imei"
                  placeholder="Optional"
                  value={serialOrImei}
                  onChange={(e) => {
                    markManualEdit('serialOrImei', e.target.value);
                    setSerialOrImei(e.target.value);
                  }}
                />
              </div>
            </div>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 12.5,
                fontWeight: 600,
                minHeight: 36,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={hasTaxBreakup}
                onChange={(e) => {
                  markManualEdit('hasTaxBreakup');
                  setHasTaxBreakup(e.target.checked);
                }}
              />
              Invoice shows CGST / SGST / IGST or &ldquo;Tax Invoice&rdquo; heading
            </label>
          </div>
        </GlassCard>
      </div>

      {/* Optional Extended Warranty / Protection Plan */}
      <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={addProtection}
            onChange={(e) => setAddProtection(e.target.checked)}
          />
          Add Third-Party Extended Warranty (Onsitego / Servify / OneAssist / Acko)
        </label>

        <div className={`collapsible ${addProtection ? 'open' : ''}`}>
          <div>
            <div className="form-grid-2" style={{ paddingTop: 6 }}>
              <div className="field">
                <label htmlFor="prot-provider">Provider</label>
                <input
                  id="prot-provider"
                  value={protProvider}
                  onChange={(e) => setProtProvider(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="prot-policy">Policy Number</label>
                <input
                  id="prot-policy"
                  value={protPolicy}
                  onChange={(e) => setProtPolicy(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="prot-help">Claim Phone / URL</label>
                <input
                  id="prot-help"
                  value={protHelpline}
                  onChange={(e) => setProtHelpline(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="prot-end">Coverage End Date</label>
                <input
                  id="prot-end"
                  type="date"
                  value={protEndDate}
                  onChange={(e) => setProtEndDate(e.target.value)}
                />
              </div>
            </div>
          </div>
        </div>
      </GlassCard>

      {validationError && (
        <div
          className="toast-banner"
          style={{ background: 'var(--tag-amber)', color: 'var(--ink-primary)' }}
        >
          {validationError}
        </div>
      )}

      {duplicateWarning && (
        <div
          className="toast-banner"
          style={{ background: 'var(--tag-amber)', color: 'var(--ink-primary)' }}
        >
          {duplicateWarning}
        </div>
      )}

      <button type="submit" className="cta-primary" disabled={saving}>
        {saving ? 'Saving...' : isEditing ? 'Save changes' : 'Save to Shield'}
      </button>
    </form>
  );
};
