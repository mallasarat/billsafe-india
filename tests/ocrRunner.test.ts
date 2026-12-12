import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

const activeRecognizeResolvers: Array<{
  resolve: (result: { data: { text: string; confidence: number } }) => void;
}> = [];
const createWorkerCalls: Array<{ langs: unknown; options: Record<string, unknown> }> = [];
const reinitializeCalls: Array<unknown> = [];
let createWorkerCount = 0;
let currentConcurrency = 0;
let peakConcurrency = 0;
let failHindiLoad = false;

vi.mock('tesseract.js', () => ({
  OEM: { LSTM_ONLY: 1 },
  PSM: { AUTO: '3', SINGLE_BLOCK: '6', SPARSE_TEXT: '11' },
  createWorker: vi.fn(async (langs: unknown, _oem: unknown, options: Record<string, unknown>) => {
    if (failHindiLoad && langs === 'eng+hin') {
      throw new Error('Network unavailable for hin.traineddata');
    }
    createWorkerCount += 1;
    createWorkerCalls.push({ langs, options });
    const logger = options?.logger as
      | ((m: { status: string; progress: number }) => void)
      | undefined;
    logger?.({ status: 'loading language traineddata', progress: 0.5 });

    return {
      reinitialize: vi.fn(async (nextLangs: unknown) => {
        if (failHindiLoad && nextLangs === 'eng+hin') {
          throw new Error('Network unavailable for hin.traineddata');
        }
        reinitializeCalls.push(nextLangs);
        logger?.({ status: 'loading language traineddata', progress: 1 });
        return { jobId: 'reinit', data: null };
      }),
      setParameters: vi.fn(async () => ({ jobId: 'p', data: null })),
      recognize: vi.fn(
        () =>
          new Promise<{ data: { text: string; confidence: number } }>((resolve) => {
            currentConcurrency += 1;
            peakConcurrency = Math.max(peakConcurrency, currentConcurrency);
            logger?.({ status: 'recognizing text', progress: 0.65 });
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

import {
  getLoadedOcrLanguages,
  runDocumentOcr,
  terminateOcrWorker,
} from '../src/features/capture/ocrRunner';

describe('ocrRunner Web Worker Pool & Lazy Hindi Loading', () => {
  beforeEach(async () => {
    await terminateOcrWorker();
    activeRecognizeResolvers.length = 0;
    createWorkerCalls.length = 0;
    reinitializeCalls.length = 0;
    createWorkerCount = 0;
    currentConcurrency = 0;
    peakConcurrency = 0;
    failHindiLoad = false;
  });

  afterEach(async () => {
    await terminateOcrWorker();
  });

  it('runs 2 OCR scans truly in parallel in Web Workers while queuing a 3rd until a slot frees', async () => {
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
    // Default scans initialize Web Workers with English only (workerBlobURL enabled)
    expect(createWorkerCalls[0].langs).toBe('eng');
    expect(createWorkerCalls[0].options.workerBlobURL).toBe(true);
    expect(getLoadedOcrLanguages()).toEqual(['eng']);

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
    expect(createWorkerCount).toBe(2);
  });

  it('lazy-loads English + Hindi only when requested and emits granular progress updates', async () => {
    const engFile = new File(['eng-bill'], 'eng-bill.jpg', { type: 'image/jpeg' });
    const progressEvents: Array<{ percent: number; status: string }> = [];

    const engPromise = runDocumentOcr(
      engFile,
      (percent, status) => progressEvents.push({ percent, status }),
      { mode: 'thermal' },
    );

    await vi.waitFor(() => {
      expect(activeRecognizeResolvers.length).toBe(1);
    });
    activeRecognizeResolvers[0].resolve({
      data: {
        text: 'TAX INVOICE\nSold By: Croma\nGrand Total: Rs. 12,000.00\nInvoice No: CR-201',
        confidence: 89,
      },
    });

    const engRes = await engPromise;
    expect(engRes.language).toBe('eng');
    expect(getLoadedOcrLanguages()).toEqual(['eng']);
    expect(reinitializeCalls).toHaveLength(0);
    expect(progressEvents.some((p) => p.percent === 100)).toBe(true);
    expect(progressEvents.some((p) => /Recognizing/i.test(p.status))).toBe(true);

    // Now request Hindi + English -> lazily calls reinitialize('eng+hin') on the pooled worker
    const hinFile = new File(['hin-bill'], 'hin-bill.jpg', { type: 'image/jpeg' });
    const hinEvents: Array<{ percent: number; status: string }> = [];
    const hinPromise = runDocumentOcr(
      hinFile,
      (percent, status) => hinEvents.push({ percent, status }),
      { language: 'eng+hin' },
    );

    await vi.waitFor(() => {
      expect(activeRecognizeResolvers.length).toBe(2);
    });
    activeRecognizeResolvers[1].resolve({
      data: {
        text: 'विक्रेता: शर्मा इलेक्ट्रॉनिक्स\nदिनांक: 12/08/2026\nकुल राशि: २४,५००.००',
        confidence: 86,
      },
    });

    const hinRes = await hinPromise;
    expect(reinitializeCalls).toEqual(['eng+hin']);
    expect(getLoadedOcrLanguages()).toEqual(['eng', 'eng+hin']);
    expect(hinRes.language).toBe('eng+hin');
    expect(hinRes.extraction.purchaseDate?.value).toBe('2026-08-12');
    expect(hinRes.extraction.amountRupees?.value).toBe('24500');
    expect(hinEvents.some((e) => /Hindi/i.test(e.status))).toBe(true);
  });

  it('falls back gracefully to English OCR if Hindi language data fails offline', async () => {
    failHindiLoad = true;
    const file = new File(['img'], 'offline-hin.jpg', { type: 'image/jpeg' });
    const p = runDocumentOcr(file, undefined, { language: 'eng+hin' });

    await vi.waitFor(() => {
      expect(activeRecognizeResolvers.length).toBe(1);
    });
    activeRecognizeResolvers[0].resolve({
      data: {
        text: 'TAX INVOICE\nSold By: Croma\nGrand Total: Rs. 9,990.00',
        confidence: 85,
      },
    });

    const res = await p;
    expect(res.language).toBe('eng');
    expect(res.note).toMatch(/Hindi OCR data unavailable offline/i);
    expect(res.extraction.amountRupees?.value).toBe('9990');
  });
});
