import { PDFDocument, StandardFonts, rgb, type PDFPage, type PDFFont } from 'pdf-lib';
import type { AttachmentBlob, Deadline, PurchaseRecord, RepairHandover } from '../../db/types';
import { formatDisplayDate, todayIstDateString } from '../../lib/date';
import { formatInrFromPaise } from '../../lib/inr';
import {
  CONSUMER_RIGHTS_CHEAT_CARD,
  evaluateEscalationReadiness,
  generateNodalOfficerNoticeText,
} from './escalationEngine';

function sanitizeWinAnsi(text: string): string {
  // Standard pdf-lib Helvetica supports WinAnsi; replace ₹ with Rs. for guaranteed PDF rendering
  return text.replace(/₹/g, 'Rs.').replace(/[^\x20-\x7E\n]/g, ' ');
}

function drawWrappedText(
  page: PDFPage,
  text: string,
  options: {
    x: number;
    y: number;
    maxWidth: number;
    font: PDFFont;
    size: number;
    lineHeight?: number;
    color?: ReturnType<typeof rgb>;
  },
): number {
  const lineHeight = options.lineHeight ?? options.size * 1.4;
  const paragraphs = sanitizeWinAnsi(text).split('\n');
  let cursorY = options.y;

  for (const paragraph of paragraphs) {
    if (!paragraph.trim()) {
      cursorY -= lineHeight * 0.6;
      continue;
    }
    const words = paragraph.split(/\s+/);
    let line = '';
    for (const word of words) {
      const testLine = line ? `${line} ${word}` : word;
      const width = options.font.widthOfTextAtSize(testLine, options.size);
      if (width > options.maxWidth && line) {
        page.drawText(line, {
          x: options.x,
          y: cursorY,
          size: options.size,
          font: options.font,
          color: options.color ?? rgb(0.08, 0.11, 0.16),
        });
        cursorY -= lineHeight;
        line = word;
      } else {
        line = testLine;
      }
    }
    if (line) {
      page.drawText(line, {
        x: options.x,
        y: cursorY,
        size: options.size,
        font: options.font,
        color: options.color ?? rgb(0.08, 0.11, 0.16),
      });
      cursorY -= lineHeight;
    }
  }
  return cursorY;
}

async function appendAttachmentPages(pdfDoc: PDFDocument, attachments: AttachmentBlob[], labelPrefix: string) {
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const regularFont = await pdfDoc.embedFont(StandardFonts.Helvetica);

  for (let i = 0; i < attachments.length; i += 1) {
    const att = attachments[i];
    const annexTitle = `${labelPrefix} ${i + 1}: ${att.kind.replace(/_/g, ' ').toUpperCase()} (${att.fileName || att.mimeType})`;

    if (att.mimeType === 'application/pdf') {
      try {
        const srcDoc = await PDFDocument.load(att.blob);
        const copiedPages = await pdfDoc.copyPages(srcDoc, srcDoc.getPageIndices());
        for (const p of copiedPages) {
          pdfDoc.addPage(p);
        }
        continue;
      } catch {
        // If embedded PDF cannot be parsed, fall through to placeholder note
      }
    }

    const page = pdfDoc.addPage([595, 842]);
    page.drawText(sanitizeWinAnsi(annexTitle), {
      x: 42,
      y: 800,
      size: 12,
      font: boldFont,
      color: rgb(0.06, 0.16, 0.29),
    });
    page.drawText(sanitizeWinAnsi(`Captured UTC: ${att.capturedAt}`), {
      x: 42,
      y: 782,
      size: 9,
      font: regularFont,
      color: rgb(0.4, 0.45, 0.52),
    });

    if (att.mimeType.startsWith('image/')) {
      try {
        const image =
          att.mimeType === 'image/png'
            ? await pdfDoc.embedPng(att.blob)
            : await pdfDoc.embedJpg(att.blob);
        const maxW = 510;
        const maxH = 690;
        const scale = Math.min(maxW / image.width, maxH / image.height, 1);
        const drawW = image.width * scale;
        const drawH = image.height * scale;
        page.drawImage(image, {
          x: 42,
          y: 760 - drawH,
          width: drawW,
          height: drawH,
        });
      } catch {
        page.drawText('Image preview unavailable in PDF; original binary preserved in vault.', {
          x: 42,
          y: 740,
          size: 10,
          font: regularFont,
        });
      }
    }
  }
}

/**
 * Generates 1-Tap Instant Claim Kit PDF 100% client-side & offline.
 */
export async function generateClaimKitPdf(
  purchase: PurchaseRecord,
  deadlines: Deadline[],
  attachments: AttachmentBlob[],
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const page = pdfDoc.addPage([595, 842]);
  page.drawRectangle({ x: 0, y: 760, width: 595, height: 82, color: rgb(0.06, 0.16, 0.29) });
  page.drawText('BILLSAFE INDIA — INSTANT WARRANTY CLAIM KIT', {
    x: 42,
    y: 802,
    size: 15,
    font: bold,
    color: rgb(1, 1, 1),
  });
  page.drawText(
    sanitizeWinAnsi(`Generated Offline on ${formatDisplayDate(todayIstDateString())}`),
    {
      x: 42,
      y: 780,
      size: 10,
      font: regular,
      color: rgb(0.82, 0.9, 1),
    },
  );

  let y = 725;
  const rows: Array<[string, string]> = [
    ['Product Name', purchase.productName],
    ['Brand', purchase.brandName],
    ['Model Number', purchase.modelNumber || 'Not specified'],
    ['Serial / IMEI', purchase.serialOrImei || 'Not specified'],
    ['Purchase Date', formatDisplayDate(purchase.purchaseDate)],
    ['Store / Seller', `${purchase.storeName} (${purchase.storeType})`],
    ['Invoice Number', purchase.invoiceNumber || 'Not specified'],
    ['Seller GSTIN', purchase.sellerGstin || 'Not specified'],
    ['Amount Paid', formatInrFromPaise(purchase.amountMinor)],
    ['Pakka Bill Status', purchase.pakkaBillStatus.toUpperCase()],
  ];

  for (const [k, v] of rows) {
    page.drawText(sanitizeWinAnsi(`${k}:`), { x: 42, y, size: 10.5, font: bold });
    page.drawText(sanitizeWinAnsi(v), { x: 185, y, size: 10.5, font: regular });
    y -= 20;
  }

  if (purchase.protectionPlan) {
    y -= 6;
    page.drawText('THIRD-PARTY PROTECTION PLAN', {
      x: 42,
      y,
      size: 11,
      font: bold,
      color: rgb(0.06, 0.16, 0.29),
    });
    y -= 18;
    y = drawWrappedText(
      page,
      `${purchase.protectionPlan.providerName} | Policy: ${purchase.protectionPlan.policyNumber} | Valid: ${formatDisplayDate(purchase.protectionPlan.startDate)} to ${formatDisplayDate(purchase.protectionPlan.endDate)}`,
      { x: 42, y, maxWidth: 510, font: regular, size: 10 },
    );
  }

  y -= 10;
  page.drawText('ACTIVE COVERAGE & SERVICE DEADLINES', {
    x: 42,
    y,
    size: 11,
    font: bold,
    color: rgb(0.06, 0.16, 0.29),
  });
  y -= 18;

  if (deadlines.length === 0) {
    page.drawText('No deadlines recorded.', { x: 42, y, size: 10, font: regular });
  } else {
    for (const d of deadlines) {
      y = drawWrappedText(
        page,
        `• ${d.componentLabel}: Due ${formatDisplayDate(d.dueDate)} [${d.status.toUpperCase()}]`,
        { x: 42, y, maxWidth: 510, font: regular, size: 10 },
      );
    }
  }

  await appendAttachmentPages(pdfDoc, attachments, 'Attachment');
  return pdfDoc.save();
}

/**
 * Generates NCH (1915) & e-Jagriti Ready Escalation Bundle PDF 100% client-side & offline.
 */
export async function generateEscalationKitPdf(input: {
  purchase: PurchaseRecord;
  handover?: RepairHandover;
  attachments: AttachmentBlob[];
  buyerName: string;
  buyerPhoneOrEmail?: string;
  requestedRelief: 'Free Warranty Repair' | 'Product Replacement' | 'Full Refund';
  nodalEmail?: string;
}): Promise<Uint8Array> {
  const today = todayIstDateString();
  const readiness = evaluateEscalationReadiness(input.purchase, input.handover, today);
  const pdfDoc = await PDFDocument.create();
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const page1 = pdfDoc.addPage([595, 842]);
  page1.drawRectangle({ x: 0, y: 760, width: 595, height: 82, color: rgb(0.55, 0.11, 0.11) });
  page1.drawText('BILLSAFE INDIA — NCH (1915) & e-JAGRITI ESCALATION BUNDLE', {
    x: 42,
    y: 802,
    size: 14,
    font: bold,
    color: rgb(1, 1, 1),
  });
  page1.drawText(
    sanitizeWinAnsi(`Indexed Evidence Packet | Prepared ${formatDisplayDate(today)}`),
    { x: 42, y: 780, size: 10, font: regular, color: rgb(1, 0.88, 0.88) },
  );

  let y = 725;
  page1.drawText('1. MEMO OF DETAILS & RELIEF COMPUTATION', {
    x: 42,
    y,
    size: 11.5,
    font: bold,
    color: rgb(0.06, 0.16, 0.29),
  });
  y -= 18;

  const memoText = [
    `Complainant / Buyer: ${input.buyerName || 'Consumer'} (${input.buyerPhoneOrEmail || 'Contact on file'})`,
    `Opposite Party (Brand / Seller): ${input.purchase.brandName} / ${input.purchase.storeName}`,
    `Product & Serial/IMEI: ${input.purchase.productName} (${input.purchase.serialOrImei || 'N/A'})`,
    `Consideration Paid: ${formatInrFromPaise(input.purchase.amountMinor)} on ${formatDisplayDate(input.purchase.purchaseDate)} (Invoice: ${input.purchase.invoiceNumber || 'N/A'})`,
    `Service Ticket / NCH Docket: ${input.handover?.ticketNumber || 'N/A'} | NCH: ${input.handover?.nchDocketNumber || 'Pending'}`,
    `Requested Relief: ${input.requestedRelief}`,
    `Appropriate Forum: ${readiness.feeSlab.forumName} — ${readiness.feeSlab.feeLabel}`,
    `Section 69 Limitation Window (2 Years): Valid until ${formatDisplayDate(readiness.limitationDeadline)} (${readiness.limitationDaysRemaining} days remaining)`,
  ].join('\n');

  y = drawWrappedText(page1, memoText, { x: 42, y, maxWidth: 510, font: regular, size: 10 });

  y -= 10;
  page1.drawText('2. CHRONOLOGICAL SYNOPSIS & 15-DAY NODAL OFFICER NOTICE', {
    x: 42,
    y,
    size: 11.5,
    font: bold,
    color: rgb(0.06, 0.16, 0.29),
  });
  y -= 18;

  const noticeText = generateNodalOfficerNoticeText({
    buyerName: input.buyerName,
    buyerPhoneOrEmail: input.buyerPhoneOrEmail,
    purchase: input.purchase,
    handover: input.handover,
    requestedRelief: input.requestedRelief,
    nodalEmail: input.nodalEmail,
    today,
  });

  y = drawWrappedText(page1, noticeText, { x: 42, y, maxWidth: 510, font: regular, size: 9.5 });

  y -= 12;
  page1.drawText('3. CONSUMER RIGHTS CHEAT CARD (CPA 2019)', {
    x: 42,
    y: Math.max(y, 125),
    size: 10.5,
    font: bold,
    color: rgb(0.06, 0.16, 0.29),
  });
  const cheatY = Math.max(y - 16, 108);
  drawWrappedText(
    page1,
    `NCH Portal: ${CONSUMER_RIGHTS_CHEAT_CARD.nchUrl} (Toll-Free ${CONSUMER_RIGHTS_CHEAT_CARD.nchTollFree} | WhatsApp/SMS ${CONSUMER_RIGHTS_CHEAT_CARD.nchWhatsappSms})\ne-Jagriti Portal: ${CONSUMER_RIGHTS_CHEAT_CARD.eJagritiUrl} (Rs. 0 fee up to Rs. 5 lakh; no lawyer required; file at District Commission where you reside).\n${CONSUMER_RIGHTS_CHEAT_CARD.disclaimer}`,
    { x: 42, y: cheatY, maxWidth: 510, font: regular, size: 8.5, color: rgb(0.3, 0.35, 0.42) },
  );

  await appendAttachmentPages(pdfDoc, input.attachments, 'Annexure');
  return pdfDoc.save();
}
