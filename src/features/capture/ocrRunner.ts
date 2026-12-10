import type { Worker } from 'tesseract.js';
import { preprocessImageForOcr, type OcrDocumentMode } from './imagePreprocessor';
import {
  cleanOcrText,
  extractTextFromPdfBuffer,
  parseIndianInvoiceText,
  type InvoiceOcrExtraction,
} from './ocrParser';

export interface OcrRunOptions {
  mode?: OcrDocumentMode;
}

export interface OcrRunResult {
  rawText: string;
  barcodes: string[];
  extraction: InvoiceOcrExtraction;
  source: 'pdf_text' | 'image_ocr' | 'barcode_only' | 'fallback_empty';
  confidenceScore?: number;
  durationMs: number;
  preprocessing?: {
    applied: boolean;
    scaleFactor: number;
    skewDegrees: number;
    invertedPolarity: boolean;
    durationMs: number;
  };
  note?: string;
}

interface BarcodeDetectorLike {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
}

interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
}

const MAX_CONCURRENT_WORKERS = 2;

interface WorkerSlot {
  id: number;
  worker: Worker;
  busy: boolean;
  onProgress: ((percent: number, status: string) => void) | null;
}

interface QueuedWaiter {
  onProgress: ((percent: number, status: string) => void) | null;
  resolve: (slot: WorkerSlot) => void;
  reject: (err: unknown) => void;
}

const workerPool: WorkerSlot[] = [];
const waitQueue: QueuedWaiter[] = [];
let creatingWorkerCount = 0;
let nextSlotId = 1;

async function createWorkerSlot(
  onProgress: ((percent: number, status: string) => void) | null,
): Promise<WorkerSlot> {
  const Tesseract = await import('tesseract.js');
  const slot: WorkerSlot = {
    id: nextSlotId++,
    worker: null as unknown as Worker,
    busy: true,
    onProgress,
  };
  const worker = await Tesseract.createWorker('eng', Tesseract.OEM.LSTM_ONLY, {
    logger: (msg) => {
      if (typeof msg.progress === 'number' && slot.onProgress) {
        const pct = Math.min(97, Math.max(24, Math.round(24 + msg.progress * 73)));
        slot.onProgress(pct, msg.status || 'Reading bill text...');
      }
    },
  });
  slot.worker = worker;
  return slot;
}

async function acquireWorkerSlot(
  onProgress: ((percent: number, status: string) => void) | null,
): Promise<WorkerSlot> {
  const free = workerPool.find((s) => !s.busy);
  if (free) {
    free.busy = true;
    free.onProgress = onProgress;
    return free;
  }

  if (workerPool.length + creatingWorkerCount < MAX_CONCURRENT_WORKERS) {
    creatingWorkerCount += 1;
    try {
      const slot = await createWorkerSlot(onProgress);
      workerPool.push(slot);
      return slot;
    } finally {
      creatingWorkerCount -= 1;
    }
  }

  onProgress?.(20, 'Queued for next OCR slot...');
  return new Promise<WorkerSlot>((resolve, reject) => {
    waitQueue.push({ onProgress, resolve, reject });
  });
}

function releaseWorkerSlot(slot: WorkerSlot, broken = false): void {
  slot.onProgress = null;

  if (broken) {
    const idx = workerPool.indexOf(slot);
    if (idx !== -1) workerPool.splice(idx, 1);
    slot.worker.terminate().catch(() => {});

    const next = waitQueue.shift();
    if (next) {
      acquireWorkerSlot(next.onProgress).then(next.resolve, next.reject);
    }
    return;
  }

  const next = waitQueue.shift();
  if (next) {
    slot.busy = true;
    slot.onProgress = next.onProgress;
    next.resolve(slot);
    return;
  }

  slot.busy = false;
}

export async function terminateOcrWorker(): Promise<void> {
  while (waitQueue.length > 0) {
    const waiter = waitQueue.shift();
    waiter?.reject(new Error('OCR worker pool terminated'));
  }
  const slots = workerPool.splice(0, workerPool.length);
  await Promise.all(
    slots.map((slot) =>
      slot.worker.terminate().catch(() => {
        // Ignore termination errors
      }),
    ),
  );
}

/**
 * Uses the native browser BarcodeDetector API (supported in Android Chrome / TWA)
 * to extract serial/IMEI barcodes and QR codes directly from captured images.
 */
export async function scanBarcodesFromImage(file: Blob): Promise<string[]> {
  if (typeof window === 'undefined' || typeof createImageBitmap !== 'function') {
    return [];
  }
  const Detector = (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor })
    .BarcodeDetector;
  if (!Detector) return [];

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    const detector = new Detector({
      formats: ['code_128', 'code_39', 'ean_13', 'ean_8', 'upc_a', 'itf', 'qr_code'],
    });
    const hits = await detector.detect(bitmap);
    const unique = new Set<string>();
    for (const h of hits) {
      const val = h.rawValue?.trim();
      if (val) unique.add(val);
    }
    return Array.from(unique);
  } catch {
    return [];
  } finally {
    bitmap?.close();
  }
}

/**
 * Runs zero-cost client OCR + image preprocessing + Barcode detection on a PDF or image.
 * Supports concurrent execution across a bounded worker pool so multiple camera snaps
 * or multi-file selections scan simultaneously without blocking.
 */
export async function runDocumentOcr(
  file: File,
  onProgress?: (percent: number, status: string) => void,
  options?: OcrRunOptions,
): Promise<OcrRunResult> {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const mode: OcrDocumentMode = options?.mode ?? 'bill';
  const lowerName = file.name.toLowerCase();
  const mimeLower = (file.type || '').toLowerCase();
  const isPdf = mimeLower === 'application/pdf' || lowerName.endsWith('.pdf');
  const isTextBill =
    mimeLower.startsWith('text/') ||
    mimeLower === 'application/json' ||
    mimeLower === 'application/xml' ||
    /\.(txt|csv|html|htm|xml|json)$/i.test(lowerName);
  const isImage =
    mimeLower.startsWith('image/') ||
    /\.(png|jpe?g|webp|heic|heif|bmp|gif|tiff?)$/i.test(lowerName);

  if (isPdf) {
    try {
      onProgress?.(35, 'Extracting text from digital PDF...');
      const buffer = await file.arrayBuffer();
      const rawText = cleanOcrText(extractTextFromPdfBuffer(buffer));
      onProgress?.(100, 'PDF scan complete');
      const extraction = parseIndianInvoiceText(rawText, { ocrConfidence: 92 });
      return {
        rawText,
        barcodes: [],
        extraction,
        source: rawText ? 'pdf_text' : 'fallback_empty',
        confidenceScore: rawText ? 92 : 0,
        durationMs: Math.round(
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt,
        ),
        note: rawText
          ? 'Extracted text directly from PDF invoice.'
          : 'Scanned/image-only PDF detected — enter key fields manually or snap a clear photo.',
      };
    } catch {
      return {
        rawText: '',
        barcodes: [],
        extraction: parseIndianInvoiceText(''),
        source: 'fallback_empty',
        durationMs: 0,
        note: 'Could not read PDF text — you can still fill details manually and save.',
      };
    }
  }

  if (isTextBill) {
    try {
      onProgress?.(45, 'Extracting text from digital bill...');
      const rawFileText = await file.text();
      const stripped = /html|xml/i.test(mimeLower + lowerName)
        ? rawFileText
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
        : rawFileText;
      const rawText = cleanOcrText(stripped);
      onProgress?.(100, 'Document scan complete');
      const extraction = parseIndianInvoiceText(rawText, { ocrConfidence: 94 });
      return {
        rawText,
        barcodes: [],
        extraction,
        source: rawText ? 'pdf_text' : 'fallback_empty',
        confidenceScore: rawText ? 94 : 0,
        durationMs: Math.round(
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt,
        ),
        note: rawText
          ? 'Extracted text directly from bill document.'
          : 'Bill document has no readable text — enter key fields manually.',
      };
    } catch {
      return {
        rawText: '',
        barcodes: [],
        extraction: parseIndianInvoiceText(''),
        source: 'fallback_empty',
        durationMs: 0,
        note: 'Could not read document text — you can still fill details manually and save.',
      };
    }
  }

  if (!isImage && mimeLower !== '') {
    return {
      rawText: '',
      barcodes: [],
      extraction: parseIndianInvoiceText(''),
      source: 'fallback_empty',
      durationMs: 0,
      note: 'Bill file attached to vault — fill or verify purchase details below.',
    };
  }

  let barcodes: string[] = [];
  let rawText = '';
  let confidenceScore: number | undefined;
  let prepMeta: OcrRunResult['preprocessing'];
  let slot: WorkerSlot | null = null;
  let slotBroken = false;

  try {
    onProgress?.(8, 'Preprocessing image & scanning barcodes...');
    const [detectedBarcodes, preprocessed] = await Promise.all([
      scanBarcodesFromImage(file),
      preprocessImageForOcr(file, { mode }),
    ]);
    barcodes = detectedBarcodes;
    prepMeta = {
      applied: preprocessed.preprocessed,
      scaleFactor: preprocessed.scaleFactor,
      skewDegrees: preprocessed.skewDegrees,
      invertedPolarity: preprocessed.invertedPolarity,
      durationMs: preprocessed.durationMs,
    };

    onProgress?.(18, 'Starting OCR worker...');
    const Tesseract = await import('tesseract.js');
    slot = await acquireWorkerSlot(onProgress ?? null);

    const primaryPsm =
      mode === 'box_label' ? Tesseract.PSM.SPARSE_TEXT : Tesseract.PSM.AUTO;

    await slot.worker.setParameters({
      tessedit_pageseg_mode: primaryPsm,
      user_defined_dpi: '300',
      preserve_interword_spaces: '1',
      // Strip decorative receipt border/symbol artifacts while keeping ₹, GSTIN, dates, @, /, _, -
      tessedit_char_blacklist: '~^`{}¢£¥§©®™¬',
    });

    const primaryResult = await slot.worker.recognize(preprocessed.image, { rotateAuto: true });
    let bestText = cleanOcrText(primaryResult.data.text || '');
    let bestConf = primaryResult.data.confidence;

    // Fallback pass with SPARSE_TEXT / SINGLE_BLOCK if primary pass under-segmented the photo
    if (bestText.length < 35 || (typeof bestConf === 'number' && bestConf < 48)) {
      const retryPsm =
        mode === 'box_label' ? Tesseract.PSM.SINGLE_BLOCK : Tesseract.PSM.SPARSE_TEXT;
      await slot.worker.setParameters({ tessedit_pageseg_mode: retryPsm });
      const retryResult = await slot.worker.recognize(preprocessed.image, { rotateAuto: true });
      const retryText = cleanOcrText(retryResult.data.text || '');
      const retryConf = retryResult.data.confidence;

      if (
        retryText.length > bestText.length + 12 ||
        (retryText.length >= bestText.length && (retryConf ?? 0) > (bestConf ?? 0) + 4)
      ) {
        bestText = retryText;
        bestConf = retryConf;
      }
    }

    rawText = bestText;
    confidenceScore = bestConf;
    onProgress?.(100, 'OCR complete');

    const extraction = parseIndianInvoiceText(rawText, {
      ocrConfidence: confidenceScore,
      barcodes,
    });

    return {
      rawText,
      barcodes,
      extraction,
      source: rawText ? 'image_ocr' : barcodes.length > 0 ? 'barcode_only' : 'fallback_empty',
      confidenceScore,
      durationMs: Math.round(
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt,
      ),
      preprocessing: prepMeta,
      note:
        rawText || barcodes.length > 0
          ? undefined
          : 'OCR could not read text clearly — enter details manually and save.',
    };
  } catch {
    slotBroken = true;
    if (barcodes.length === 0) {
      barcodes = await scanBarcodesFromImage(file);
    }
    const extraction = parseIndianInvoiceText('', { barcodes });
    return {
      rawText: '',
      barcodes,
      extraction,
      source: barcodes.length > 0 ? 'barcode_only' : 'fallback_empty',
      durationMs: Math.round(
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt,
      ),
      preprocessing: prepMeta,
      note:
        barcodes.length > 0
          ? 'Decoded barcode offline (OCR text engine unavailable offline).'
          : 'OCR unavailable offline or image unreadable — manual entry works normally.',
    };
  } finally {
    if (slot) {
      releaseWorkerSlot(slot, slotBroken);
    }
  }
}
