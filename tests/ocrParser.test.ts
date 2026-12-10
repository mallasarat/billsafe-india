import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { computeGstinCheckDigit } from '../src/features/pakkabill/validator';
import {
  cleanOcrText,
  extractTextFromPdfBuffer,
  parseIndianInvoiceText,
} from '../src/features/capture/ocrParser';
import { runDocumentOcr } from '../src/features/capture/ocrRunner';

const VALID_GSTIN = `27AAACR5055K1Z${computeGstinCheckDigit('27AAACR5055K1Z')}`;

describe('M3 OCR, Barcode & Digital PDF Extraction', () => {
  it('parses Indian GST Tax Invoice text with confidence scores', () => {
    const sampleInvoice = `
      TAX INVOICE
      Sold By: Croma Electronics Retail Ltd
      GSTIN: ${VALID_GSTIN}
      Invoice No: CRM-BLR-2026-8841
      Invoice Date: 15/08/2026
      Description: LG 1.5T Dual Inverter Split AC (Model No: LS-Q18YNZA)
      Serial No: 408KMPV09123
      CGST 14% + SGST 14%
      Grand Total: Rs. 42,490.00
      Paid via UPI
    `;

    const res = parseIndianInvoiceText(sampleInvoice, { ocrConfidence: 88 });

    expect(res.sellerGstin).toEqual({ value: VALID_GSTIN, confidence: 'high' });
    expect(res.invoiceNumber).toEqual({ value: 'CRM-BLR-2026-8841', confidence: 'high' });
    expect(res.purchaseDate).toEqual({ value: '2026-08-15', confidence: 'high' });
    expect(res.amountRupees).toEqual({ value: '42490', confidence: 'high' });
    expect(res.amountMinor).toBe(42_490_00);
    expect(res.storeName?.value).toBe('Croma');
    expect(res.storeType?.value).toBe('offline');
    expect(res.brandName?.value).toBe('LG');
    expect(res.category?.value).toBe('major_appliance');
    expect(res.paymentMode?.value).toBe('UPI');
    expect(res.hasTaxMention).toBe(true);
    expect(res.lifecycle.modelNumber).toBe('LS-Q18YNZA');
    expect(res.lifecycle.serialOrImei).toBe('408KMPV09123');
  });

  it('parses online Amazon invoice and 15-digit IMEI barcode fallback', () => {
    const amazonText = `
      Tax Invoice
      Sold By: Appario Retail Private Ltd (Amazon.in)
      Invoice Number: DEL4-2026-99102
      Order Date: 12 Oct 2026
      Description: Apple MacBook Air M3 13-inch
      Total Amount: ₹1,14,900.00
      IGST 18%
      Credit Card
    `;

    const res = parseIndianInvoiceText(amazonText, {
      ocrConfidence: 92,
      barcodes: ['356789012345678'],
    });

    expect(res.storeName?.value).toBe('Amazon');
    expect(res.storeType?.value).toBe('online');
    expect(res.purchaseDate?.value).toBe('2026-10-12');
    expect(res.amountRupees?.value).toBe('114900');
    expect(res.brandName?.value).toBe('Apple');
    expect(res.serialOrImei).toEqual({ value: '356789012345678', confidence: 'high' });
  });

  it('extracts MFG date and BIS R- number from box rating-plate text', () => {
    const label = 'Voltas 1.5T AC | MFG Aug 2025 | R-41012345 | Model No: 183V-VECTRA';
    const res = parseIndianInvoiceText(label);

    expect(res.lifecycle.mfgDate).toBe('2025-08');
    expect(res.lifecycle.bisRegistrationNumber).toBe('R-41012345');
    expect(res.modelNumber?.value).toBe('183V-VECTRA');
  });

  it('extracts embedded text directly from a digital FlateDecode PDF via runDocumentOcr', async () => {
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const page = pdfDoc.addPage([595, 842]);
    page.drawText('TAX INVOICE - Vijay Sales', { x: 40, y: 760, size: 14, font });
    page.drawText(`GSTIN: ${VALID_GSTIN}`, { x: 40, y: 735, size: 11, font });
    page.drawText('Invoice No: VS-2026-505', { x: 40, y: 715, size: 11, font });
    page.drawText('Invoice Date: 05/11/2026', { x: 40, y: 695, size: 11, font });
    page.drawText('Grand Total: Rs. 36,500.00', { x: 40, y: 675, size: 11, font });

    const pdfBytes = await pdfDoc.save();
    const rawBuffer = pdfBytes.slice().buffer;
    const rawText = extractTextFromPdfBuffer(rawBuffer);

    expect(rawText).toContain('Vijay Sales');
    expect(rawText).toContain(VALID_GSTIN);

    const file = new File([rawBuffer], 'vijay-sales.pdf', { type: 'application/pdf' });
    const runRes = await runDocumentOcr(file);
    expect(runRes.source).toBe('pdf_text');
    expect(runRes.extraction.storeName?.value).toBe('Vijay Sales');
    expect(runRes.extraction.sellerGstin?.value).toBe(VALID_GSTIN);
    expect(runRes.extraction.invoiceNumber?.value).toBe('VS-2026-505');
    expect(runRes.extraction.purchaseDate?.value).toBe('2026-11-05');
    expect(runRes.extraction.amountRupees?.value).toBe('36500');
  });

  it('handles messy camera OCR formatting: GST% on total line, 2-digit dates, table headers, and Model/Serial Number', () => {
    const messyCameraText = `
      SHARMA ELECTRONICS PVT LTD
      TAX INVOICE
      GSTIN: 27 AAACR 5055K 1Z${computeGstinCheckDigit('27AAACR5055K1Z')}
      Bill No: INV-8821
      Date: 15/08/26
      Description   HSN   Qty   Amount
      Sony Bravia 55 inch 4K TV   8528   1   89, 990.00
      Model Number: XR-55A80L
      Serial Number: SN-99401234
      Total (Incl. 18% GST)   89, 990.00
      Paid by PhonePe
    `;

    const res = parseIndianInvoiceText(messyCameraText, { ocrConfidence: 78 });

    expect(res.storeName?.value).toBe('SHARMA ELECTRONICS PVT LTD');
    expect(res.brandName?.value).toBe('Sony');
    expect(res.category?.value).toBe('major_appliance');
    expect(res.productName?.value).toContain('Sony Bravia 55 inch 4K TV');
    expect(res.purchaseDate?.value).toBe('2026-08-15');
    expect(res.amountRupees?.value).toBe('89990');
    expect(res.invoiceNumber?.value).toBe('INV-8821');
    expect(res.sellerGstin?.value).toBe(VALID_GSTIN);
    expect(res.modelNumber?.value).toBe('XR-55A80L');
    expect(res.serialOrImei?.value).toBe('SN-99401234');
    expect(res.paymentMode?.value).toBe('PhonePe');
  });

  it('post-processes OCR noise: strips border artifacts and fixes O/0, G5TIN, T0TAL, R5. substitutions', () => {
    const noisyRaw = `
      ==================
      | Sold By: Croma Electronics |
      | G5TIN: ${VALID_GSTIN} |
      | INV0ICE No: CRM-2O26-77 |
      | Date: 15/O8/2026 |
      | Description: LG 1.5T Split AC |
      | T0TAL AM0UNT: R5. 42,49O.OO |
      ------------------
    `;

    const cleaned = cleanOcrText(noisyRaw);
    expect(cleaned).not.toContain('==================');
    expect(cleaned).not.toContain('|');
    expect(cleaned).toContain('GSTIN:');
    expect(cleaned).toContain('INVOICE No:');
    expect(cleaned).toContain('TOTAL AMOUNT: Rs. 42,490.00');
    expect(cleaned).toContain('15/08/2026');

    const res = parseIndianInvoiceText(noisyRaw, { ocrConfidence: 82 });
    expect(res.sellerGstin?.value).toBe(VALID_GSTIN);
    expect(res.purchaseDate?.value).toBe('2026-08-15');
    expect(res.amountRupees?.value).toBe('42490');
    expect(res.brandName?.value).toBe('LG');
  });

  it('never throws on unreadable or empty input (Gate C)', () => {
    const res = parseIndianInvoiceText('');
    expect(res.hasTaxMention).toBe(false);
    expect(res.barcodes).toEqual([]);
  });
});
