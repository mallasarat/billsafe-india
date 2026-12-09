import {
  extractTextFromPdfBuffer,
  parseIndianInvoiceText,
  type InvoiceOcrExtraction,
} from './ocrParser';

export interface OcrRunResult {
  rawText: string;
  barcodes: string[];
  extraction: InvoiceOcrExtraction;
  source: 'pdf_text' | 'image_ocr' | 'barcode_only' | 'fallback_empty';
  confidenceScore?: number;
  durationMs: number;
  note?: string;
}

interface BarcodeDetectorLike {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
}

interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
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
 * Runs zero-cost client OCR + Barcode detection on a PDF or image attachment.
 * Never throws or blocks saving if OCR fails or the device is offline (Release Gate C).
 */
export async function runDocumentOcr(
  file: File,
  onProgress?: (percent: number, status: string) => void,
): Promise<OcrRunResult> {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

  if (isPdf) {
    try {
      onProgress?.(35, 'Extracting text from digital PDF...');
      const buffer = await file.arrayBuffer();
      const rawText = extractTextFromPdfBuffer(buffer);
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

  // Image OCR + BarcodeDetector
  let barcodes: string[] = [];
  let rawText = '';
  let confidenceScore: number | undefined;

  try {
    onProgress?.(10, 'Scanning barcodes & loading OCR...');
    const barcodePromise = scanBarcodesFromImage(file);

    const Tesseract = await import('tesseract.js');
    const ocrResult = await Tesseract.recognize(file, 'eng', {
      logger: (msg) => {
        if (typeof msg.progress === 'number') {
          const pct = Math.min(98, Math.max(12, Math.round(12 + msg.progress * 86)));
          onProgress?.(pct, msg.status || 'Reading bill text...');
        }
      },
    });

    barcodes = await barcodePromise;
    rawText = ocrResult.data.text?.trim() || '';
    confidenceScore = ocrResult.data.confidence;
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
      note:
        rawText || barcodes.length > 0
          ? undefined
          : 'OCR could not read text clearly — enter details manually and save.',
    };
  } catch {
    barcodes = await scanBarcodesFromImage(file);
    const extraction = parseIndianInvoiceText('', { barcodes });
    return {
      rawText: '',
      barcodes,
      extraction,
      source: barcodes.length > 0 ? 'barcode_only' : 'fallback_empty',
      durationMs: Math.round(
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt,
      ),
      note:
        barcodes.length > 0
          ? 'Decoded barcode offline (OCR text engine unavailable offline).'
          : 'OCR unavailable offline or image unreadable — manual entry works normally.',
    };
  }
}
