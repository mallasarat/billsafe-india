import { PDFDocument } from 'pdf-lib';
import type { Deadline, PurchaseRecord, RedactionBox, ServiceLog } from '../../db/types';
import { formatDisplayDate, todayIstDateString } from '../../lib/date';
import { daysBetween } from '../../lib/date';

/**
 * Default normalized redaction boxes masking typical invoice header/footer areas
 * containing buyer phone, home address, GSTIN, and payment card/UPI details.
 */
export const DEFAULT_AUTO_REDACTION_BOXES: RedactionBox[] = [
  { x: 0.04, y: 0.14, width: 0.52, height: 0.13 }, // Customer billing name / address / phone block
  { x: 0.56, y: 0.14, width: 0.38, height: 0.09 }, // Buyer GSTIN / shipping phone block
  { x: 0.04, y: 0.78, width: 0.92, height: 0.12 }, // UPI / Card / Bank payment footer block
];

export interface ResalePassportSummary {
  productName: string;
  brandName: string;
  modelNumber?: string;
  purchaseDateLabel: string;
  storeName: string;
  remainingWarrantyBadge: string;
  serviceHistorySummary: string;
  verifiedFooter: string;
  redactionBoxesApplied: RedactionBox[];
}

export function buildResalePassportSummary(
  purchase: PurchaseRecord,
  deadlines: Deadline[],
  serviceLogs: ServiceLog[],
  customBoxes?: RedactionBox[],
  today: string = todayIstDateString(),
): ResalePassportSummary {
  const activeWarranties = deadlines
    .filter((d) => (d.type === 'warranty' || d.type === 'extended_warranty') && d.status !== 'expired')
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  let remainingWarrantyBadge = 'Out of Manufacturer Warranty';
  if (activeWarranties.length > 0) {
    const longest = activeWarranties[activeWarranties.length - 1];
    const days = daysBetween(today, longest.dueDate);
    if (days >= 0) {
      const months = Math.max(1, Math.round(days / 30));
      remainingWarrantyBadge = `${longest.componentLabel}: ~${months} Months Remaining (until ${formatDisplayDate(longest.dueDate)})`;
    }
  }

  const serviceHistorySummary =
    serviceLogs.length > 0
      ? `${serviceLogs.length} Authorized Service${serviceLogs.length > 1 ? 's' : ''} Logged`
      : 'Clean Ownership Record — No Pending Disputes';

  return {
    productName: purchase.productName,
    brandName: purchase.brandName,
    modelNumber: purchase.modelNumber,
    purchaseDateLabel: formatDisplayDate(purchase.purchaseDate),
    storeName: purchase.storeName,
    remainingWarrantyBadge,
    serviceHistorySummary,
    verifiedFooter: 'Verified via BillSafe India (Sensitive Personal & Payment Fields Redacted)',
    redactionBoxesApplied:
      customBoxes && customBoxes.length > 0 ? customBoxes : DEFAULT_AUTO_REDACTION_BOXES,
  };
}

/**
 * Renders a flattened PNG Resale Passport Card onto an HTMLCanvasElement.
 * All redacted invoice regions are permanently painted onto the rasterized canvas
 * so no underlying PDF/DOM text layer can be selected or unmasked by buyers.
 */
export async function renderFlattenedResalePassportPng(options: {
  summary: ResalePassportSummary;
  invoiceImageBuffer?: ArrayBuffer;
  invoiceMimeType?: string;
}): Promise<Uint8Array> {
  const width = 900;
  const height = options.invoiceImageBuffer ? 1280 : 640;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable for Resale Passport rendering');
  }

  // Background
  ctx.fillStyle = '#F4F7FB';
  ctx.fillRect(0, 0, width, height);

  // Header band
  ctx.fillStyle = '#0F2A4A';
  ctx.fillRect(0, 0, width, 150);

  ctx.fillStyle = '#22C55E';
  ctx.font = 'bold 20px sans-serif';
  ctx.fillText('VERIFIED RESALE PASSPORT', 40, 48);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 34px sans-serif';
  ctx.fillText(`${options.summary.brandName} ${options.summary.productName}`.slice(0, 42), 40, 94);

  ctx.fillStyle = '#CBD5E1';
  ctx.font = '18px sans-serif';
  ctx.fillText(
    `Purchased ${options.summary.purchaseDateLabel} • ${options.summary.storeName}`,
    40,
    128,
  );

  // Warranty badge card
  ctx.fillStyle = '#DCFCE7';
  ctx.fillRect(40, 178, width - 80, 74);
  ctx.fillStyle = '#15803D';
  ctx.font = 'bold 22px sans-serif';
  ctx.fillText(options.summary.remainingWarrantyBadge.slice(0, 62), 62, 223);

  // Service history card
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(40, 272, width - 80, 72);
  ctx.strokeStyle = '#DBE4EF';
  ctx.lineWidth = 2;
  ctx.strokeRect(40, 272, width - 80, 72);
  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 20px sans-serif';
  ctx.fillText(`Service Record: ${options.summary.serviceHistorySummary}`, 62, 316);

  // Rasterized & Redacted Invoice Preview
  if (options.invoiceImageBuffer && options.invoiceMimeType?.startsWith('image/')) {
    const blob = new Blob([options.invoiceImageBuffer], { type: options.invoiceMimeType });
    const imgUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = imgUrl;
      });

      const boxX = 40;
      const boxY = 370;
      const boxW = width - 80;
      const boxH = 810;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(boxX, boxY, boxW, boxH);

      const scale = Math.min(boxW / img.width, boxH / img.height);
      const drawW = img.width * scale;
      const drawH = img.height * scale;
      const offsetX = boxX + (boxW - drawW) / 2;
      const offsetY = boxY + (boxH - drawH) / 2;

      ctx.drawImage(img, offsetX, offsetY, drawW, drawH);

      // Permanently flatten redaction boxes over the rasterized image
      for (const box of options.summary.redactionBoxesApplied) {
        const rx = offsetX + box.x * drawW;
        const ry = offsetY + box.y * drawH;
        const rw = box.width * drawW;
        const rh = box.height * drawH;
        ctx.fillStyle = '#0F172A';
        ctx.fillRect(rx, ry, rw, rh);
        ctx.fillStyle = '#E2E8F0';
        ctx.font = 'bold 14px sans-serif';
        ctx.fillText('REDACTED', rx + 8, ry + Math.min(22, rh * 0.6));
      }
    } finally {
      URL.revokeObjectURL(imgUrl);
    }
  } else {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(40, 370, width - 80, 170);
    ctx.fillStyle = '#475569';
    ctx.font = '18px sans-serif';
    ctx.fillText('Personal phone, address, GSTIN & payment info are excluded.', 62, 435);
    ctx.fillText('Model: ' + (options.summary.modelNumber || 'On file'), 62, 475);
  }

  // Footer verification stamp
  ctx.fillStyle = '#0F2A4A';
  ctx.fillRect(0, height - 64, width, 64);
  ctx.fillStyle = '#E2E8F0';
  ctx.font = '16px sans-serif';
  ctx.fillText(options.summary.verifiedFooter, 40, height - 26);

  const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!pngBlob) {
    throw new Error('Failed to rasterize Resale Passport PNG');
  }
  return new Uint8Array(await pngBlob.arrayBuffer());
}

/**
 * Wraps the flattened rasterized PNG inside a single-page PDF so zero selectable text layers exist.
 */
export async function wrapFlattenedPassportPdf(pngBytes: Uint8Array): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const pngImage = await pdfDoc.embedPng(pngBytes);
  const page = pdfDoc.addPage([pngImage.width, pngImage.height]);
  page.drawImage(pngImage, {
    x: 0,
    y: 0,
    width: pngImage.width,
    height: pngImage.height,
  });
  return pdfDoc.save();
}
