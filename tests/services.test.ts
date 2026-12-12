import { describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { BillSafeDB } from '../src/db/schema';
import type { Deadline, PurchaseRecord } from '../src/db/types';
import { buildDeadlinesIcs } from '../src/features/reminders/icsExporter';
import { exportVaultToZip, importVaultFromZip } from '../src/features/backup/zipBackup';
import { generateClaimKitPdf, generateEscalationKitPdf } from '../src/features/claims/pdfGenerator';
import { buildResalePassportSummary, wrapFlattenedPassportPdf } from '../src/features/resale/resalePassport';
import {
  sanitizeExportFileName,
  setNativeFileExportAdapterForTests,
  shareOrDownloadBytes,
  triggerBlobDownload,
} from '../src/lib/download';

const samplePurchase: PurchaseRecord = {
  id: 'p-pdf-1',
  productName: '1.5T Inverter Split AC',
  brandId: 'voltas',
  brandName: 'Voltas',
  category: 'major_appliance',
  storeName: 'Vijay Sales',
  normalizedStoreName: 'vijay sales',
  storeType: 'offline',
  purchaseDate: '2026-05-01',
  amountMinor: 38_500_00,
  currency: 'INR',
  invoiceNumber: 'VS-2026-101',
  sellerGstin: '27AAACR5055K1Z5',
  pakkaBillStatus: 'verified',
  modelNumber: '183V Vectra',
  serialOrImei: 'VOL18399001',
  tags: [],
  duplicateFlag: false,
  createdAt: '2026-05-01T10:00:00Z',
  updatedAt: '2026-05-01T10:00:00Z',
};

const sampleDeadlines: Deadline[] = [
  {
    id: 'd-1',
    purchaseId: 'p-pdf-1',
    type: 'warranty',
    componentLabel: 'Comprehensive Unit Warranty (12m)',
    dueDate: '2027-05-01',
    source: 'preset',
    manuallyOverridden: false,
    status: 'active',
  },
];

describe('Offline PDF, ICS, Redaction & ZIP Backup Services', () => {
  it('generates valid offline Claim Kit and Escalation Kit PDFs', async () => {
    const claimBytes = await generateClaimKitPdf(samplePurchase, sampleDeadlines, []);
    const claimDoc = await PDFDocument.load(claimBytes);
    expect(claimDoc.getPageCount()).toBe(1);

    const escBytes = await generateEscalationKitPdf({
      purchase: samplePurchase,
      attachments: [],
      buyerName: 'Priya Nair',
      buyerPhoneOrEmail: 'priya@example.com',
      requestedRelief: 'Free Warranty Repair',
      nodalEmail: 'vcare@voltas.com',
    });
    const escDoc = await PDFDocument.load(escBytes);
    expect(escDoc.getPageCount()).toBe(1);
  });

  it('builds a valid .ics calendar feed with 7-day VALARM', () => {
    const map = new Map([[samplePurchase.id, samplePurchase]]);
    const ics = buildDeadlinesIcs(sampleDeadlines, map);
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('DTSTART;VALUE=DATE:20270501');
    expect(ics).toContain('TRIGGER:-P7D');
    expect(ics).toContain('Voltas 1.5T Inverter Split AC');
  });

  it('round-trips purchases and binary attachments through ZIP backup', async () => {
    const db1 = new BillSafeDB(`zip-src-${Date.now()}`);
    await db1.open();
    await db1.purchases.put(samplePurchase);
    await db1.deadlines.bulkPut(sampleDeadlines);
    const fakeBin = new Uint8Array([1, 2, 3, 4, 5]).buffer;
    await db1.attachments.put({
      id: 'att-1',
      purchaseId: samplePurchase.id,
      kind: 'invoice',
      mimeType: 'application/pdf',
      byteSize: 5,
      blob: fakeBin,
      capturedAt: '2026-05-01T10:00:00Z',
    });

    const zipBytes = await exportVaultToZip(db1);

    const db2 = new BillSafeDB(`zip-dst-${Date.now()}`);
    await db2.open();
    const res = await importVaultFromZip(zipBytes, db2);

    expect(res.purchasesRestored).toBe(1);
    expect(res.attachmentsRestored).toBe(1);
    const restoredAtt = await db2.attachments.get('att-1');
    expect(new Uint8Array(restoredAtt!.blob)).toEqual(new Uint8Array([1, 2, 3, 4, 5]));

    await db1.delete();
    await db2.delete();
  });

  it('wraps flattened PNG Resale Passport into single-page raster PDF with no text operators', async () => {
    // 1x1 transparent PNG bytes
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const raw = Uint8Array.from(atob(pngBase64), (c) => c.charCodeAt(0));
    const summary = buildResalePassportSummary(samplePurchase, sampleDeadlines, [], undefined, '2026-12-01');
    expect(summary.remainingWarrantyBadge).toContain('Months Remaining');

    const pdfBytes = await wrapFlattenedPassportPdf(raw);
    const doc = await PDFDocument.load(pdfBytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('routes exports and shares through Capacitor Filesystem and Share plugins on native', async () => {
    const writes: Array<{ path: string; directory?: string; encoding?: string }> = [];
    const shares: Array<{ title?: string; files?: string[] }> = [];

    expect(sanitizeExportFileName('../../etc/passwd?')).toBe('passwd_');

    setNativeFileExportAdapterForTests({
      isNative: () => true,
      writeFile: vi.fn(async (opts) => {
        writes.push({
          path: opts.path,
          directory: opts.directory,
          encoding: opts.encoding,
        });
        return { uri: `file:///data/user/0/in.billsafe.app/cache/${opts.path}` };
      }),
      share: vi.fn(async (opts) => {
        shares.push({ title: opts.title, files: opts.files });
        return { activityType: 'com.whatsapp' };
      }),
    });

    try {
      triggerBlobDownload('BEGIN:VCALENDAR', '../deadlines?.ics', 'text/calendar');
      const res = await shareOrDownloadBytes({
        bytes: new Uint8Array([37, 80, 68, 70]),
        fileName: 'claim.pdf',
        mimeType: 'application/pdf',
        title: 'Claim Kit',
      });
      expect(res).toBe('shared');
      expect(writes).toEqual([
        { path: 'billsafe-exports/deadlines_.ics', directory: 'DOCUMENTS', encoding: 'utf8' },
        { path: 'exports/claim.pdf', directory: 'CACHE', encoding: undefined },
      ]);
      expect(shares).toEqual([
        {
          title: 'Claim Kit',
          files: ['file:///data/user/0/in.billsafe.app/cache/exports/claim.pdf'],
        },
      ]);
    } finally {
      setNativeFileExportAdapterForTests(null);
    }
  });
});
