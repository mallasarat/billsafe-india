import { inflateSync, unzlibSync } from 'fflate';
import type { ItemCategory, StoreType } from '../../db/types';
import { paiseFromRupees } from '../../lib/inr';
import { SEEDED_BRAND_CATALOG } from '../claims/brandCatalog';
import { validateGstinChecksum } from '../pakkabill/validator';
import { analyzeLifecycleLabel, type LifecycleScanResult } from './lifecycleScanner';

export type FieldConfidence = 'high' | 'medium' | 'low';

export interface ExtractedField<T> {
  value: T;
  confidence: FieldConfidence;
}

export interface InvoiceOcrExtraction {
  productName?: ExtractedField<string>;
  brandName?: ExtractedField<string>;
  category?: ExtractedField<ItemCategory>;
  storeName?: ExtractedField<string>;
  storeType?: ExtractedField<StoreType>;
  purchaseDate?: ExtractedField<string>;
  amountRupees?: ExtractedField<string>;
  amountMinor?: number;
  invoiceNumber?: ExtractedField<string>;
  sellerGstin?: ExtractedField<string>;
  modelNumber?: ExtractedField<string>;
  serialOrImei?: ExtractedField<string>;
  paymentMode?: ExtractedField<string>;
  hasTaxMention: boolean;
  lifecycle: LifecycleScanResult;
  barcodes: string[];
}

const MONTH_INDEX: Record<string, string> = {
  jan: '01',
  january: '01',
  feb: '02',
  february: '02',
  mar: '03',
  march: '03',
  apr: '04',
  april: '04',
  may: '05',
  jun: '06',
  june: '06',
  jul: '07',
  july: '07',
  aug: '08',
  august: '08',
  sep: '09',
  sept: '09',
  september: '09',
  oct: '10',
  october: '10',
  nov: '11',
  november: '11',
  dec: '12',
  december: '12',
};

const ONLINE_STORES = [
  'amazon',
  'appario',
  'cocoblu',
  'cloudtail',
  'flipkart',
  'myntra',
  'tata cliq',
  'tatacliq',
  'apple store online',
  'jiomart',
  'nykaa',
];

const KNOWN_RETAIL_STORES: Array<{ match: RegExp; name: string; storeType: StoreType }> = [
  { match: /\bamazon(?:\.in)?\b/i, name: 'Amazon India', storeType: 'online' },
  { match: /\b(?:appario|cocoblu|cloudtail)\b/i, name: 'Amazon India', storeType: 'online' },
  { match: /\bflipkart\b/i, name: 'Flipkart', storeType: 'online' },
  { match: /\btata\s*cliq\b/i, name: 'Tata CLiQ', storeType: 'online' },
  { match: /\bcroma\b/i, name: 'Croma', storeType: 'offline' },
  { match: /\breliance\s*digital\b/i, name: 'Reliance Digital', storeType: 'offline' },
  { match: /\bvijay\s*sales\b/i, name: 'Vijay Sales', storeType: 'offline' },
  { match: /\bbajaj\s*electronics\b/i, name: 'Bajaj Electronics', storeType: 'offline' },
  { match: /\bpai\s*international\b/i, name: 'Pai International', storeType: 'offline' },
  { match: /\bpoorvika\b/i, name: 'Poorvika Mobiles', storeType: 'offline' },
  { match: /\bsangeetha\b/i, name: 'Sangeetha Mobiles', storeType: 'offline' },
  { match: /\bunicorn\b/i, name: 'Unicorn Store', storeType: 'offline' },
  { match: /\bapple\s*(?:saket|bkc|india)\b/i, name: 'Apple Store India', storeType: 'offline' },
];

function decodePdfLiteralString(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, ' ')
    .replace(/\\t/g, ' ')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .replace(/\\([0-7]{1,3})/g, (_m, oct) => String.fromCharCode(parseInt(oct, 8)));
}

function decodePdfHexString(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  if (clean.length < 2 || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    return '';
  }
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 2) {
    bytes.push(parseInt(clean.slice(i, i + 2), 16));
  }
  // Handle simple UTF-16BE / 2-byte padded ASCII (e.g. 00 41 00 42)
  const nonZero = bytes.filter((b) => b !== 0);
  const target = nonZero.length > 0 && bytes.length >= nonZero.length * 2 ? nonZero : bytes;
  return target
    .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : b === 10 || b === 13 ? ' ' : ''))
    .join('');
}

function extractTextOperators(content: string): string {
  const chunks: string[] = [];
  const btEtRegex = /BT\b([\s\S]*?)\bET/g;
  let block: RegExpExecArray | null;
  while ((block = btEtRegex.exec(content)) !== null) {
    const body = block[1];
    // Match both literal (...) strings and hex <...> strings in Tj / TJ operators
    const tokenRegex = /(\((?:\\.|[^\\()])*\))|(<[0-9a-fA-F\s]+>)/g;
    let m: RegExpExecArray | null;
    const lineParts: string[] = [];
    while ((m = tokenRegex.exec(body)) !== null) {
      if (m[1]) {
        const decoded = decodePdfLiteralString(m[1].slice(1, -1)).trim();
        if (decoded) lineParts.push(decoded);
      } else if (m[2]) {
        const decoded = decodePdfHexString(m[2].slice(1, -1)).trim();
        if (decoded) lineParts.push(decoded);
      }
    }
    if (lineParts.length > 0) {
      chunks.push(lineParts.join(' '));
    }
  }
  return chunks.join('\n');
}

/**
 * Zero-dependency digital PDF text extractor using fflate for FlateDecode content streams.
 * Safely returns '' for scanned/image-only PDFs so Capture never blocks.
 */
export function extractTextFromPdfBuffer(buffer: ArrayBuffer): string {
  try {
    const bytes = new Uint8Array(buffer);
    let latin = '';
    for (let i = 0; i < bytes.length; i += 1) {
      latin += String.fromCharCode(bytes[i]);
    }

    const extracted: string[] = [];
    const streamRegex = /<<([\s\S]*?)>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let match: RegExpExecArray | null;

    while ((match = streamRegex.exec(latin)) !== null) {
      const dict = match[1];
      const streamKeywordIdx = latin.indexOf('stream', match.index);
      const afterStream = streamKeywordIdx + 6;
      const bodyStart = latin[afterStream] === '\r' ? afterStream + 2 : afterStream + 1;
      let bodyEnd = match.index + match[0].length - 'endstream'.length;
      if (latin[bodyEnd - 1] === '\n') bodyEnd -= 1;
      if (latin[bodyEnd - 1] === '\r') bodyEnd -= 1;
      if (bodyEnd <= bodyStart) continue;

      const rawSlice = bytes.subarray(bodyStart, bodyEnd);

      let decodedText = '';
      if (/\/FlateDecode\b/.test(dict)) {
        try {
          const inflated = unzlibSync(rawSlice);
          decodedText = new TextDecoder('latin1').decode(inflated);
        } catch {
          try {
            const inflated = inflateSync(rawSlice);
            decodedText = new TextDecoder('latin1').decode(inflated);
          } catch {
            continue;
          }
        }
      } else {
        decodedText = latin.slice(bodyStart, bodyEnd);
      }

      if (decodedText.includes('BT') && decodedText.includes('ET')) {
        const text = extractTextOperators(decodedText);
        if (text) extracted.push(text);
      }
    }

    return extracted.join('\n').trim();
  } catch {
    return '';
  }
}

function confidenceFromBase(base: number | undefined, strongMatch: boolean): FieldConfidence {
  if (base !== undefined && base < 55) return 'low';
  if (strongMatch && (base === undefined || base >= 75)) return 'high';
  return 'medium';
}

function normalizeDateCandidate(raw: string): string | undefined {
  // YYYY-MM-DD
  const iso = /\b(20\d{2})[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])\b/.exec(raw);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  }

  // DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY
  const dmy = /\b(0?[1-9]|[12]\d|3[01])[-/.](0?[1-9]|1[0-2])[-/.](20\d{2})\b/.exec(raw);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }

  // DD Mon YYYY (e.g. 12 Aug 2026)
  const named =
    /\b(0?[1-9]|[12]\d|3[01])[\s,-]+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[\s,-]+(20\d{2})\b/i.exec(
      raw,
    );
  if (named) {
    const m = MONTH_INDEX[named[2].toLowerCase()];
    if (m) return `${named[3]}-${m}-${named[1].padStart(2, '0')}`;
  }

  return undefined;
}

function extractGstin(text: string): ExtractedField<string> | undefined {
  const regex = /\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/g;
  let match: RegExpExecArray | null;
  let fallback: string | undefined;

  while ((match = regex.exec(text.toUpperCase())) !== null) {
    const candidate = match[1];
    if (validateGstinChecksum(candidate).validChecksum) {
      return { value: candidate, confidence: 'high' };
    }
    if (!fallback) fallback = candidate;
  }

  // Tolerate spaces inside GSTIN line (e.g. "GSTIN: 27 AAACR 5055K 1Z5")
  const labeled = /GST(?:IN|N)?\s*(?:NO\.?|NUMBER|#|:)?\s*[:=-]?\s*([0-9A-Z\s]{15,20})/i.exec(text);
  if (labeled) {
    const compact = labeled[1].replace(/\s+/g, '').toUpperCase().slice(0, 15);
    if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(compact)) {
      return {
        value: compact,
        confidence: validateGstinChecksum(compact).validChecksum ? 'high' : 'medium',
      };
    }
  }

  return fallback ? { value: fallback, confidence: 'medium' } : undefined;
}

function extractInvoiceNumber(text: string, baseConf?: number): ExtractedField<string> | undefined {
  const regex =
    /(?:TAX\s+INVOICE|INVOICE|BILL|INV\.?|RECEIPT)\s*(?:NO\.?|NUMBER|#)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/_-]{2,28})/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const val = match[1].trim();
    if (/\d/.test(val) && !/^(?:DATE|DATED|GSTIN|TOTAL|AMOUNT)$/i.test(val)) {
      return { value: val, confidence: confidenceFromBase(baseConf, true) };
    }
  }
  return undefined;
}

function extractPurchaseDate(text: string, baseConf?: number): ExtractedField<string> | undefined {
  const labeledLine =
    /(?:INVOICE\s*DATE|BILL\s*DATE|ORDER\s*DATE|PURCHASE\s*DATE|DATE\s*OF\s*(?:ISSUE|PURCHASE)|DATED)\s*[:=-]?\s*([^\n\r]{6,32})/i.exec(
      text,
    );
  if (labeledLine) {
    const normalized = normalizeDateCandidate(labeledLine[1]);
    if (normalized) {
      return { value: normalized, confidence: confidenceFromBase(baseConf, true) };
    }
  }

  const anyDate = normalizeDateCandidate(text);
  if (anyDate) {
    return { value: anyDate, confidence: 'medium' };
  }
  return undefined;
}

function extractAmountRupees(
  text: string,
  baseConf?: number,
): { rupees: ExtractedField<string>; minor: number } | undefined {
  const parseNumeric = (rawNum: string): number | undefined => {
    const cleaned = rawNum.replace(/,/g, '').trim();
    const num = Number(cleaned);
    if (!Number.isFinite(num) || num <= 0 || num > 50_000_000) return undefined;
    return Math.round(num);
  };

  // Priority 1: Explicit total labels
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (/(?:GRAND\s*TOTAL|TOTAL\s*AMOUNT|NET\s*PAYABLE|AMOUNT\s*PAYABLE|INVOICE\s*(?:VALUE|TOTAL)|TOTAL\s*\(INCL)/i.test(line)) {
      const m = /(?:₹|RS\.?|INR)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\b/i.exec(line);
      if (m) {
        const val = parseNumeric(m[1]);
        if (val) {
          return {
            rupees: { value: String(val), confidence: confidenceFromBase(baseConf, true) },
            minor: paiseFromRupees(val),
          };
        }
      }
    }
  }

  // Priority 2: Any currency-prefixed value (pick the largest plausible total)
  const currencyRegex = /(?:₹|RS\.?|INR)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi;
  let best = 0;
  let cm: RegExpExecArray | null;
  while ((cm = currencyRegex.exec(text)) !== null) {
    const val = parseNumeric(cm[1]);
    if (val && val > best) best = val;
  }
  if (best > 0) {
    return {
      rupees: { value: String(best), confidence: 'medium' },
      minor: paiseFromRupees(best),
    };
  }
  return undefined;
}

function extractStoreInfo(
  text: string,
  baseConf?: number,
): { storeName?: ExtractedField<string>; storeType?: ExtractedField<StoreType> } {
  for (const known of KNOWN_RETAIL_STORES) {
    if (known.match.test(text)) {
      return {
        storeName: { value: known.name, confidence: confidenceFromBase(baseConf, true) },
        storeType: { value: known.storeType, confidence: 'high' },
      };
    }
  }

  const soldBy =
    /(?:SOLD\s*BY|SELLER(?:\s*NAME)?|M\/S\.?|MERCHANT)\s*[:=-]?\s*([A-Z0-9][A-Za-z0-9\s&.,'-]{2,45})/i.exec(
      text,
    );
  if (soldBy) {
    const name = soldBy[1].split(/\r?\n/)[0].trim();
    const isOnline = ONLINE_STORES.some((s) => name.toLowerCase().includes(s));
    return {
      storeName: { value: name, confidence: 'medium' },
      storeType: { value: isOnline ? 'online' : 'offline', confidence: 'medium' },
    };
  }

  return {};
}

function extractBrandAndCategory(
  text: string,
  baseConf?: number,
): {
  brandName?: ExtractedField<string>;
  category?: ExtractedField<ItemCategory>;
} {
  const lower = text.toLowerCase();
  for (const brand of SEEDED_BRAND_CATALOG) {
    const matched = brand.aliases.some((alias) => {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`\\b${escaped}\\b`, 'i').test(lower);
    });
    if (matched) {
      return {
        brandName: { value: brand.displayName, confidence: confidenceFromBase(baseConf, true) },
        category: { value: brand.category, confidence: 'medium' },
      };
    }
  }

  // Fallback category inference by product keyword
  if (/\b(?:split\s*ac|window\s*ac|air\s*conditioner|refrigerator|fridge|washing\s*machine|dishwasher|television|smart\s*tv)\b/i.test(text)) {
    return { category: { value: 'major_appliance', confidence: 'medium' } };
  }
  if (/\b(?:iphone|macbook|ipad|smartphone|laptop|mobile|notebook|tablet)\b/i.test(text)) {
    return { category: { value: 'mobile_laptop', confidence: 'medium' } };
  }
  if (/\b(?:water\s*purifier|ro\s*\+|chimney|mixer|grinder|microwave)\b/i.test(text)) {
    return { category: { value: 'water_purifier_kitchen', confidence: 'medium' } };
  }
  if (/\b(?:inverter|battery|ups|soundbar|speaker|headphone)\b/i.test(text)) {
    return { category: { value: 'power_backup_audio', confidence: 'medium' } };
  }
  if (/\b(?:scooter|motorcycle|activa|two-wheeler|car|tyre|tire|helmet)\b/i.test(text)) {
    return { category: { value: 'vehicle', confidence: 'medium' } };
  }
  if (/\b(?:mattress|sofa|bed|wardrobe|recliner)\b/i.test(text)) {
    return { category: { value: 'furniture_mattress', confidence: 'medium' } };
  }
  return {};
}

function extractProductName(text: string, brandHint?: string): ExtractedField<string> | undefined {
  const labeled =
    /(?:DESCRIPTION\s*(?:OF\s*GOODS)?|ITEM\s*(?:DESCRIPTION|NAME)?|PRODUCT(?:\s*NAME)?)\s*[:=-]?\s*([A-Za-z0-9][^\n\r]{3,72})/i.exec(
      text,
    );
  if (labeled) {
    const candidate = labeled[1].replace(/\s{2,}/g, ' ').trim();
    if (!/^(?:HSN|QTY|RATE|TAX|AMOUNT|PRICE)/i.test(candidate)) {
      return { value: candidate.slice(0, 80), confidence: 'medium' };
    }
  }

  const productKeywordLine = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(
      (line) =>
        line.length >= 6 &&
        line.length <= 85 &&
        /\b(?:ac|air\s*conditioner|refrigerator|washing\s*machine|macbook|iphone|galaxy|laptop|smartphone|purifier|inverter|battery|mattress|activa|tv)\b/i.test(
          line,
        ) &&
        !/^(?:tax\s*invoice|sold\s*by|billing|shipping)/i.test(line),
    );
  if (productKeywordLine) {
    return { value: productKeywordLine, confidence: 'medium' };
  }

  if (brandHint) {
    return { value: `${brandHint} Product`, confidence: 'low' };
  }
  return undefined;
}

function extractPaymentMode(text: string): ExtractedField<string> | undefined {
  const modeMatch =
    /\b(UPI|GPay|Google\s*Pay|PhonePe|Paytm|Credit\s*Card|Debit\s*Card|Net\s*Banking|EMI|Cash)\b/i.exec(
      text,
    );
  if (!modeMatch) return undefined;
  return { value: modeMatch[1].trim(), confidence: 'medium' };
}

/**
 * Parses Indian retail/online invoice text + detected barcodes into structured PurchaseRecord
 * fields with confidence scores and Legal Metrology lifecycle metadata.
 */
export function parseIndianInvoiceText(
  rawText: string,
  options?: { ocrConfidence?: number; barcodes?: string[] },
): InvoiceOcrExtraction {
  const barcodes = options?.barcodes ?? [];
  const combinedText = [rawText, ...barcodes].filter(Boolean).join('\n');
  const baseConf = options?.ocrConfidence;

  const sellerGstin = extractGstin(combinedText);
  const invoiceNumber = extractInvoiceNumber(combinedText, baseConf);
  const purchaseDate = extractPurchaseDate(combinedText, baseConf);
  const amount = extractAmountRupees(combinedText, baseConf);
  const { storeName, storeType } = extractStoreInfo(combinedText, baseConf);
  const { brandName, category } = extractBrandAndCategory(combinedText, baseConf);
  const productName = extractProductName(combinedText, brandName?.value);
  const paymentMode = extractPaymentMode(combinedText);
  const hasTaxMention = /\b(?:CGST|SGST|IGST|UTGST|TAX\s+INVOICE|GSTIN|GST\s*@)\b/i.test(
    combinedText,
  );

  const lifecycle = analyzeLifecycleLabel({
    rawText: combinedText,
    purchaseDate: purchaseDate?.value,
    category: category?.value || 'major_appliance',
  });

  // Use 15-digit numeric barcode as IMEI/Serial fallback if text lacked one
  const imeiBarcode = barcodes.find((b) => /^\d{15}$/.test(b.trim()));
  const serialBarcode =
    imeiBarcode || barcodes.find((b) => /^[A-Z0-9-]{8,22}$/i.test(b.trim()) && !/^https?:/i.test(b));

  const serialValue = lifecycle.serialOrImei || serialBarcode;
  const serialConfidence: FieldConfidence | undefined = serialValue
    ? lifecycle.serialOrImei
      ? confidenceFromBase(baseConf, true)
      : 'high'
    : undefined;

  return {
    productName,
    brandName,
    category,
    storeName,
    storeType,
    purchaseDate,
    amountRupees: amount?.rupees,
    amountMinor: amount?.minor,
    invoiceNumber,
    sellerGstin,
    modelNumber: lifecycle.modelNumber
      ? { value: lifecycle.modelNumber, confidence: confidenceFromBase(baseConf, true) }
      : undefined,
    serialOrImei:
      serialValue && serialConfidence
        ? { value: serialValue, confidence: serialConfidence }
        : undefined,
    paymentMode,
    hasTaxMention,
    lifecycle,
    barcodes,
  };
}
