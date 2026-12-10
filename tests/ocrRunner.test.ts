import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

const activeRecognizeResolvers: Array<{
  resolve: (result: { data: { text: string; confidence: number } }) => void;
}> = [];
let createWorkerCount = 0;
let currentConcurrency = 0;
let peakConcurrency = 0;

vi.mock('tesseract.js', () => ({
  OEM: { LSTM_ONLY: 1 },
  PSM: { AUTO: '3', SINGLE_BLOCK: '6', SPARSE_TEXT: '11' },
  createWorker: vi.fn(async () => {
    createWorkerCount += 1;
    return {
      setParameters: vi.fn(async () => ({ jobId: 'p', data: null })),
      recognize: vi.fn(
        () =>
          new Promise<{ data: { text: string; confidence: number } }>((resolve) => {
            currentConcurrency += 1;
            peakConcurrency = Math.max(peakConcurrency, currentConcurrency);
            activeRecognizeResolvers.push({
              resolve: (val) => {
                currentConcurrency -= 1;
                resolve(val);
              },
            });
          }),
      ),
      terminate: vi.fn(async () => ({ jobId: 't', data: null })),
    };
  }),
}));

import { runDocumentOcr, terminateOcrWorker } from '../src/features/capture/ocrRunner';

describe('ocrRunner Concurrent Worker Pool', () => {
  beforeEach(async () => {
    await terminateOcrWorker();
    activeRecognizeResolvers.length = 0;
    createWorkerCount = 0;
    currentConcurrency = 0;
    peakConcurrency = 0;
  });

  afterEach(async () => {
    await terminateOcrWorker();
  });

  it('runs 2 OCR scans truly in parallel while queuing a 3rd until a worker slot frees', async () => {
    const f1 = new File(['img1'], 'bill-1.jpg', { type: 'image/jpeg' });
    const f2 = new File(['img2'], 'bill-2.jpg', { type: 'image/jpeg' });
    const f3 = new File(['img3'], 'bill-3.jpg', { type: 'image/jpeg' });

    const p1 = runDocumentOcr(f1, undefined, { mode: 'bill' });
    const p2 = runDocumentOcr(f2, undefined, { mode: 'box_label' });
    const p3 = runDocumentOcr(f3, undefined, { mode: 'bill' });

    // Wait until both parallel workers enter recognize()
    await vi.waitFor(() => {
      expect(activeRecognizeResolvers.length).toBe(2);
    });
    expect(createWorkerCount).toBe(2);
    expect(peakConcurrency).toBe(2);

    // Finish #1 -> #3 automatically acquires the freed worker slot
    activeRecognizeResolvers[0].resolve({
      data: {
        text: 'TAX INVOICE\nSold By: Croma\nGrand Total: Rs. 25,000.00\nInvoice No: CR-101',
        confidence: 90,
      },
    });

    await vi.waitFor(() => {
      expect(activeRecognizeResolvers.length).toBe(3);
    });

    activeRecognizeResolvers[1].resolve({
      data: {
        text: 'LG Electronics | Model No: LS-Q18YNZA | Serial No: SN123456 | MFG Aug 2025',
        confidence: 88,
      },
    });
    activeRecognizeResolvers[2].resolve({
      data: {
        text: 'TAX INVOICE\nSold By: Vijay Sales\nGrand Total: Rs. 15,000.00\nInvoice No: VS-99',
        confidence: 89,
      },
    });

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1.extraction.storeName?.value).toBe('Croma');
    expect(r2.extraction.modelNumber?.value).toBe('LS-Q18YNZA');
    expect(r3.extraction.storeName?.value).toBe('Vijay Sales');
    // Reused pool never exceeded 2 workers
    expect(createWorkerCount).toBe(2);
  });
});
