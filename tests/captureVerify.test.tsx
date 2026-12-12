import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CaptureVerifyScreen } from '../src/features/capture/CaptureVerifyScreen';
import { buildUserBillFileName } from '../src/features/capture/imageCompression';
import { parseIndianInvoiceText } from '../src/features/capture/ocrParser';
import { computeGstinCheckDigit } from '../src/features/pakkabill/validator';
import { db, wipeAllLocalData } from '../src/db/schema';
import type { AttachmentBlob, Deadline, PurchaseRecord } from '../src/db/types';

const mockRunDocumentOcr = vi.fn();

vi.mock('../src/features/capture/ocrRunner', () => ({
  runDocumentOcr: (...args: unknown[]) => mockRunDocumentOcr(...args),
}));

const VALID_GSTIN = `27AAACR5055K1Z${computeGstinCheckDigit('27AAACR5055K1Z')}`;

describe('CaptureVerifyScreen Camera Autofill', () => {
  beforeEach(() => {
    mockRunDocumentOcr.mockReset();
  });

  it('autofills all extracted details into Purchase & Warranty Details after camera capture and preserves manual edits on retake', async () => {
    const firstRawText = `
      TAX INVOICE
      Sold By: Croma Electronics
      GSTIN: ${VALID_GSTIN}
      Invoice No: CRM-2026-101
      Invoice Date: 15/08/2026
      Description: LG 1.5T Dual Inverter Split AC
      Model No: LS-Q18YNZA
      Serial No: 408KMPV09
      Grand Total: Rs. 42,490.00
      Paid via UPI
    `;
    mockRunDocumentOcr.mockResolvedValueOnce({
      rawText: firstRawText,
      barcodes: ['408KMPV09'],
      extraction: parseIndianInvoiceText(firstRawText, {
        ocrConfidence: 90,
        barcodes: ['408KMPV09'],
      }),
      source: 'image_ocr',
      confidenceScore: 90,
      durationMs: 420,
    });

    const { container } = render(<CaptureVerifyScreen onSaved={vi.fn()} />);

    const cameraInput = container.querySelector('input[capture="environment"]') as HTMLInputElement;
    expect(cameraInput).toBeTruthy();

    const file1 = new File(['fake-jpg-1'], 'camera-bill-1.jpg', { type: 'image/jpeg' });
    fireEvent.change(cameraInput, { target: { files: [file1] } });

    await waitFor(() => {
      expect((screen.getByLabelText(/Product Name/i) as HTMLInputElement).value).toBe(
        'LG 1.5T Dual Inverter Split AC',
      );
    });

    expect((screen.getByLabelText(/^Brand/i) as HTMLInputElement).value).toBe('LG');
    expect((screen.getByLabelText(/^Category/i) as HTMLSelectElement).value).toBe('major_appliance');
    expect((screen.getByLabelText(/Invoice Date/i) as HTMLInputElement).value).toBe('2026-08-15');
    expect((screen.getByLabelText(/Amount Paid/i) as HTMLInputElement).value).toBe('42490');
    expect((screen.getByLabelText(/Store \/ Seller Name/i) as HTMLInputElement).value).toBe('Croma');
    expect((screen.getByLabelText(/^Channel$/i) as HTMLSelectElement).value).toBe('offline');
    expect((screen.getByLabelText(/Invoice Number/i) as HTMLInputElement).value).toBe('CRM-2026-101');
    expect((screen.getByLabelText(/Seller 15-Char GSTIN/i) as HTMLInputElement).value).toBe(
      VALID_GSTIN,
    );
    expect((screen.getByLabelText(/Model Number/i) as HTMLInputElement).value).toBe('LS-Q18YNZA');
    expect((screen.getByLabelText(/Serial \/ IMEI/i) as HTMLInputElement).value).toBe('408KMPV09');
    expect((screen.getByLabelText(/Payment Mode/i) as HTMLSelectElement).value).toBe('Online');
    expect((await screen.findAllByText(/Auto-filled 11/i)).length).toBeGreaterThanOrEqual(1);

    // User manually edits Product Name; second camera retake should keep manual Product Name
    // while updating auto-filled fields like Amount & Store.
    fireEvent.change(screen.getByLabelText(/Product Name/i), {
      target: { value: 'My Custom Bedroom AC' },
    });

    const secondRawText = `
      TAX INVOICE
      Sold By: Reliance Digital
      GSTIN: ${VALID_GSTIN}
      Invoice No: RD-2026-202
      Invoice Date: 16/08/2026
      Description: Samsung 2T Split AC
      Grand Total: Rs. 45,990.00
      Credit Card
    `;
    mockRunDocumentOcr.mockResolvedValueOnce({
      rawText: secondRawText,
      barcodes: [],
      extraction: parseIndianInvoiceText(secondRawText, { ocrConfidence: 92 }),
      source: 'image_ocr',
      confidenceScore: 92,
      durationMs: 310,
    });

    const file2 = new File(['fake-jpg-2'], 'camera-bill-2.jpg', { type: 'image/jpeg' });
    fireEvent.change(cameraInput, { target: { files: [file2] } });

    await waitFor(() => {
      expect((screen.getByLabelText(/Amount Paid/i) as HTMLInputElement).value).toBe('45990');
    });
    expect((screen.getByLabelText(/Store \/ Seller Name/i) as HTMLInputElement).value).toBe(
      'Reliance Digital',
    );
    expect((screen.getByLabelText(/Invoice Number/i) as HTMLInputElement).value).toBe('RD-2026-202');
    expect((screen.getByLabelText(/Product Name/i) as HTMLInputElement).value).toBe(
      'My Custom Bedroom AC',
    );
  });

  it('autofills Brand, Category, Model, and Serial into Purchase & Warranty Details from Box label extraction', () => {
    render(<CaptureVerifyScreen onSaved={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Box label/i }));
    fireEvent.change(screen.getByLabelText(/Label \/ Rating-Plate Text/i), {
      target: {
        value: 'Voltas 1.5T AC | MFG Aug 2025 | R-41012345 | Model No: 183V-VECTRA | S/N: VT99887766',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /Extract MFG, Reg & Serial/i }));

    expect((screen.getByLabelText(/^Brand/i) as HTMLInputElement).value).toBe('Voltas');
    expect((screen.getByLabelText(/^Category/i) as HTMLSelectElement).value).toBe('major_appliance');
    expect((screen.getByLabelText(/Model Number/i) as HTMLInputElement).value).toBe('183V-VECTRA');
    expect((screen.getByLabelText(/Serial \/ IMEI/i) as HTMLInputElement).value).toBe('VT99887766');
    expect((screen.getByLabelText(/MFG Date/i) as HTMLInputElement).value).toBe('2025-08');
    expect((screen.getByLabelText(/Product Reg \/ Cert No\./i) as HTMLInputElement).value).toBe(
      'R-41012345',
    );
  });

  it('scans multiple camera captures simultaneously while the first is still processing and merges both results', async () => {
    type Deferred = {
      resolve: (val: unknown) => void;
    };
    const deferredCalls: Deferred[] = [];

    mockRunDocumentOcr.mockImplementation(
      () =>
        new Promise((resolve) => {
          deferredCalls.push({ resolve });
        }),
    );

    const { container } = render(<CaptureVerifyScreen onSaved={vi.fn()} />);
    const cameraInput = container.querySelector('input[capture="environment"]') as HTMLInputElement;

    // 1. Capture first photo (Tax Invoice) — stays in-flight
    const invoiceFile = new File(['bill-bytes'], 'invoice.jpg', { type: 'image/jpeg' });
    fireEvent.change(cameraInput, { target: { files: [invoiceFile] } });

    await waitFor(() => {
      expect(mockRunDocumentOcr).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText(/1 scanning/i)).toBeTruthy();

    // 2. Capture second photo (Box label) WHILE first is still processing
    fireEvent.click(screen.getByRole('button', { name: /Box label/i }));
    const boxFile = new File(['box-bytes'], 'box-label.jpg', { type: 'image/jpeg' });
    fireEvent.change(cameraInput, { target: { files: [boxFile] } });

    await waitFor(() => {
      expect(mockRunDocumentOcr).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText(/2 scanning/i)).toBeTruthy();

    // Resolve second scan FIRST (out-of-order completion): Box label
    const boxText = 'LG Electronics | Model No: LS-Q18YNZA | Serial No: 408KMPV09 | MFG Aug 2025 | R-41012345';
    deferredCalls[1].resolve({
      rawText: boxText,
      barcodes: [],
      extraction: parseIndianInvoiceText(boxText, { ocrConfidence: 88 }),
      source: 'image_ocr',
      confidenceScore: 88,
      durationMs: 280,
    });

    await waitFor(() => {
      expect((screen.getByLabelText(/Model Number/i) as HTMLInputElement).value).toBe('LS-Q18YNZA');
    });
    // First scan is still scanning!
    expect(await screen.findByText(/1 scanning/i)).toBeTruthy();

    // Resolve first scan (Tax Invoice)
    const invoiceText = `
      TAX INVOICE
      Sold By: Croma Electronics
      GSTIN: ${VALID_GSTIN}
      Invoice No: CRM-2026-555
      Invoice Date: 18/08/2026
      Description: LG 1.5T Dual Inverter Split AC
      Grand Total: Rs. 42,490.00
      Paid via UPI
    `;
    deferredCalls[0].resolve({
      rawText: invoiceText,
      barcodes: [],
      extraction: parseIndianInvoiceText(invoiceText, { ocrConfidence: 91 }),
      source: 'image_ocr',
      confidenceScore: 91,
      durationMs: 640,
    });

    await waitFor(() => {
      expect((screen.getByLabelText(/Product Name/i) as HTMLInputElement).value).toBe(
        'LG 1.5T Dual Inverter Split AC',
      );
    });

    // Both scans' complementary fields are preserved & merged in Purchase & Warranty Details
    expect((screen.getByLabelText(/Amount Paid/i) as HTMLInputElement).value).toBe('42490');
    expect((screen.getByLabelText(/Invoice Number/i) as HTMLInputElement).value).toBe('CRM-2026-555');
    expect((screen.getByLabelText(/Model Number/i) as HTMLInputElement).value).toBe('LS-Q18YNZA');
    expect((screen.getByLabelText(/Serial \/ IMEI/i) as HTMLInputElement).value).toBe('408KMPV09');
    expect((screen.getByLabelText(/MFG Date/i) as HTMLInputElement).value).toBe('2025-08');
    expect((screen.getByLabelText(/Product Reg \/ Cert No\./i) as HTMLInputElement).value).toBe(
      'R-41012345',
    );
    expect(screen.queryByText(/\d+ scanning/i)).toBeNull();
  });

  it('requires only Product Name, Seller Name, Payment Mode (Online/Cash), and Amount Paid to save', async () => {
    const onSaved = vi.fn();
    const { container } = render(<CaptureVerifyScreen onSaved={onSaved} />);

    // Brand and Invoice Date must NOT be required
    expect((screen.getByLabelText(/^Brand/i) as HTMLInputElement).required).toBe(false);
    expect((screen.getByLabelText(/Invoice Date/i) as HTMLInputElement).required).toBe(false);

    // Product Name, Seller Name, Amount Paid, and Payment Mode ARE required
    expect((screen.getByLabelText(/Product Name/i) as HTMLInputElement).required).toBe(true);
    expect((screen.getByLabelText(/Store \/ Seller Name/i) as HTMLInputElement).required).toBe(true);
    expect((screen.getByLabelText(/Amount Paid/i) as HTMLInputElement).required).toBe(true);
    const paymentSelect = screen.getByLabelText(/Payment Mode/i) as HTMLSelectElement;
    expect(paymentSelect.tagName).toBe('SELECT');
    expect(paymentSelect.required).toBe(true);
    expect(Array.from(paymentSelect.options).map((o) => o.value)).toEqual(['', 'Online', 'Cash']);

    // Submitting form directly when mandatory fields are missing shows validation message & blocks save
    const form = container.querySelector('form')!;
    fireEvent.submit(form);
    expect(await screen.findByText(/Please fill mandatory details/i)).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();

    // Fill ONLY the 4 mandatory fields (leaving Brand, Invoice Number, GSTIN empty)
    fireEvent.change(screen.getByLabelText(/Product Name/i), {
      target: { value: 'Portable Blender' },
    });
    fireEvent.change(screen.getByLabelText(/Store \/ Seller Name/i), {
      target: { value: 'City Appliance Mart' },
    });
    fireEvent.change(screen.getByLabelText(/Amount Paid/i), {
      target: { value: '3500' },
    });
    fireEvent.change(paymentSelect, {
      target: { value: 'Cash' },
    });

    fireEvent.submit(form);
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
  });

  it('edits an existing purchase, recalculates preset deadlines when invoice date changes, and deletes removed attachments', async () => {
    await db.open();
    await wipeAllLocalData(db);

    const existingPurchase: PurchaseRecord = {
      id: 'edit-p-1',
      productName: 'Old RO Purifier',
      brandName: 'Kent',
      category: 'water_purifier_kitchen',
      storeName: 'Local Mart',
      normalizedStoreName: 'local mart',
      storeType: 'offline',
      purchaseDate: '2026-01-10',
      amountMinor: 1500000,
      currency: 'INR',
      invoiceNumber: 'INV-101',
      pakkaBillStatus: 'kacha_warning',
      paymentMode: 'UPI',
      tags: ['kitchen'],
      duplicateFlag: false,
      createdAt: '2026-01-10T10:00:00.000Z',
      updatedAt: '2026-01-10T10:00:00.000Z',
    };
    const existingAttachments: AttachmentBlob[] = [
      {
        id: 'att-keep',
        purchaseId: 'edit-p-1',
        kind: 'invoice',
        mimeType: 'image/jpeg',
        fileName: 'bill.jpg',
        byteSize: 4,
        blob: new Uint8Array([1, 2, 3, 4]).buffer,
        capturedAt: '2026-01-10T10:00:00.000Z',
      },
      {
        id: 'att-remove',
        purchaseId: 'edit-p-1',
        kind: 'warranty_card',
        mimeType: 'image/jpeg',
        fileName: 'old-card.jpg',
        byteSize: 4,
        blob: new Uint8Array([5, 6, 7, 8]).buffer,
        capturedAt: '2026-01-10T10:00:00.000Z',
      },
    ];
    const existingDeadlines: Deadline[] = [
      {
        id: 'dl-preset',
        purchaseId: 'edit-p-1',
        type: 'warranty',
        componentLabel: 'Comprehensive Unit Warranty (12m)',
        dueDate: '2027-01-10',
        source: 'preset',
        manuallyOverridden: false,
        status: 'active',
      },
      {
        id: 'dl-custom',
        purchaseId: 'edit-p-1',
        type: 'service',
        componentLabel: 'Custom Checkup',
        dueDate: '2026-09-01',
        source: 'manual',
        manuallyOverridden: true,
        status: 'active',
      },
    ];

    await db.transaction('rw', [db.purchases, db.attachments, db.deadlines], async () => {
      await db.purchases.put(existingPurchase);
      await db.attachments.bulkPut(existingAttachments);
      await db.deadlines.bulkPut(existingDeadlines);
    });

    const onSaved = vi.fn();
    render(
      <CaptureVerifyScreen
        editingPurchase={existingPurchase}
        existingAttachments={existingAttachments}
        existingDeadlines={existingDeadlines}
        onSaved={onSaved}
      />,
    );

    expect(screen.getByText(/Edit bill details/i)).toBeTruthy();
    expect((screen.getByLabelText(/Payment Mode/i) as HTMLSelectElement).value).toBe('Online');

    fireEvent.change(screen.getByLabelText(/Product Name/i), {
      target: { value: 'Updated Kent RO' },
    });
    fireEvent.change(screen.getByLabelText(/Invoice Date/i), {
      target: { value: '2026-06-15' },
    });
    fireEvent.change(screen.getByLabelText(/Payment Mode/i), {
      target: { value: 'Cash' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Remove old-card\.jpg/i }));

    fireEvent.click(screen.getByRole('button', { name: /Save changes/i }));

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith('edit-p-1');
    });

    const saved = await db.purchases.get('edit-p-1');
    expect(saved?.productName).toBe('Updated Kent RO');
    expect(saved?.purchaseDate).toBe('2026-06-15');
    expect(saved?.paymentMode).toBe('Cash');
    expect(saved?.tags).toEqual(['kitchen']);
    expect(saved?.createdAt).toBe('2026-01-10T10:00:00.000Z');

    const allAttachments = await db.attachments.where('purchaseId').equals('edit-p-1').toArray();
    expect(allAttachments.filter((a) => !a.deletedAt).map((a) => a.id)).toEqual(['att-keep']);
    expect(allAttachments.find((a) => a.id === 'att-remove')?.deletedAt).toBeTruthy();

    const allDeadlines = await db.deadlines.where('purchaseId').equals('edit-p-1').toArray();
    const activeDeadlines = allDeadlines.filter((d) => !d.deletedAt);
    expect(allDeadlines.find((d) => d.id === 'dl-preset')?.deletedAt).toBeTruthy();
    expect(activeDeadlines.find((d) => d.id === 'dl-preset')).toBeUndefined();
    expect(activeDeadlines.find((d) => d.id === 'dl-custom')).toBeTruthy();
    expect(
      activeDeadlines.find((d) => d.type === 'warranty')?.dueDate,
    ).toBe('2027-06-15');
  });

  it('renames long uploaded/captured bill filenames to <userName> bill and prevents raw name leakage in OCR summary', async () => {
    expect(
      buildUserBillFileName(
        'Priya Nair',
        'WhatsApp_Image_2026-12-10_at_20.45.12_extremely_long_invoice_filename.pdf',
        'application/pdf',
      ),
    ).toBe('Priya Nair bill.pdf');
    expect(
      buildUserBillFileName('Priya Nair', 'IMG_9999999999.jpg', 'image/jpeg', [
        'Priya Nair bill.jpg',
      ]),
    ).toBe('Priya Nair bill 2.jpg');
    expect(
      buildUserBillFileName(undefined, 'scan.png', 'image/png'),
    ).toBe('User bill.png');

    mockRunDocumentOcr.mockResolvedValue({
      rawText: '',
      barcodes: [],
      extraction: parseIndianInvoiceText(''),
      source: 'barcode_only',
      confidenceScore: 0,
      durationMs: 120,
    });

    render(
      <CaptureVerifyScreen userName="Priya Nair" onSaved={vi.fn()} />,
    );
    const fileInput = screen.getByLabelText(/Add files \(all bill formats\)/i) as HTMLInputElement;
    const hugePdf = new File(
      ['%PDF-1.4'],
      '1733849102938_Amazon_Tax_Invoice_402-1234567-8901234_Very_Long_File_Name.pdf',
      { type: 'application/pdf' },
    );
    const secondPdf = new File(
      ['%PDF-1.4'],
      'Another_Very_Long_Unbroken_Invoice_Attachment_FileName_1234567890.pdf',
      { type: 'application/pdf' },
    );

    fireEvent.change(fileInput, { target: { files: [hugePdf, secondPdf] } });

    expect((await screen.findAllByText(/Priya Nair bill\.pdf/i)).length).toBeGreaterThanOrEqual(1);
    expect((await screen.findAllByText(/Priya Nair bill 2\.pdf/i)).length).toBeGreaterThanOrEqual(1);
    expect(
      screen.queryByText(/1733849102938_Amazon_Tax_Invoice/i),
    ).toBeNull();
  });

  it('auto-starts live camera when autoStartCamera is enabled, closes camera via X button, offers Add files below camera, and plays X-ray animation while extracting', async () => {
    const trackStop = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: trackStop }],
    } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(fakeStream);
    const origMediaDevices = navigator.mediaDevices;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    let resolveScan: (value: unknown) => void = () => {};
    mockRunDocumentOcr.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveScan = resolve;
        }),
    );

    try {
      render(
        <CaptureVerifyScreen
          userName="Aarav Mehta"
          autoStartCamera
          onSaved={vi.fn()}
        />,
      );

      // Camera starts automatically
      await waitFor(() => {
        expect(getUserMedia).toHaveBeenCalledTimes(1);
      });
      expect(await screen.findByLabelText(/Live camera preview/i)).toBeTruthy();

      // Add files (all bill formats) option sits below the camera
      const addFilesInput = screen.getByLabelText(/Add files \(all bill formats\)/i) as HTMLInputElement;
      expect(addFilesInput.accept).toContain('image/*');
      expect(addFilesInput.accept).toContain('application/pdf');
      expect(addFilesInput.accept).toContain('.txt');
      expect(addFilesInput.accept).toContain('.docx');

      // X button closes accessed camera cleanly
      fireEvent.click(screen.getByRole('button', { name: /Close camera/i }));
      expect(trackStop).toHaveBeenCalledTimes(1);
      expect(screen.queryByLabelText(/Live camera preview/i)).toBeNull();

      // Trigger extraction -> X-ray scanning animation renders until extraction finishes
      const docFile = new File(['Invoice #99 Rs. 5000'], 'ebill.txt', { type: 'text/plain' });
      fireEvent.change(addFilesInput, { target: { files: [docFile] } });

      expect(await screen.findByTestId('xray-scan-overlay')).toBeTruthy();
      expect(screen.getByText(/X-Ray Extracting\.\.\./i)).toBeTruthy();

      resolveScan({
        rawText: 'Invoice #99 Rs. 5000',
        barcodes: [],
        extraction: parseIndianInvoiceText('Invoice #99 Rs. 5000'),
        source: 'pdf_text',
        confidenceScore: 94,
        durationMs: 90,
      });

      await waitFor(() => {
        expect(screen.queryByTestId('xray-scan-overlay')).toBeNull();
      });
    } finally {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: origMediaDevices,
      });
    }
  });

  it('shows OCR progress bar, lazy-loads Hindi OCR on language toggle, displays confidence hints, and validates GSTIN format & checksum locally', async () => {
    let resolveScan: (value: unknown) => void = () => {};
    mockRunDocumentOcr.mockImplementationOnce(
      (_file: File, onProgress?: (pct: number, status: string) => void) =>
        new Promise((resolve) => {
          onProgress?.(42, 'Lazy-loading English + Hindi OCR data...');
          resolveScan = resolve;
        }),
    );

    render(<CaptureVerifyScreen onSaved={vi.fn()} />);

    // Switch to English + Hindi before upload
    fireEvent.click(screen.getByRole('button', { name: /EN \+ हिन्दी/i }));

    const fileInput = screen.getByLabelText(/Add files \(all bill formats\)/i) as HTMLInputElement;
    const thermalImg = new File(['thermal-bytes'], 'thermal-bill.jpg', { type: 'image/jpeg' });
    fireEvent.change(fileInput, { target: { files: [thermalImg] } });

    // Live progress bar renders with status and percentage
    const progressBar = await screen.findByRole('progressbar', { name: /OCR scan progress/i });
    expect(progressBar.getAttribute('aria-valuenow')).toBe('42');
    expect(mockRunDocumentOcr).toHaveBeenCalledWith(
      thermalImg,
      expect.any(Function),
      expect.objectContaining({ language: 'eng+hin' }),
    );

    const validDigit = computeGstinCheckDigit('27AAACR5055K1Z');
    const badDigit = validDigit === '0' ? '1' : '0';
    const badGstin = `27AAACR5055K1Z${badDigit}`;
    const scannedText = `
      Sold By: Reliance Digital
      GSTIN: ${badGstin}
      Date: 11/09/2026
      Grand Total: Rs. 21,500.00
    `;
    resolveScan({
      rawText: scannedText,
      barcodes: [],
      extraction: parseIndianInvoiceText(scannedText, { ocrConfidence: 84 }),
      source: 'image_ocr',
      language: 'eng+hin',
      confidenceScore: 84,
      durationMs: 210,
    });

    await waitFor(() => {
      expect((screen.getByLabelText(/Seller 15-Char GSTIN/i) as HTMLInputElement).value).toBe(badGstin);
    });

    // Confidence hints appear on editable review fields
    expect(screen.getByText(/Matched seller confidently/i)).toBeTruthy();
    expect(screen.getByText(/Matched labeled invoice date/i)).toBeTruthy();
    expect(screen.getByText(/Matched grand total payable/i)).toBeTruthy();

    // Local GSTIN checksum failure is flagged inline
    const gstinStatus = screen.getByTestId('gstin-validation-status');
    expect(gstinStatus.textContent).toMatch(/failed checksum/i);

    // Editing to short invalid format updates inline validation
    const gstinInput = screen.getByLabelText(/Seller 15-Char GSTIN/i);
    fireEvent.change(gstinInput, { target: { value: '27AAACR' } });
    expect(gstinStatus.textContent).toMatch(/Incomplete GSTIN/i);

    // Correcting to valid GSTIN passes local format + checksum check
    fireEvent.change(gstinInput, { target: { value: VALID_GSTIN } });
    expect(gstinStatus.textContent).toMatch(/Valid 15-char GSTIN format & checksum verified locally/i);
  });
});
