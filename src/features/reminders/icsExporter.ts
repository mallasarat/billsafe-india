import type { Deadline, PurchaseRecord } from '../../db/types';

function escapeIcsText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

function toIcsDate(dateStr: string): string {
  return dateStr.replace(/-/g, '');
}

/**
 * Generates an RFC 5545 .ics calendar file for active deadlines (100% offline).
 */
export function buildDeadlinesIcs(
  deadlines: Deadline[],
  purchasesById: Map<string, PurchaseRecord>,
): string {
  const active = deadlines.filter((d) => d.status === 'active');
  const dtStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//BillSafe India//Consumer Shield v5.1//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
  ];

  for (const d of active) {
    const purchase = purchasesById.get(d.purchaseId);
    const title = purchase
      ? `BillSafe: ${purchase.brandName} ${purchase.productName} — ${d.componentLabel}`
      : `BillSafe: ${d.componentLabel}`;
    const desc = purchase
      ? `Store: ${purchase.storeName}\\nInvoice: ${purchase.invoiceNumber || 'N/A'}\\nOpen BillSafe India for Claim Kit & Verified Support.`
      : 'Open BillSafe India for Claim Kit & Verified Support.';

    const dateCompact = toIcsDate(d.dueDate);
    lines.push(
      'BEGIN:VEVENT',
      `UID:${d.id}@billsafe.in`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART;VALUE=DATE:${dateCompact}`,
      `DTEND;VALUE=DATE:${dateCompact}`,
      `SUMMARY:${escapeIcsText(title)}`,
      `DESCRIPTION:${desc}`,
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escapeIcsText(title)} due in 7 days`,
      'TRIGGER:-P7D',
      'END:VALARM',
      'END:VEVENT',
    );
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}
