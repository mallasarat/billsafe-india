import type { PurchaseRecord, RepairHandover } from '../../db/types';
import { addYears, daysBetween, formatDisplayDate, todayIstDateString } from '../../lib/date';
import { formatInrFromPaise } from '../../lib/inr';

export interface FeeSlabAssessment {
  forumName: 'District Commission' | 'State Commission' | 'National Commission (NCDRC)';
  feeLabel: string;
  feeRupeesRange: string;
  jurisdictionNote: string;
}

/**
 * Computes Consumer Protection Act, 2019 jurisdiction and statutory filing fee slab
 * strictly based on amountMinor (actual consideration paid in integer paise).
 */
export function computeConsumerFeeSlab(amountMinor: number): FeeSlabAssessment {
  const rupees = amountMinor / 100;

  if (rupees <= 500_000) {
    return {
      forumName: 'District Commission',
      feeLabel: '₹0 (Nil) Filing Fee',
      feeRupeesRange: '₹0',
      jurisdictionNote:
        'Claims up to ₹5 lakh carry ₹0 filing fee, require no lawyer, and can be filed online at the District Commission where you reside.',
    };
  }

  if (rupees <= 5_000_000) {
    const slab =
      rupees <= 1_000_000 ? '₹200' : rupees <= 2_000_000 ? '₹400' : '₹1,000';
    return {
      forumName: 'District Commission',
      feeLabel: `${slab} Statutory Fee (₹200–₹1,000 slab)`,
      feeRupeesRange: slab,
      jurisdictionNote:
        'District Commission covers consideration paid up to ₹50 lakh; fee is calculated on the amount actually paid.',
    };
  }

  if (rupees <= 20_000_000) {
    return {
      forumName: 'State Commission',
      feeLabel: '₹2,000–₹2,500+ Statutory Slab',
      feeRupeesRange: '₹2,000+',
      jurisdictionNote:
        'State Commission covers consideration paid above ₹50 lakh up to ₹2 crore.',
    };
  }

  return {
    forumName: 'National Commission (NCDRC)',
    feeLabel: 'National Commission Fee Slab',
    feeRupeesRange: '₹7,500+',
    jurisdictionNote: 'National Commission covers consideration paid above ₹2 crore.',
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
  nchUrl: 'https://consumerhelpline.gov.in',
  nchTollFree: '1915',
  nchWhatsappSms: '8800001915',
  eJagritiUrl: 'https://e-jagriti.gov.in',
  disclaimer:
    'BillSafe India provides structured document organization using your own records and public NCH / e-Jagriti formats. It does not constitute formal legal advice or representation.',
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
    `To: Grievance / Nodal Officer, ${input.purchase.brandName}${input.nodalEmail ? ` (${input.nodalEmail})` : ''}`,
    `Date: ${formatDisplayDate(today)}`,
    `Subject: Formal 15-Day Consumer Grievance Notice — ${input.purchase.productName} | Invoice ${input.purchase.invoiceNumber || 'N/A'}${input.handover?.ticketNumber ? ` | Job Ticket ${input.handover.ticketNumber}` : ''}`,
    '',
    'Dear Nodal / Grievance Officer,',
    '',
    `I am writing to place on formal record an unresolved warranty/service grievance regarding my ${input.purchase.brandName} ${input.purchase.productName}:`,
    `• Product & Model: ${input.purchase.productName}${input.purchase.modelNumber ? ` (${input.purchase.modelNumber})` : ''}`,
    `• Serial / IMEI: ${input.purchase.serialOrImei || 'Attached in Claim Kit'}`,
    `• Purchase Date & Store: ${formatDisplayDate(input.purchase.purchaseDate)} at ${input.purchase.storeName}`,
    `• Tax Invoice No. & Amount Paid: ${input.purchase.invoiceNumber || 'Attached'} (${formatInrFromPaise(input.purchase.amountMinor)})`,
    input.handover
      ? `• Service Center & Drop-Off: ${input.handover.serviceCenterName} on ${formatDisplayDate(input.handover.dropOffDate)} (Ticket: ${input.handover.ticketNumber || 'Logged'}, ${readiness.elapsedDaysSinceDropOff} days elapsed)`
      : '• Service Status: Warranty / Service support requested',
    input.handover?.rejectionReason
      ? `• Written Rejection / Issue Cited: ${input.handover.rejectionReason}`
      : '',
    '',
    `Requested Relief: ${input.requestedRelief} within 15 calendar days from receipt of this notice.`,
    '',
    'Pre-handover condition photos, Tax Invoice, and Job Card records are preserved and annexed. If this matter remains unresolved after 15 days, I will escalate the indexed record to the National Consumer Helpline (1915) and file online before the Hon’ble District Consumer Disputes Redressal Commission via e-Jagriti under the Consumer Protection Act, 2019.',
    '',
    'Sincerely,',
    input.buyerName || 'Concerned Consumer',
    input.buyerPhoneOrEmail ? `Contact: ${input.buyerPhoneOrEmail}` : '',
  ]
    .filter((line) => line !== undefined)
    .join('\n');
}
