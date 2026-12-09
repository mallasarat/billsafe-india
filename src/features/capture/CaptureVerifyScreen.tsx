import React, { useEffect, useState } from 'react';
import {
  Camera,
  AlertTriangle,
  ShieldCheck,
  ScanLine,
  ExternalLink,
  Trash2,
  Sparkles,
  QrCode,
  X,
} from 'lucide-react';
import { db } from '../../db/schema';
import type {
  AttachmentBlob,
  AttachmentKind,
  ItemCategory,
  PurchaseRecord,
  StoreType,
} from '../../db/types';
import { createUuid, formatInrFromPaise, paiseFromRupees } from '../../lib/inr';
import { todayIstDateString } from '../../lib/date';
import { evaluatePakkaBill } from '../pakkabill/validator';
import { analyzeLifecycleLabel } from './lifecycleScanner';
import { CATEGORY_PRESETS, buildDefaultDeadlines } from '../deadlines/engine';
import { findBrandInCatalog } from '../claims/brandCatalog';
import { prepareFileForVault } from './imageCompression';
import type { FieldConfidence, InvoiceOcrExtraction } from './ocrParser';
import { runDocumentOcr } from './ocrRunner';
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

interface CaptureVerifyScreenProps {
  initialSharedFiles?: File[];
  initialSharedNote?: string;
  onClearSharedFiles?: () => void;
  onSaved: (purchaseId: string) => void;
  onClose?: () => void;
}

export const CaptureVerifyScreen: React.FC<CaptureVerifyScreenProps> = ({
  initialSharedFiles,
  initialSharedNote,
  onClearSharedFiles,
  onSaved,
  onClose,
}) => {
  const [scanMode, setScanMode] = useState<'bill' | 'box_label'>('bill');
  const [attachments, setAttachments] = useState<PendingAttachmentDraft[]>([]);
  const [attachmentKind, setAttachmentKind] = useState<AttachmentKind>('invoice');

  const [productName, setProductName] = useState('');
  const [brandName, setBrandName] = useState('');
  const [category, setCategory] = useState<ItemCategory>('major_appliance');
  const [storeName, setStoreName] = useState('');
  const [storeType, setStoreType] = useState<StoreType>('offline');
  const [purchaseDate, setPurchaseDate] = useState(todayIstDateString());
  const [amountRupees, setAmountRupees] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [sellerGstin, setSellerGstin] = useState('');
  const [paymentMode, setPaymentMode] = useState('');
  const [hasTaxBreakup, setHasTaxBreakup] = useState(true);
  const [isExempt, setIsExempt] = useState(false);

  // OCR & Barcode Scanner state
  const [ocrScanning, setOcrScanning] = useState(false);
  const [ocrProgress, setOcrProgress] = useState<{ percent: number; status: string } | null>(null);
  const [ocrNote, setOcrNote] = useState<string | null>(null);
  const [detectedBarcodes, setDetectedBarcodes] = useState<string[]>([]);
  const [fieldConfidence, setFieldConfidence] = useState<
    Partial<Record<ConfidenceFieldKey, FieldConfidence>>
  >({});

  // Box / Rating-Plate Lifecycle fields
  const [labelText, setLabelText] = useState('');
  const [mfgDate, setMfgDate] = useState('');
  const [bisReg, setBisReg] = useState('');
  const [modelNumber, setModelNumber] = useState('');
  const [serialOrImei, setSerialOrImei] = useState('');

  // Third-Party Extended Warranty / Protection Plan
  const [addProtection, setAddProtection] = useState(false);
  const [protProvider, setProtProvider] = useState('Onsitego');
  const [protPolicy, setProtPolicy] = useState('');
  const [protHelpline, setProtHelpline] = useState('');
  const [protEndDate, setProtEndDate] = useState('');

  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const applyOcrExtraction = (
    ext: InvoiceOcrExtraction,
    rawText: string,
    forceOverwrite = false,
  ) => {
    const nextConf: Partial<Record<ConfidenceFieldKey, FieldConfidence>> = { ...fieldConfidence };

    if (ext.productName && (forceOverwrite || !productName)) {
      setProductName(ext.productName.value);
      nextConf.productName = ext.productName.confidence;
    }
    if (ext.brandName && (forceOverwrite || !brandName)) {
      setBrandName(ext.brandName.value);
      nextConf.brandName = ext.brandName.confidence;
    }
    if (ext.category && (forceOverwrite || !brandName)) {
      setCategory(ext.category.value);
      nextConf.category = ext.category.confidence;
    }
    if (ext.storeName && (forceOverwrite || !storeName)) {
      setStoreName(ext.storeName.value);
      nextConf.storeName = ext.storeName.confidence;
    }
    if (ext.storeType && (forceOverwrite || !storeName)) {
      setStoreType(ext.storeType.value);
    }
    if (ext.purchaseDate && (forceOverwrite || purchaseDate === todayIstDateString())) {
      setPurchaseDate(ext.purchaseDate.value);
      nextConf.purchaseDate = ext.purchaseDate.confidence;
    }
    if (ext.amountRupees && (forceOverwrite || !amountRupees)) {
      setAmountRupees(ext.amountRupees.value);
      nextConf.amountRupees = ext.amountRupees.confidence;
    }
    if (ext.invoiceNumber && (forceOverwrite || !invoiceNumber)) {
      setInvoiceNumber(ext.invoiceNumber.value);
      nextConf.invoiceNumber = ext.invoiceNumber.confidence;
    }
    if (ext.sellerGstin && (forceOverwrite || !sellerGstin)) {
      setSellerGstin(ext.sellerGstin.value);
      nextConf.sellerGstin = ext.sellerGstin.confidence;
    }
    if (ext.paymentMode && (forceOverwrite || !paymentMode)) {
      setPaymentMode(ext.paymentMode.value);
      nextConf.paymentMode = ext.paymentMode.confidence;
    }
    if (ext.modelNumber && (forceOverwrite || !modelNumber)) {
      setModelNumber(ext.modelNumber.value);
      nextConf.modelNumber = ext.modelNumber.confidence;
    }
    if (ext.serialOrImei && (forceOverwrite || !serialOrImei)) {
      setSerialOrImei(ext.serialOrImei.value);
      nextConf.serialOrImei = ext.serialOrImei.confidence;
    }
    if (ext.hasTaxMention) {
      setHasTaxBreakup(true);
    }
    if (rawText && (forceOverwrite || !labelText)) {
      setLabelText(rawText.slice(0, 600));
    }
    if (ext.lifecycle.mfgDate && (forceOverwrite || !mfgDate)) {
      setMfgDate(ext.lifecycle.mfgDate);
    }
    if (ext.lifecycle.bisRegistrationNumber && (forceOverwrite || !bisReg)) {
      setBisReg(ext.lifecycle.bisRegistrationNumber);
    }
    if (ext.barcodes.length > 0) {
      setDetectedBarcodes((prev) => Array.from(new Set([...prev, ...ext.barcodes])));
    }
    setFieldConfidence(nextConf);
  };

  const runOcrForFile = async (file: File, forceOverwrite = false) => {
    setOcrScanning(true);
    setOcrNote(null);
    setOcrProgress({ percent: 8, status: 'Preparing scan...' });
    try {
      const res = await runDocumentOcr(file, (percent, status) => {
        setOcrProgress({ percent, status });
      });
      applyOcrExtraction(res.extraction, res.rawText, forceOverwrite);
      if (res.note) {
        setOcrNote(res.note);
      } else if (res.source !== 'fallback_empty') {
        setOcrNote(
          `Auto-extracted fields (${res.source === 'pdf_text' ? 'Digital PDF' : 'Client OCR'}${res.barcodes.length ? ` + ${res.barcodes.length} barcode(s)` : ''}) in ${(res.durationMs / 1000).toFixed(1)}s.`,
        );
      }
    } finally {
      setOcrScanning(false);
      setOcrProgress(null);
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
        const prepared: PendingAttachmentDraft[] = [];
        for (const file of incoming) {
          const item = await prepareFileForVault(file);
          prepared.push({
            id: createUuid(),
            kind: file.type === 'application/pdf' ? 'pdf_invoice' : 'invoice',
            sourceFile: file,
            ...item,
          });
        }
        setAttachments((prev) => [...prev, ...prepared].slice(0, 6));
        onClearSharedFiles?.();
        if (incoming[0]) {
          await runOcrForFile(incoming[0]);
        }
      })();
    } else {
      onClearSharedFiles?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSharedFiles, initialSharedNote, onClearSharedFiles]);

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const remaining = Math.max(0, 6 - attachments.length);
    const list = Array.from(files).slice(0, remaining);
    const drafts: PendingAttachmentDraft[] = [];
    for (const f of list) {
      const prep = await prepareFileForVault(f);
      drafts.push({
        id: createUuid(),
        kind: f.type === 'application/pdf' && attachmentKind === 'invoice' ? 'pdf_invoice' : attachmentKind,
        sourceFile: f,
        ...prep,
      });
    }
    setAttachments((prev) => [...prev, ...drafts]);
    if (list[0]) {
      await runOcrForFile(list[0]);
    }
  };

  const handleAnalyzeBoxLabel = () => {
    const analysis = analyzeLifecycleLabel({
      rawText: labelText,
      mfgDate: mfgDate || undefined,
      purchaseDate,
      category,
    });
    if (analysis.mfgDate) setMfgDate(analysis.mfgDate);
    if (analysis.bisRegistrationNumber) setBisReg(analysis.bisRegistrationNumber);
    if (analysis.modelNumber && !modelNumber) setModelNumber(analysis.modelNumber);
    if (analysis.serialOrImei && !serialOrImei) setSerialOrImei(analysis.serialOrImei);
  };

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
    if (!productName.trim() || !brandName.trim()) return;

    setSaving(true);
    try {
      const normalizedStore = (storeName.trim() || 'Unknown Store').toLowerCase();
      const existing = await db.purchases
        .where('normalizedStoreName')
        .equals(normalizedStore)
        .toArray();
      const isDup = existing.some(
        (item) =>
          (invoiceNumber.trim() && item.invoiceNumber === invoiceNumber.trim()) ||
          (item.purchaseDate === purchaseDate && item.amountMinor === amountMinor && amountMinor > 0),
      );
      if (isDup && !duplicateWarning) {
        setDuplicateWarning(
          'A matching purchase from this store/date/invoice already exists. Click Save again to store anyway.',
        );
        setSaving(false);
        return;
      }

      const now = new Date().toISOString();
      const matchedBrand = findBrandInCatalog(brandName);
      const purchaseId = createUuid();

      const purchase: PurchaseRecord = {
        id: purchaseId,
        productName: productName.trim(),
        brandId: matchedBrand?.brandId,
        brandName: matchedBrand?.displayName || brandName.trim(),
        category,
        storeName: storeName.trim() || 'Local / Unknown Store',
        normalizedStoreName: normalizedStore,
        storeType,
        purchaseDate,
        mfgDate: mfgDate.trim() || undefined,
        expectedEndOfLife: lifecyclePreview.expectedEndOfLife,
        bisRegistrationNumber: bisReg.trim() || lifecyclePreview.bisRegistrationNumber,
        amountMinor,
        currency: 'INR',
        invoiceNumber: invoiceNumber.trim() || undefined,
        sellerGstin: sellerGstin.trim().toUpperCase() || undefined,
        pakkaBillStatus: pakkaAssessment.status,
        protectionPlan:
          addProtection && protPolicy.trim() && protEndDate
            ? {
                providerName: protProvider.trim() || 'Third-Party Plan',
                policyNumber: protPolicy.trim(),
                claimPhoneOrUrl: protHelpline.trim(),
                startDate: purchaseDate,
                endDate: protEndDate,
              }
            : undefined,
        modelNumber: modelNumber.trim() || undefined,
        serialOrImei: serialOrImei.trim() || undefined,
        paymentMode: paymentMode.trim() || undefined,
        tags: [],
        duplicateFlag: isDup,
        createdAt: now,
        updatedAt: now,
      };

      const deadlines = buildDefaultDeadlines(purchase, todayIstDateString());
      const blobRows: AttachmentBlob[] = attachments.map((att) => ({
        id: att.id,
        purchaseId,
        kind: att.kind,
        mimeType: att.mimeType,
        fileName: att.fileName,
        width: att.width,
        height: att.height,
        byteSize: att.byteSize,
        blob: att.buffer,
        capturedAt: now,
      }));

      await db.transaction('rw', [db.purchases, db.deadlines, db.attachments], async () => {
        await db.purchases.put(purchase);
        if (deadlines.length > 0) await db.deadlines.bulkPut(deadlines);
        if (blobRows.length > 0) await db.attachments.bulkPut(blobRows);
      });

      onSaved(purchaseId);
    } finally {
      setSaving(false);
    }
  };

  const pakkaBannerBg =
    pakkaAssessment.status === 'verified'
      ? 'var(--tag-mint)'
      : pakkaAssessment.status === 'kacha_warning'
        ? 'var(--tag-coral)'
        : pakkaAssessment.status === 'exempt'
          ? 'var(--tag-lavender)'
          : 'var(--tag-amber)';

  return (
    <form onSubmit={handleSave} className="stagger-list" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Header (Scan.dc.html) */}
      <div className="row-between">
        <div>
          <div className="lab">At the counter</div>
          <div className="h" style={{ fontSize: 27, fontWeight: 700, lineHeight: 1.15 }}>
            Pakka Bill check
          </div>
        </div>
        {onClose && (
          <button
            type="button"
            aria-label="Close"
            className="glass icon-circle glass-interactive"
            onClick={onClose}
          >
            <X size={20} strokeWidth={2.4} />
          </button>
        )}
      </div>

      {/* Scanner Viewfinder Card (Scan.dc.html) */}
      <GlassCard
        variant="hero"
        style={{
          height: 204,
          padding: 0,
        }}
      >
        <div
          style={{
            position: 'absolute',
            left: '50%',
            top: 22,
            width: 206,
            height: 146,
            background: '#fff',
            borderRadius: 8,
            transform: 'translateX(-50%) rotate(-3deg)',
            boxShadow: 'var(--shadow-paper)',
            padding: 14,
          }}
          aria-hidden="true"
        >
          <div style={{ height: 8, width: 90, background: '#cfcae0', borderRadius: 4 }} />
          <div style={{ height: 6, width: 140, background: '#e3dff0', borderRadius: 3, marginTop: 10 }} />
          <div style={{ height: 6, width: 120, background: '#e3dff0', borderRadius: 3, marginTop: 8 }} />
          <div style={{ height: 6, width: 150, background: '#e3dff0', borderRadius: 3, marginTop: 8 }} />
          <div className="h" style={{ marginTop: 14, fontSize: 20, fontWeight: 700, textAlign: 'right' }}>
            {amountMinor > 0 ? formatInrFromPaise(amountMinor) : '₹0'}
          </div>
        </div>

        {/* Lime Laser Scan Line */}
        <div
          style={{
            position: 'absolute',
            left: 54,
            right: 54,
            top: 96,
            height: 3,
            borderRadius: 2,
            background: 'var(--lime)',
            boxShadow: '0 0 0 6px rgba(212, 242, 90, 0.35)',
          }}
          aria-hidden="true"
        />

        {/* Viewfinder Corner Brackets */}
        <div style={{ position: 'absolute', left: 20, top: 20, width: 28, height: 28, borderLeft: '4px solid var(--ink-primary)', borderTop: '4px solid var(--ink-primary)', borderRadius: '10px 0 0 0' }} />
        <div style={{ position: 'absolute', right: 20, top: 20, width: 28, height: 28, borderRight: '4px solid var(--ink-primary)', borderTop: '4px solid var(--ink-primary)', borderRadius: '0 10px 0 0' }} />
        <div style={{ position: 'absolute', left: 20, bottom: 56, width: 28, height: 28, borderLeft: '4px solid var(--ink-primary)', borderBottom: '4px solid var(--ink-primary)', borderRadius: '0 0 0 10px' }} />
        <div style={{ position: 'absolute', right: 20, bottom: 56, width: 28, height: 28, borderRight: '4px solid var(--ink-primary)', borderBottom: '4px solid var(--ink-primary)', borderRadius: '0 0 10px 0' }} />

        {/* Bottom Mode & Capture Pills */}
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 10,
            display: 'flex',
            justifyContent: 'center',
            gap: 8,
            padding: '0 12px',
          }}
        >
          <button
            type="button"
            className={`pill-btn pill-btn-sm ${scanMode === 'bill' ? 'pill-btn-dark' : ''}`}
            style={scanMode === 'bill' ? { color: 'var(--lime)' } : undefined}
            onClick={() => setScanMode('bill')}
          >
            Bill
          </button>
          <button
            type="button"
            className={`pill-btn pill-btn-sm ${scanMode === 'box_label' ? 'pill-btn-dark' : ''}`}
            style={scanMode === 'box_label' ? { color: 'var(--lime)' } : undefined}
            onClick={() => setScanMode('box_label')}
          >
            Box label
          </button>
          <label className="pill-btn pill-btn-sm pill-btn-lime" style={{ cursor: 'pointer' }}>
            <Camera size={13} /> Camera
            <input
              type="file"
              accept="image/*"
              capture="environment"
              style={{ display: 'none' }}
              onChange={(e) => {
                handleFilesSelected(e.target.files);
                e.currentTarget.value = '';
              }}
            />
          </label>
          <label className="pill-btn pill-btn-sm" style={{ cursor: 'pointer' }}>
            PDF / File ({attachments.length}/6)
            <input
              type="file"
              accept="image/*,application/pdf"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                handleFilesSelected(e.target.files);
                e.currentTarget.value = '';
              }}
            />
          </label>
        </div>
      </GlassCard>

      {/* Attachment Category + Uploaded Files + OCR Progress */}
      {(attachments.length > 0 || ocrProgress || ocrNote || detectedBarcodes.length > 0) && (
        <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="row-between">
            <span className="lab">Attachments ({attachments.length}/6)</span>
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

          {attachments.map((att) => (
            <div key={att.id} className="glass-row-item">
              <div style={{ fontSize: 12, flex: 1, minWidth: 0 }}>
                <strong>{att.kind.replace(/_/g, ' ')}</strong> · {att.fileName} (
                {Math.round(att.byteSize / 1024)} KB)
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                {att.sourceFile && (
                  <button
                    type="button"
                    className="pill-btn pill-btn-sm"
                    disabled={ocrScanning}
                    onClick={() => runOcrForFile(att.sourceFile!, true)}
                    title="Re-scan OCR & Barcodes"
                  >
                    <Sparkles size={12} /> Scan
                  </button>
                )}
                <button
                  type="button"
                  className="pill-btn pill-btn-sm"
                  onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}

          {ocrProgress && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="row-between" style={{ fontSize: 12, fontWeight: 700 }}>
                <span>{ocrProgress.status}</span>
                <span className="mono">{ocrProgress.percent}%</span>
              </div>
              <div style={{ height: 6, borderRadius: 999, background: 'rgba(22,19,31,0.1)', overflow: 'hidden' }}>
                <div
                  style={{
                    width: `${ocrProgress.percent}%`,
                    height: '100%',
                    background: 'var(--ink-primary)',
                    transition: 'width 0.2s ease',
                  }}
                />
              </div>
            </div>
          )}

          {ocrNote && <div className="toast-banner">{ocrNote}</div>}

          {detectedBarcodes.length > 0 && (
            <div className="row-wrap" style={{ alignItems: 'center' }}>
              <span className="lab" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <QrCode size={13} /> Barcodes:
              </span>
              {detectedBarcodes.map((code) => (
                <button
                  key={code}
                  type="button"
                  className="tag tag-lavender mono"
                  style={{ cursor: 'pointer' }}
                  onClick={() => setSerialOrImei(code)}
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
            Legal Metrology Box Label &amp; Rating-Plate Scanner
          </div>
          <div className="muted">
            Paste or scan label text to detect 12+ month old stock, extract MFG Date, BIS
            R-/CM/L- numbers, and Model/Serial for no-bill Day-1 onboarding.
          </div>
          <div className="field">
            <label htmlFor="label-ocr-text">Label / Rating-Plate Text</label>
            <textarea
              id="label-ocr-text"
              rows={3}
              placeholder="e.g. Model No: LS-Q18YNZA, Serial No: 408KMPV09, MFG Aug 2025, R-41012345"
              value={labelText}
              onChange={(e) => setLabelText(e.target.value)}
            />
          </div>
          <button type="button" className="pill-btn" onClick={handleAnalyzeBoxLabel}>
            <ScanLine size={14} /> Extract MFG, BIS &amp; Serial
          </button>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div className="field">
              <label htmlFor="mfg-month">MFG Date (YYYY-MM)</label>
              <input
                id="mfg-month"
                type="month"
                value={mfgDate}
                onChange={(e) => setMfgDate(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="bis-reg">BIS R- / CM/L- No.</label>
              <input
                id="bis-reg"
                placeholder="R-41012345"
                value={bisReg}
                onChange={(e) => setBisReg(e.target.value)}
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

          {lifecyclePreview.bisLookupUrl && (
            <a
              href={lifecyclePreview.bisLookupUrl}
              target="_blank"
              rel="noreferrer"
              className="pill-btn pill-btn-sm"
            >
              <ExternalLink size={13} /> Verify {lifecyclePreview.bisRegistrationNumber} on BIS Portal
            </a>
          )}
        </GlassCard>
      )}

      {/* Live Pakka Bill Assessment + Confidence Summary (Scan.dc.html) */}
      <GlassCard style={{ padding: '14px 16px' }}>
        <div
          style={{
            display: 'flex',
            gap: 12,
            alignItems: 'flex-start',
            background: pakkaBannerBg,
            borderRadius: 20,
            padding: '12px 14px',
          }}
        >
          {pakkaAssessment.status === 'verified' ? (
            <ShieldCheck style={{ flex: 'none', marginTop: 1 }} size={22} strokeWidth={2.3} />
          ) : (
            <AlertTriangle style={{ flex: 'none', marginTop: 1 }} size={22} strokeWidth={2.3} />
          )}
          <div>
            <div className="h" style={{ fontWeight: 700, fontSize: 16 }}>
              {pakkaAssessment.guidanceTitle}
            </div>
            <div style={{ fontSize: 13, lineHeight: 1.4, marginTop: 2 }}>
              {pakkaAssessment.guidanceMessage}
            </div>
          </div>
        </div>

        <div style={{ marginTop: 6 }}>
          <div className="glass-row-item">
            <span className="lab">Product</span>
            <span style={{ fontWeight: 600, fontSize: 14, flex: 1, textAlign: 'right' }}>
              {productName || 'Not entered'}
            </span>
            <ConfidenceChip level={fieldConfidence.productName} missing={!productName.trim()} />
          </div>
          <div className="glass-row-item">
            <span className="lab">Amount</span>
            <span style={{ fontWeight: 600, fontSize: 14, flex: 1, textAlign: 'right' }}>
              {amountMinor > 0 ? formatInrFromPaise(amountMinor) : 'Not entered'}
            </span>
            <ConfidenceChip level={fieldConfidence.amountRupees} />
          </div>
          <div className="glass-row-item">
            <span className="lab">Invoice no.</span>
            <span style={{ fontWeight: 600, fontSize: 14, flex: 1, textAlign: 'right' }}>
              {invoiceNumber || 'Not found'}
            </span>
            <ConfidenceChip
              level={fieldConfidence.invoiceNumber}
              missing={!invoiceNumber.trim() && !isExempt}
            />
          </div>
          <div className="glass-row-item">
            <span className="lab">Seller GSTIN</span>
            <span className="mono" style={{ fontWeight: 600, fontSize: 13, flex: 1, textAlign: 'right' }}>
              {sellerGstin || 'Not found'}
            </span>
            <ConfidenceChip
              level={fieldConfidence.sellerGstin}
              missing={!sellerGstin.trim() && !isExempt}
            />
          </div>
        </div>

        {/* Exempt / Secondhand Switch */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, marginTop: 4 }}>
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
      <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="h" style={{ fontWeight: 700, fontSize: 15 }}>
          Purchase &amp; Warranty Details
        </div>

        <div className="field">
          <label htmlFor="prod-name">
            Product Name * <ConfidenceChip level={fieldConfidence.productName} />
          </label>
          <input
            id="prod-name"
            required
            placeholder="e.g. 1.5T Dual Inverter Split AC"
            value={productName}
            onChange={(e) => setProductName(e.target.value)}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div className="field">
            <label htmlFor="brand-name">
              Brand * <ConfidenceChip level={fieldConfidence.brandName} />
            </label>
            <input
              id="brand-name"
              required
              placeholder="e.g. LG, Samsung, Voltas"
              value={brandName}
              onChange={(e) => setBrandName(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="category-select">Category</label>
            <select
              id="category-select"
              value={category}
              onChange={(e) => setCategory(e.target.value as ItemCategory)}
            >
              {(Object.keys(CATEGORY_PRESETS) as ItemCategory[]).map((cat) => (
                <option key={cat} value={cat}>
                  {CATEGORY_PRESETS[cat].label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div className="field">
            <label htmlFor="purchase-date">Tax Invoice Date *</label>
            <input
              id="purchase-date"
              type="date"
              required
              value={purchaseDate}
              onChange={(e) => setPurchaseDate(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="amount-inr">Amount Paid (INR ₹)</label>
            <input
              id="amount-inr"
              type="number"
              min="0"
              placeholder="42000"
              value={amountRupees}
              onChange={(e) => setAmountRupees(e.target.value)}
            />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 0.8fr', gap: 8 }}>
          <div className="field">
            <label htmlFor="store-name">Store / Seller Name</label>
            <input
              id="store-name"
              placeholder="Croma / Amazon / Local Dealer"
              value={storeName}
              onChange={(e) => setStoreName(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="store-type">Channel</label>
            <select
              id="store-type"
              value={storeType}
              onChange={(e) => setStoreType(e.target.value as StoreType)}
            >
              <option value="offline">Offline Shop</option>
              <option value="online">Online</option>
            </select>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div className="field">
            <label htmlFor="invoice-no">Invoice Number</label>
            <input
              id="invoice-no"
              placeholder="INV-2026-101"
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="seller-gstin">Seller 15-Char GSTIN</label>
            <input
              id="seller-gstin"
              className="mono"
              maxLength={15}
              placeholder="27AAACR5055K1Z5"
              value={sellerGstin}
              onChange={(e) => setSellerGstin(e.target.value.toUpperCase())}
            />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div className="field">
            <label htmlFor="model-no">Model Number</label>
            <input
              id="model-no"
              placeholder="Optional"
              value={modelNumber}
              onChange={(e) => setModelNumber(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="serial-imei">Serial / IMEI</label>
            <input
              id="serial-imei"
              placeholder="Optional"
              value={serialOrImei}
              onChange={(e) => setSerialOrImei(e.target.value)}
            />
          </div>
        </div>

        <div className="field">
          <label htmlFor="payment-mode">Payment Mode</label>
          <input
            id="payment-mode"
            placeholder="e.g. UPI, Credit Card, Cash"
            value={paymentMode}
            onChange={(e) => setPaymentMode(e.target.value)}
          />
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 600 }}>
          <input
            type="checkbox"
            checked={hasTaxBreakup}
            onChange={(e) => setHasTaxBreakup(e.target.checked)}
          />
          Invoice shows CGST / SGST / IGST or &ldquo;Tax Invoice&rdquo; heading
        </label>
      </GlassCard>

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
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, paddingTop: 6 }}>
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

      {duplicateWarning && (
        <div
          className="toast-banner"
          style={{ background: 'var(--tag-amber)', color: 'var(--ink-primary)' }}
        >
          {duplicateWarning}
        </div>
      )}

      <button type="submit" className="cta-primary" disabled={saving}>
        {saving ? 'Saving...' : 'Save to Shield'}
      </button>
    </form>
  );
};
