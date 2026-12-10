import type { PurchaseRecord, RepairHandover } from '../../db/types';
import { addYears, daysBetween, formatDisplayDate, todayIstDateString } from '../../lib/date';
import { formatInrFromPaise } from '../../lib/inr';

export interface FeeSlabAssessment {
  forumName: 'Standard Care Tier' | 'Senior Escalation Tier' | 'Executive Care Tier';
  feeLabel: string;
  feeRupeesRange: string;
  jurisdictionNote: string;
}

/**
 * Classifies a warranty/service escalation tier based on item purchase value (amountMinor in paise).
 */
export function computeConsumerFeeSlab(amountMinor: number): FeeSlabAssessment {
  const rupees = amountMinor / 100;

  if (rupees <= 500_000) {
    return {
      forumName: 'Standard Care Tier',
      feeLabel: 'Up to ₹5 Lakh Value',
      feeRupeesRange: '≤ ₹5L',
      jurisdictionNote:
        'Standard warranty escalation packet with invoice, serial number, and service timeline.',
    };
  }

  if (rupees <= 5_000_000) {
    const slab =
      rupees <= 1_000_000 ? '₹5L–₹10L' : rupees <= 2_000_000 ? '₹10L–₹20L' : '₹20L–₹50L';
    return {
      forumName: 'Standard Care Tier',
      feeLabel: `${slab} Item Value Tier`,
      feeRupeesRange: slab,
      jurisdictionNote:
        'High-value item escalation packet for brand head office and customer care review.',
    };
  }

  if (rupees <= 20_000_000) {
    return {
      forumName: 'Senior Escalation Tier',
      feeLabel: '₹50L–₹2Cr Item Value Tier',
      feeRupeesRange: '₹50L–₹2Cr',
      jurisdictionNote:
        'Senior brand escalation packet for items valued between ₹50 lakh and ₹2 crore.',
    };
  }

  return {
    forumName: 'Executive Care Tier',
    feeLabel: 'Above ₹2Cr Value Tier',
    feeRupeesRange: '> ₹2Cr',
    jurisdictionNote: 'Executive brand escalation packet for items valued above ₹2 crore.',
  };
}

export interface EscalationReadiness {
  elapsedDaysSinceDropOff: number;
  elapsedDaysSinceRejection?: number;
  causeOfActionDate: string;
  limitationDeadline: string;
  limitationDaysRemaining: number;
  limitationExpired: boolean;
  feeSlab: FeeSlabAssessment;
}

export function evaluateEscalationReadiness(
  purchase: Pick<PurchaseRecord, 'amountMinor' | 'purchaseDate'>,
  handover?: Pick<RepairHandover, 'dropOffDate' | 'rejectionDate'>,
  today: string = todayIstDateString(),
): EscalationReadiness {
  const dropOffDate = handover?.dropOffDate || purchase.purchaseDate;
  const elapsedDaysSinceDropOff = Math.max(0, daysBetween(dropOffDate, today));
  const elapsedDaysSinceRejection = handover?.rejectionDate
    ? Math.max(0, daysBetween(handover.rejectionDate, today))
    : undefined;

  const causeOfActionDate = handover?.rejectionDate || handover?.dropOffDate || purchase.purchaseDate;
  const limitationDeadline = addYears(causeOfActionDate, 2);
  const limitationDaysRemaining = daysBetween(today, limitationDeadline);

  return {
    elapsedDaysSinceDropOff,
    elapsedDaysSinceRejection,
    causeOfActionDate,
    limitationDeadline,
    limitationDaysRemaining,
    limitationExpired: limitationDaysRemaining < 0,
    feeSlab: computeConsumerFeeSlab(purchase.amountMinor),
  };
}

export const CONSUMER_RIGHTS_CHEAT_CARD = {
  disclaimer:
    'BillSafe provides structured document organization using your own receipts, photos, and service job cards for brand customer care follow-ups. It does not provide legal advice or representation.',
} as const;

export function generateNodalOfficerNoticeText(input: {
  buyerName: string;
  buyerPhoneOrEmail?: string;
  purchase: PurchaseRecord;
  handover?: RepairHandover;
  requestedRelief: 'Free Warranty Repair' | 'Product Replacement' | 'Full Refund';
  nodalEmail?: string;
  today?: string;
}): string {
  const today = input.today || todayIstDateString();
  const readiness = evaluateEscalationReadiness(input.purchase, input.handover, today);

  return [
    `To: Customer Care & Escalation Team, ${input.purchase.brandName}${input.nodalEmail ? ` (${input.nodalEmail})` : ''}`,
    `Date: ${formatDisplayDate(today)}`,
    `Subject: Formal 15-Day Warranty & Service Escalation Notice — ${input.purchase.productName} | Invoice ${input.purchase.invoiceNumber || 'N/A'}${input.handover?.ticketNumber ? ` | Job Ticket ${input.handover.ticketNumber}` : ''}`,
    '',
    'Dear Customer Care & Escalation Team,',
    '',
    `I am writing to share a structured record of an unresolved warranty/service request regarding my ${input.purchase.brandName} ${input.purchase.productName}:`,
    `• Product & Model: ${input.purchase.productName}${input.purchase.modelNumber ? ` (${input.purchase.modelNumber})` : ''}`,
    `• Serial / IMEI: ${input.purchase.serialOrImei || 'Attached in Claim Kit'}`,
    `• Purchase Date & Store: ${formatDisplayDate(input.purchase.purchaseDate)} at ${input.purchase.storeName}`,
    `• Invoice No. & Amount Paid: ${input.purchase.invoiceNumber || 'Attached'} (${formatInrFromPaise(input.purchase.amountMinor)})`,
    input.handover
      ? `• Service Center & Drop-Off: ${input.handover.serviceCenterName} on ${formatDisplayDate(input.handover.dropOffDate)} (Ticket: ${input.handover.ticketNumber || 'Logged'}, ${readiness.elapsedDaysSinceDropOff} days elapsed)`
      : '• Service Status: Warranty / Service support requested',
    input.handover?.rejectionReason
      ? `• Written Rejection / Issue Cited: ${input.handover.rejectionReason}`
      : '',
    '',
    `Requested Resolution: ${input.requestedRelief} within 15 calendar days from receipt of this message.`,
    '',
    'Pre-handover condition photos, invoice copy, and job card records are preserved and attached in this packet. Please review and confirm the next resolution step within 15 days.',
    '',
    'Sincerely,',
    input.buyerName || 'Customer',
    input.buyerPhoneOrEmail ? `Contact: ${input.buyerPhoneOrEmail}` : '',
  ]
    .filter((line) => line !== undefined)
    .join('\n');
}
