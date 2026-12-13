import React, { useEffect, useRef, useState } from 'react';
import { Download, RotateCcw, ShieldCheck } from 'lucide-react';
import type { AttachmentBlob, Deadline, PurchaseRecord, RedactionBox, ServiceLog } from '../../db/types';
import { db, getOrCreateDeviceId } from '../../db/schema';
import { getCurrentSupabaseUser } from '../supabase/supabaseAuth';
import { enqueueOutboxMutations, stampSyncMetadata } from '../supabase/syncEngine';
import {
  DEFAULT_AUTO_REDACTION_BOXES,
  buildResalePassportSummary,
  renderFlattenedResalePassportPng,
  wrapFlattenedPassportPdf,
} from './resalePassport';
import { shareOrDownloadBytes } from '../../lib/download';
import { BackHeader, GlassCard, StatusTag } from '../../components';

interface ResalePassportModalProps {
  purchase: PurchaseRecord;
  deadlines: Deadline[];
  serviceLogs: ServiceLog[];
  invoiceImage?: AttachmentBlob;
  onChanged?: () => Promise<void> | void;
  onClose: () => void;
}

export const ResalePassportModal: React.FC<ResalePassportModalProps> = ({
  purchase,
  deadlines,
  serviceLogs,
  invoiceImage,
  onChanged,
  onClose,
}) => {
  const [boxes, setBoxes] = useState<RedactionBox[]>(
    invoiceImage?.redactionBoxes?.length
      ? invoiceImage.redactionBoxes
      : DEFAULT_AUTO_REDACTION_BOXES,
  );
  const [showBrushEditor, setShowBrushEditor] = useState(Boolean(invoiceImage));
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [previewBox, setPreviewBox] = useState<RedactionBox | null>(null);
  const [exporting, setExporting] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const summary = buildResalePassportSummary(purchase, deadlines, serviceLogs, boxes);

  useEffect(() => {
    if (!invoiceImage || !invoiceImage.mimeType.startsWith('image/')) return;
    const blob = new Blob([invoiceImage.blob], { type: invoiceImage.mimeType });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      imgRef.current = img;
      drawPreviewCanvas(img, boxes, previewBox);
    };
    img.src = url;
    return () => URL.revokeObjectURL(url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoiceImage]);

  useEffect(() => {
    if (imgRef.current && showBrushEditor) {
      drawPreviewCanvas(imgRef.current, boxes, previewBox);
    }
  }, [boxes, previewBox, showBrushEditor]);

  const drawPreviewCanvas = (
    img: HTMLImageElement,
    currentBoxes: RedactionBox[],
    draftBox: RedactionBox | null,
  ) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = Math.round((img.height / img.width) * w);
    canvas.height = h;

    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);

    for (const box of currentBoxes) {
      ctx.fillStyle = '#16131F';
      ctx.fillRect(box.x * w, box.y * h, box.width * w, box.height * h);
      ctx.fillStyle = '#D4F25A';
      ctx.font = 'bold 10px sans-serif';
      ctx.fillText('HIDDEN', box.x * w + 4, box.y * h + 13);
    }

    if (draftBox) {
      ctx.strokeStyle = '#6D4CFF';
      ctx.lineWidth = 2;
      ctx.strokeRect(draftBox.x * w, draftBox.y * h, draftBox.width * w, draftBox.height * h);
    }
  };

  const getNormalizedPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = getNormalizedPoint(e);
    setDragStart(pt);
    setPreviewBox({ x: pt.x, y: pt.y, width: 0, height: 0 });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragStart) return;
    const pt = getNormalizedPoint(e);
    setPreviewBox({
      x: Math.min(dragStart.x, pt.x),
      y: Math.min(dragStart.y, pt.y),
      width: Math.abs(pt.x - dragStart.x),
      height: Math.abs(pt.y - dragStart.y),
    });
  };

  const saveRedactionBoxes = async (next: RedactionBox[]) => {
    if (!invoiceImage) return;
    const now = new Date().toISOString();
    const deviceId = await getOrCreateDeviceId(db);
    const userId = getCurrentSupabaseUser()?.uid ?? invoiceImage.userId;
    const latest = (await db.attachments.get(invoiceImage.id)) ?? invoiceImage;
    const updated = stampSyncMetadata(
      { ...latest, redactionBoxes: next },
      { deviceId, userId, nowIso: now, deletedAt: latest.deletedAt ?? null, fallbackCreatedAt: latest.capturedAt },
    );
    await db.transaction('rw', [db.attachments, db.syncOutbox], async () => {
      await db.attachments.put(updated);
      await enqueueOutboxMutations(
        [
          {
            table: 'attachments',
            recordId: updated.id,
            operation: 'upsert',
            updatedAt: updated.updatedAt!,
          },
        ],
        db,
        now,
      );
    });
    await onChanged?.();
  };

  const handlePointerUp = async () => {
    if (previewBox && previewBox.width > 0.02 && previewBox.height > 0.015) {
      const next = [...boxes, previewBox];
      setBoxes(next);
      await saveRedactionBoxes(next);
    }
    setDragStart(null);
    setPreviewBox(null);
  };

  const handleResetBoxes = async () => {
    setBoxes(DEFAULT_AUTO_REDACTION_BOXES);
    await saveRedactionBoxes(DEFAULT_AUTO_REDACTION_BOXES);
  };

  const handleExport = async (format: 'png' | 'pdf') => {
    setExporting(true);
    setStatusError(null);
    try {
      const pngBytes = await renderFlattenedResalePassportPng({
        summary,
        invoiceImageBuffer: invoiceImage?.blob,
        invoiceMimeType: invoiceImage?.mimeType,
      });
      const slug = purchase.productName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      if (format === 'png') {
        await shareOrDownloadBytes({
          bytes: pngBytes,
          fileName: `BillSafe-Resale-Passport-${slug}.png`,
          mimeType: 'image/png',
          title: `Verified Resale Passport — ${purchase.productName}`,
          text: `${summary.remainingWarrantyBadge} • ${summary.serviceHistorySummary}`,
        });
      } else {
        const pdfBytes = await wrapFlattenedPassportPdf(pngBytes);
        await shareOrDownloadBytes({
          bytes: pdfBytes,
          fileName: `BillSafe-Resale-Passport-${slug}.pdf`,
          mimeType: 'application/pdf',
          title: `Verified Resale Passport — ${purchase.productName}`,
        });
      }
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Unable to export Resale Passport.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="stagger-list" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <BackHeader
        eyebrow="Resale Passport"
        title="Sell with proof"
        backLabel="Back to item"
        onBack={onClose}
      />

      {statusError && <div className="toast-banner">{statusError}</div>}

      {/* Tilted Hero Passport Card (Resale.dc.html) */}
      <GlassCard
        variant="hero"
        style={{
          padding: 18,
          margin: '2px 4px',
          transform: 'rotate(-0.6deg)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <div className="h" style={{ fontSize: 22, fontWeight: 700, lineHeight: 1.1 }}>
              {summary.brandName}
              <br />
              {summary.productName}
            </div>
            <div className="muted" style={{ marginTop: 4 }}>
              Bought {summary.purchaseDateLabel} · {summary.storeName}
            </div>
          </div>
          <div
            style={{
              width: 56,
              height: 56,
              borderRadius: 28,
              background: 'var(--lime)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              transform: 'rotate(8deg)',
              flex: 'none',
            }}
          >
            <ShieldCheck size={26} strokeWidth={2.4} color="var(--ink-primary)" />
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
          <StatusTag tone="ink" style={{ fontSize: 12, padding: '5px 10px' }}>
            {summary.remainingWarrantyBadge}
          </StatusTag>
          <StatusTag tone="mint" style={{ fontSize: 12, padding: '5px 10px' }}>
            {summary.serviceHistorySummary}
          </StatusTag>
        </div>

        {/* Redacted Invoice Preview / Placeholder */}
        <div style={{ marginTop: 14, background: '#fff', borderRadius: 16, padding: 12 }}>
          {invoiceImage && invoiceImage.mimeType.startsWith('image/') && showBrushEditor ? (
            <canvas
              ref={canvasRef}
              width={320}
              style={{
                width: '100%',
                borderRadius: 10,
                touchAction: 'none',
                cursor: 'crosshair',
              }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
            />
          ) : (
            <div>
              <div style={{ height: 7, width: 96, background: '#cfcae0', borderRadius: 4 }} />
              <div style={{ height: 6, width: '75%', background: '#e3dff0', borderRadius: 3, marginTop: 8 }} />
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <div style={{ height: 18, flex: 1, background: 'var(--ink-primary)', borderRadius: 4 }} />
                <div style={{ height: 18, width: 80, background: 'var(--ink-primary)', borderRadius: 4 }} />
              </div>
              <div style={{ height: 18, width: 150, background: 'var(--ink-primary)', borderRadius: 4, marginTop: 8 }} />
            </div>
          )}
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--ink-secondary)', marginTop: 8 }}>
            Phone, address, GSTIN and payment details hidden
          </div>
        </div>

        <div
          style={{
            fontSize: 11,
            fontWeight: 600,
            color: 'var(--ink-secondary)',
            marginTop: 12,
            textAlign: 'center',
          }}
        >
          Verified via BillSafe
        </div>
      </GlassCard>

      {/* Blur Brush Bar (Resale.dc.html) */}
      <GlassCard style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: 14 }}>Hide something else</div>
          <div className="muted" style={{ fontSize: 12 }}>
            {invoiceImage && invoiceImage.mimeType.startsWith('image/')
              ? 'Drag over any region on the bill above before export.'
              : 'Attach a raster invoice image to paint extra blur boxes.'}
          </div>
        </div>
        {invoiceImage && invoiceImage.mimeType.startsWith('image/') ? (
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="pill-btn pill-btn-lime pill-btn-sm"
              aria-label="Open blur brush"
              onClick={() => setShowBrushEditor(true)}
            >
              Blur brush
            </button>
            <button
              type="button"
              className="pill-btn pill-btn-sm"
              aria-label="Reset redaction boxes"
              onClick={handleResetBoxes}
            >
              <RotateCcw size={13} />
            </button>
          </div>
        ) : (
          <StatusTag tone="lavender">Summary card</StatusTag>
        )}
      </GlassCard>

      <button
        type="button"
        className="cta-primary"
        disabled={exporting}
        onClick={() => handleExport('png')}
      >
        <Download size={17} /> Share to WhatsApp
      </button>

      <button
        type="button"
        className="pill-btn"
        disabled={exporting}
        onClick={() => handleExport('pdf')}
      >
        <Download size={14} /> Export Flattened PDF
      </button>
    </div>
  );
};
