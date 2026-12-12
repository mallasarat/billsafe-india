import { inflateSync, unzlibSync } from 'fflate';
import type { ItemCategory, StoreType } from '../../db/types';
import { paiseFromRupees } from '../../lib/inr';
import { SEEDED_BRAND_CATALOG, getActiveBrandCatalog } from '../claims/brandCatalog';
import { validateGstinChecksum } from '../pakkabill/validator';
import { analyzeLifecycleLabel, type LifecycleScanResult } from './lifecycleScanner';

export type FieldConfidence = 'high' | 'medium' | 'low';

export type ReviewFieldKey = 'storeName' | 'purchaseDate' | 'amountRupees' | 'sellerGstin';

export interface FieldConfidenceHint {
  confidence: FieldConfidence | 'missing';
  hint: string;
}

export interface GstinValidationStatus {
  status: 'empty' | 'valid' | 'invalid_format' | 'invalid_checksum';
  validFormat: boolean;
  validChecksum: boolean;
  normalized: string;
  message: string;
}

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
  confidenceHints: Record<ReviewFieldKey, FieldConfidenceHint>;
  gstinValidation: GstinValidationStatus;
}

/**
 * Validates Indian 15-character GSTIN format and mod-36 check digit locally
 * and produces a user-facing validation status for the review screen.
 */
export function assessGstinInput(rawGstin?: string | null): GstinValidationStatus {
  const normalized = (rawGstin ?? '').replace(/[\s-]+/g, '').toUpperCase();
  if (!normalized) {
    return {
      status: 'empty',
      validFormat: false,
      validChecksum: false,
      normalized: '',
      message: 'Optional — 15-char GSTIN validated locally (format + mod-36 checksum).',
    };
  }
  const check = validateGstinChecksum(normalized);
  if (!check.validFormat) {
    return {
      status: 'invalid_format',
      validFormat: false,
      validChecksum: false,
      normalized: check.normalized,
      message:
        normalized.length < 15
          ? `Incomplete GSTIN (${normalized.length}/15 chars) — expected format like 27AAACR5055K1Z5.`
          : 'Invalid GSTIN format — expected 15 characters like 27AAACR5055K1Z5.',
    };
  }
  if (!check.validChecksum) {
    return {
      status: 'invalid_checksum',
      validFormat: true,
      validChecksum: false,
      normalized: check.normalized,
      message: 'GSTIN format matches, but check digit (char 15) failed checksum — please verify.',
    };
  }
  return {
    status: 'valid',
    validFormat: true,
    validChecksum: true,
    normalized: check.normalized,
    message: 'Valid 15-char GSTIN format & checksum verified locally.',
  };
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
  { match: /\bamazon(?:\.in)?\b|अमेज़न|अमेजन/i, name: 'Amazon', storeType: 'online' },
  { match: /\b(?:appario|cocoblu|cloudtail|clicktech|rk\s*world)\b/i, name: 'Amazon', storeType: 'online' },
  { match: /\bflipkart\b|फ्लिपकार्ट/i, name: 'Flipkart', storeType: 'online' },
  { match: /\btata\s*cliq\b/i, name: 'Tata CLiQ', storeType: 'online' },
  { match: /\bjiomart\b/i, name: 'JioMart', storeType: 'online' },
  { match: /\bmeesho\b/i, name: 'Meesho', storeType: 'online' },
  { match: /\bpepperfry\b/i, name: 'Pepperfry', storeType: 'online' },
  { match: /\bcroma\b|क्रोमा/i, name: 'Croma', storeType: 'offline' },
  { match: /\breliance\s*(?:digital|retail)\b|रिलायंस\s*(?:डिजिटल|रिटेल)/i, name: 'Reliance Digital', storeType: 'offline' },
  { match: /\bvijay\s*sales\b|विजय\s*सेल्स/i, name: 'Vijay Sales', storeType: 'offline' },
  { match: /\bbajaj\s*electronics\b/i, name: 'Bajaj Electronics', storeType: 'offline' },
  { match: /\bpai\s*international\b/i, name: 'Pai International', storeType: 'offline' },
  { match: /\bpoorvika\b/i, name: 'Poorvika Mobiles', storeType: 'offline' },
  { match: /\bsangeetha\b/i, name: 'Sangeetha Mobiles', storeType: 'offline' },
  { match: /\bunicorn\b/i, name: 'Unicorn Store', storeType: 'offline' },
  { match: /\b(?:aptronix|imagine|iplanet)\b/i, name: 'Apple Authorised Reseller', storeType: 'offline' },
  { match: /\bapple\s*(?:saket|bkc|india)\b/i, name: 'Apple Store', storeType: 'offline' },
  { match: /\b(?:dmart|d-mart|avenue\s*supermarts)\b/i, name: 'DMart', storeType: 'offline' },
  { match: /\bgirias\b/i, name: 'Girias', storeType: 'offline' },
  { match: /\bviveks\b/i, name: 'Viveks', storeType: 'offline' },
  { match: /\bsathya\b/i, name: 'Sathya Agencies', storeType: 'offline' },
  { match: /\blot\s*mobiles\b/i, name: 'Lot Mobiles', storeType: 'offline' },
  { match: /\bbigc\b/i, name: 'BigC Mobiles', storeType: 'offline' },
  { match: /\baditya\s*vision\b/i, name: 'Aditya Vision', storeType: 'offline' },
  { match: /\bkhosla\s*electronics\b/i, name: 'Khosla Electronics', storeType: 'offline' },
  { match: /\bgreat\s*eastern\b/i, name: 'Great Eastern Retail', storeType: 'offline' },
  { match: /\bdecathlon\b/i, name: 'Decathlon', storeType: 'offline' },
  { match: /\bikea\b/i, name: 'IKEA', storeType: 'offline' },
];

const COMMON_BRAND_HINTS: Array<{
  displayName: string;
  category: ItemCategory;
  aliases: string[];
}> = [
  { displayName: 'Sony', category: 'major_appliance', aliases: ['sony', 'bravia', 'playstation', 'ps5'] },
  { displayName: 'Haier', category: 'major_appliance', aliases: ['haier'] },
  { displayName: 'Godrej Appliances', category: 'major_appliance', aliases: ['godrej'] },
  { displayName: 'Blue Star', category: 'major_appliance', aliases: ['blue star', 'bluestar'] },
  { displayName: 'Carrier Midea', category: 'major_appliance', aliases: ['carrier', 'midea'] },
  { displayName: 'Hitachi', category: 'major_appliance', aliases: ['hitachi'] },
  { displayName: 'Lloyd', category: 'major_appliance', aliases: ['lloyd'] },
  { displayName: 'Panasonic', category: 'major_appliance', aliases: ['panasonic', 'lumix'] },
  { displayName: 'TCL', category: 'major_appliance', aliases: ['tcl'] },
  { displayName: 'Hisense', category: 'major_appliance', aliases: ['hisense'] },
  { displayName: 'Dell', category: 'mobile_laptop', aliases: ['dell', 'inspiron', 'xps', 'latitude', 'alienware'] },
  { displayName: 'HP', category: 'mobile_laptop', aliases: ['hp', 'hewlett packard', 'pavilion', 'victus', 'envy', 'omen'] },
  { displayName: 'Lenovo', category: 'mobile_laptop', aliases: ['lenovo', 'thinkpad', 'ideapad', 'yoga', 'legion'] },
  { displayName: 'Asus', category: 'mobile_laptop', aliases: ['asus', 'vivobook', 'zenbook', 'rog'] },
  { displayName: 'Acer', category: 'mobile_laptop', aliases: ['acer', 'aspire', 'nitro', 'predator'] },
  { displayName: 'Realme', category: 'mobile_laptop', aliases: ['realme'] },
  { displayName: 'Vivo', category: 'mobile_laptop', aliases: ['vivo', 'iqoo'] },
  { displayName: 'Oppo', category: 'mobile_laptop', aliases: ['oppo'] },
  { displayName: 'Motorola', category: 'mobile_laptop', aliases: ['motorola', 'moto'] },
  { displayName: 'Nothing', category: 'mobile_laptop', aliases: ['nothing phone', 'cmf by nothing'] },
  { displayName: 'Google', category: 'mobile_laptop', aliases: ['google pixel', 'pixel'] },
  { displayName: 'Philips', category: 'water_purifier_kitchen', aliases: ['philips'] },
  { displayName: 'Bajaj Electricals', category: 'water_purifier_kitchen', aliases: ['bajaj'] },
  { displayName: 'Havells', category: 'water_purifier_kitchen', aliases: ['havells'] },
  { displayName: 'Prestige', category: 'water_purifier_kitchen', aliases: ['prestige', 'ttk prestige'] },
  { displayName: 'AO Smith', category: 'water_purifier_kitchen', aliases: ['ao smith', 'a.o. smith'] },
  { displayName: 'Livpure', category: 'water_purifier_kitchen', aliases: ['livpure'] },
  { displayName: 'Pureit (HUL)', category: 'water_purifier_kitchen', aliases: ['pureit'] },
  { displayName: 'Dyson', category: 'water_purifier_kitchen', aliases: ['dyson'] },
  { displayName: 'Amaron', category: 'power_backup_audio', aliases: ['amaron'] },
  { displayName: 'Microtek', category: 'power_backup_audio', aliases: ['microtek'] },
  { displayName: 'APC', category: 'power_backup_audio', aliases: ['apc'] },
  { displayName: 'JBL', category: 'power_backup_audio', aliases: ['jbl', 'harman'] },
  { displayName: 'boAt', category: 'power_backup_audio', aliases: ['boat', 'airdopes'] },
  { displayName: 'Bose', category: 'power_backup_audio', aliases: ['bose'] },
  { displayName: 'Marshall', category: 'power_backup_audio', aliases: ['marshall'] },
  { displayName: 'TVS Motor', category: 'vehicle', aliases: ['tvs', 'jupiter', 'ntorq', 'iqube'] },
  { displayName: 'Hero MotoCorp', category: 'vehicle', aliases: ['hero motocorp', 'splendor'] },
  { displayName: 'Royal Enfield', category: 'vehicle', aliases: ['royal enfield'] },
  { displayName: 'Yamaha', category: 'vehicle', aliases: ['yamaha'] },
  { displayName: 'Suzuki', category: 'vehicle', aliases: ['suzuki', 'burgman'] },
  { displayName: 'Ola Electric', category: 'vehicle', aliases: ['ola electric', 'ola s1'] },
  { displayName: 'Sleepwell', category: 'furniture_mattress', aliases: ['sleepwell'] },
  { displayName: 'Kurlon', category: 'furniture_mattress', aliases: ['kurlon', 'kurl-on'] },
  { displayName: 'Duroflex', category: 'furniture_mattress', aliases: ['duroflex'] },
  { displayName: 'Nilkamal', category: 'furniture_mattress', aliases: ['nilkamal'] },
  { displayName: 'IKEA', category: 'furniture_mattress', aliases: ['ikea'] },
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

function isValidIsoDate(year: number, month: number, day: number): boolean {
  if (year < 2010 || year > 2035 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function formatIsoDate(year: number, month: number, day: number): string | undefined {
  if (!isValidIsoDate(year, month, day)) return undefined;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function normalizeDateCandidate(raw: string): string | undefined {
  const compact = raw.replace(/\s*([/.-])\s*/g, '$1');

  // YYYY-MM-DD or YYYY/MM/DD
  const iso = /\b(20\d{2})[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])\b/.exec(compact);
  if (iso) {
    const formatted = formatIsoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (formatted) return formatted;
  }

  // DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY
  const dmy = /\b(0?[1-9]|[12]\d|3[01])[-/.](0?[1-9]|1[0-2])[-/.](20\d{2})\b/.exec(compact);
  if (dmy) {
    const formatted = formatIsoDate(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]));
    if (formatted) return formatted;
  }

  // DD-Mon-YYYY or DD Mon YYYY (e.g. 12 Aug 2026, 12-Aug-2026)
  const namedDmy =
    /\b(0?[1-9]|[12]\d|3[01])[\s,/-]+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[\s,/-]+(20\d{2})\b/i.exec(
      compact,
    );
  if (namedDmy) {
    const m = MONTH_INDEX[namedDmy[2].toLowerCase()];
    if (m) {
      const formatted = formatIsoDate(Number(namedDmy[3]), Number(m), Number(namedDmy[1]));
      if (formatted) return formatted;
    }
  }

  // Mon DD, YYYY (e.g. Aug 15, 2026)
  const namedMdy =
    /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[\s,/-]+(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?[\s,/-]+(20\d{2})\b/i.exec(
      compact,
    );
  if (namedMdy) {
    const m = MONTH_INDEX[namedMdy[1].toLowerCase()];
    if (m) {
      const formatted = formatIsoDate(Number(namedMdy[3]), Number(m), Number(namedMdy[2]));
      if (formatted) return formatted;
    }
  }

  // DD-Mon-YY (e.g. 15-Aug-26)
  const namedDmyShort =
    /\b(0?[1-9]|[12]\d|3[01])[\s,/-]+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[\s,/-]+(\d{2})\b/i.exec(
      compact,
    );
  if (namedDmyShort) {
    const m = MONTH_INDEX[namedDmyShort[2].toLowerCase()];
    if (m) {
      const formatted = formatIsoDate(2000 + Number(namedDmyShort[3]), Number(m), Number(namedDmyShort[1]));
      if (formatted) return formatted;
    }
  }

  // DD/MM/YY or DD-MM-YY (common on thermal POS receipts)
  const dmyShort = /\b(0?[1-9]|[12]\d|3[01])[-/.](0?[1-9]|1[0-2])[-/.](\d{2})\b/.exec(compact);
  if (dmyShort) {
    const formatted = formatIsoDate(2000 + Number(dmyShort[3]), Number(dmyShort[2]), Number(dmyShort[1]));
    if (formatted) return formatted;
  }

  return undefined;
}

function normalizeOcrGstinCandidate(raw: string): string {
  const chars = raw.replace(/[\s-]+/g, '').toUpperCase().slice(0, 15).split('');
  if (chars.length !== 15) return chars.join('');
  const fixDigit = (ch: string) => (ch === 'O' ? '0' : ch === 'I' || ch === 'L' ? '1' : ch === 'S' ? '5' : ch === 'B' ? '8' : ch);
  // Positions 0,1 (state digits) and 7,8,9,10 (PAN digits) must be numeric
  for (const idx of [0, 1, 7, 8, 9, 10]) {
    chars[idx] = fixDigit(chars[idx]);
  }
  return chars.join('');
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

  // Tolerate spaces/hyphens or minor O/0 OCR glitches on GSTIN lines
  const labeled =
    /GST(?:IN|N)?(?:\s*\/\s*UIN)?\s*(?:NO\.?|NUMBER|#)?\s*[:=-]?\s*([0-9A-Z \t-]{15,24})/gi;
  let lm: RegExpExecArray | null;
  while ((lm = labeled.exec(text)) !== null) {
    const rawSlice = lm[1].split(/\r?\n/)[0];
    const compact = normalizeOcrGstinCandidate(rawSlice);
    if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(compact)) {
      return {
        value: compact,
        confidence: validateGstinChecksum(compact).validChecksum ? 'high' : 'low',
      };
    }
  }

  return fallback ? { value: fallback, confidence: 'low' } : undefined;
}

function extractInvoiceNumber(text: string, baseConf?: number): ExtractedField<string> | undefined {
  const regex =
    /(?:TAX\s+INVOICE|INVOICE|BILL|INV\.?|RECEIPT|ORDER|CASH\s*MEMO|MEMO|VOUCHER|REF\.?)\s*(?:NO\.?|NUMBER|ID|#)?\s*[:#=-]+\s*([A-Z0-9][A-Z0-9/_-]{2,28})|(?:TAX\s+INVOICE|INVOICE|BILL|INV\.?|RECEIPT|CASH\s*MEMO|VOUCHER)\s*(?:NO\.?|NUMBER|ID|#)\s*[:#=-]?\s*([A-Z0-9][A-Z0-9/_-]{2,28})/gi;
  const INVALID_INV_TOKENS = new Set([
    'DATE',
    'DATED',
    'GSTIN',
    'TOTAL',
    'AMOUNT',
    'VALUE',
    'TAX',
    'PAGE',
    'COPY',
    'ORIGINAL',
    'INDIA',
  ]);
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const val = (match[1] || match[2] || '').trim();
    if (val && /\d/.test(val) && !INVALID_INV_TOKENS.has(val.toUpperCase())) {
      return { value: val, confidence: confidenceFromBase(baseConf, true) };
    }
  }
  return undefined;
}

function extractPurchaseDate(text: string, baseConf?: number): ExtractedField<string> | undefined {
  const labeledRegex =
    /(?:INVOICE\s*(?:DATE|DT\.?)|BILL\s*(?:DATE|DT\.?)|ORDER\s*(?:DATE|DT\.?)|PURCHASE\s*(?:DATE|DT\.?)|TXN\s*DATE|DATE\s*OF\s*(?:ISSUE|PURCHASE|INVOICE)|INV\.?\s*DT\.?|DATED|DATE|DT\.?)\s*[:=-]?\s*([^\n\r]{6,34})/gi;
  let lm: RegExpExecArray | null;
  while ((lm = labeledRegex.exec(text)) !== null) {
    const prefixStart = Math.max(0, lm.index - 12);
    const prefix = text.slice(prefixStart, lm.index);
    if (/(?:DUE|EXP|EXPIRY|DELIVERY|MFG|MFD)\s*$/i.test(prefix)) continue;
    const normalized = normalizeDateCandidate(lm[1]);
    if (normalized) {
      return { value: normalized, confidence: confidenceFromBase(baseConf, true) };
    }
  }

  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (/\b(?:MFG|MFD|EXP|EXPIRY|DUE\s*DATE|WARRANTY\s*(?:END|TILL|UPTO))\b/i.test(line)) continue;
    const normalized = normalizeDateCandidate(line);
    if (normalized) {
      return { value: normalized, confidence: 'medium' };
    }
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

  const extractBestAmountOnLine = (rawLine: string): number | undefined => {
    const normalizedLine = rawLine
      .replace(/,\s+(?=\d)/g, ',')
      .replace(/\b\d+(?:\.\d+)?\s*%/g, ' ');

    const currencyHit = /(?:₹|RS\.?|INR)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi;
    let bestCurr: number | undefined;
    let cm: RegExpExecArray | null;
    while ((cm = currencyHit.exec(normalizedLine)) !== null) {
      const val = parseNumeric(cm[1]);
      if (val) bestCurr = val;
    }
    if (bestCurr) return bestCurr;

    const numMatches: number[] = [];
    const numRegex = /\b([0-9][0-9,]*(?:\.[0-9]{1,2})?)\b/g;
    let nm: RegExpExecArray | null;
    while ((nm = numRegex.exec(normalizedLine)) !== null) {
      const token = nm[1];
      const val = parseNumeric(token);
      if (val && (token.includes(',') || token.includes('.') || val >= 50)) {
        numMatches.push(val);
      }
    }
    if (numMatches.length === 0) return undefined;
    return Math.max(...numMatches);
  };

  const lines = text.split(/\r?\n/).map((l) => l.trim());

  // Priority 1: Explicit total labels (checking current line and adjacent next line if split across columns)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    if (
      /(?:GRAND\s*TOTAL|TOTAL\s*(?:AMOUNT|AMT)|NET\s*(?:PAYABLE|TOTAL|AMOUNT|AMT)|AMOUNT\s*(?:PAYABLE|PAID)|TOTAL\s*PAID|INVOICE\s*(?:VALUE|TOTAL|AMOUNT)|BILL\s*(?:AMOUNT|AMT|TOTAL)|ORDER\s*TOTAL|FINAL\s*AMOUNT|PAYABLE\s*AMOUNT|TOTAL\s*\(INCL|TOTAL\s*(?:INR|RS\.?))\b/i.test(
        line,
      )
    ) {
      const val =
        extractBestAmountOnLine(line) ??
        (lines[i + 1] ? extractBestAmountOnLine(lines[i + 1]) : undefined);
      if (val) {
        return {
          rupees: { value: String(val), confidence: confidenceFromBase(baseConf, true) },
          minor: paiseFromRupees(val),
        };
      }
    }
  }

  // Priority 1b: Standalone "Total" lines (excluding Subtotal / Qty / Tax-only lines)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    if (
      /\bTOTAL\b/i.test(line) &&
      !/\b(?:SUB\s*-?\s*TOTAL|SUBTOTAL|TOTAL\s*(?:QTY|QUANTITY|TAX|GST|ITEMS?|DISCOUNT|SAVINGS))\b/i.test(
        line,
      )
    ) {
      const val =
        extractBestAmountOnLine(line) ??
        (lines[i + 1] ? extractBestAmountOnLine(lines[i + 1]) : undefined);
      if (val && val >= 50) {
        return {
          rupees: { value: String(val), confidence: confidenceFromBase(baseConf, true) },
          minor: paiseFromRupees(val),
        };
      }
    }
  }

  // Priority 2: Any currency-prefixed value (pick the largest plausible total)
  const normalizedText = text.replace(/,\s+(?=\d)/g, ',');
  const currencyRegex = /(?:₹|RS\.?|INR)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi;
  let best = 0;
  let cm: RegExpExecArray | null;
  while ((cm = currencyRegex.exec(normalizedText)) !== null) {
    const val = parseNumeric(cm[1]);
    if (val && val > best) best = val;
  }
  if (best > 0) {
    return {
      rupees: { value: String(best), confidence: 'medium' },
      minor: paiseFromRupees(best),
    };
  }

  // Priority 3: Fallback when ₹ symbol was dropped by camera OCR, using formatted currency amounts (e.g. 42,490.00)
  const formattedMoneyRegex = /\b(\d{1,3}(?:,\d{2,3})+(?:\.\d{2})?|\d{3,6}\.\d{2})\b/g;
  let bestFormatted = 0;
  let fm: RegExpExecArray | null;
  while ((fm = formattedMoneyRegex.exec(normalizedText)) !== null) {
    const val = parseNumeric(fm[1]);
    if (val && val >= 100 && val > bestFormatted) {
      bestFormatted = val;
    }
  }
  if (bestFormatted > 0) {
    return {
      rupees: { value: String(bestFormatted), confidence: 'low' },
      minor: paiseFromRupees(bestFormatted),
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

  const lines = text.split(/\r?\n/).map((l) => l.trim());
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const soldBy =
      /^(?:SOLD\s*BY|SELLER(?:\s*NAME)?|M\/S\.?|MERCHANT|DEALER|RETAILER|STORE(?:\s*NAME)?|BILLED\s*BY)\s*[:=-]?\s*(.*)$/i.exec(
        line,
      );
    if (soldBy) {
      let candidate = soldBy[1].trim();
      if (!candidate && lines[i + 1]) {
        candidate = lines[i + 1].trim();
      }
      candidate = candidate.replace(/\s{2,}.*$/, '').trim();
      if (
        candidate.length >= 3 &&
        candidate.length <= 55 &&
        !/^(?:BILLING|SHIPPING|ADDRESS|GSTIN|INVOICE|DATE)/i.test(candidate)
      ) {
        const isOnline = ONLINE_STORES.some((s) => candidate.toLowerCase().includes(s));
        return {
          storeName: { value: candidate, confidence: 'medium' },
          storeType: { value: isOnline ? 'online' : 'offline', confidence: 'medium' },
        };
      }
    }
  }

  // Fallback: top shop header line on thermal POS receipts (first 3 non-empty lines)
  const topLines = lines.filter(Boolean).slice(0, 4);
  for (const line of topLines) {
    if (
      line.length >= 4 &&
      line.length <= 48 &&
      !/\d{5,}/.test(line) &&
      !/^(?:TAX\s+INVOICE|RETAIL\s+INVOICE|INVOICE|CASH\s+MEMO|BILL\s+OF\s+SUPPLY|ORIGINAL|DUPLICATE|CUSTOMER|GSTIN|DATE|PHONE|TEL|MOB)/i.test(
        line,
      ) &&
      /\b(?:ELECTRONICS|APPLIANCES|MOBILES?|DIGITAL|ENTERPRISES|TRADERS|RETAIL|STORE|MART|SALES|AGENCY|AGENCIES|WORLD|CENTRE|CENTER|PVT|LTD|LLP|HOME|FURNITURE)\b/i.test(
        line,
      )
    ) {
      return {
        storeName: { value: line, confidence: 'low' },
        storeType: { value: 'offline', confidence: 'low' },
      };
    }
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
  const matchBrandList = (
    list: Array<{ displayName: string; category: ItemCategory; aliases: string[] }>,
  ) => {
    for (const brand of list) {
      const matched = brand.aliases.some((alias) => {
        const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`\\b${escaped}\\b`, 'i').test(lower);
      });
      if (matched) {
        return {
          brandName: { value: brand.displayName, confidence: confidenceFromBase(baseConf, true) },
          category: { value: brand.category, confidence: 'medium' as FieldConfidence },
        };
      }
    }
    return undefined;
  };

  const activeCatalogMatch = matchBrandList(getActiveBrandCatalog());
  if (activeCatalogMatch) return activeCatalogMatch;

  const seededMatch = matchBrandList(SEEDED_BRAND_CATALOG);
  if (seededMatch) return seededMatch;

  const hintMatch = matchBrandList(COMMON_BRAND_HINTS);
  if (hintMatch) return hintMatch;

  // Fallback category inference by product keyword
  if (
    /\b(?:split\s*ac|window\s*ac|air\s*conditioner|refrigerator|fridge|freezer|washing\s*machine|washer|dishwasher|television|smart\s*tv|qled|oled|led\s*tv|bravia|air\s*cooler)\b/i.test(
      text,
    )
  ) {
    return { category: { value: 'major_appliance', confidence: 'medium' } };
  }
  if (
    /\b(?:iphone|macbook|ipad|smartphone|laptop|mobile|notebook|tablet|monitor|printer|smartwatch|earbuds|airpods)\b/i.test(
      text,
    )
  ) {
    return { category: { value: 'mobile_laptop', confidence: 'medium' } };
  }
  if (
    /\b(?:water\s*purifier|ro\s*(?:purifier|\+)|chimney|mixer|grinder|microwave|oven|geyser|water\s*heater|induction|vacuum)\b/i.test(
      text,
    )
  ) {
    return { category: { value: 'water_purifier_kitchen', confidence: 'medium' } };
  }
  if (/\b(?:inverter|battery|ups|soundbar|speaker|headphone|home\s*theatre)\b/i.test(text)) {
    return { category: { value: 'power_backup_audio', confidence: 'medium' } };
  }
  if (/\b(?:scooter|motorcycle|activa|two-wheeler|bike|car|tyre|tire|helmet)\b/i.test(text)) {
    return { category: { value: 'vehicle', confidence: 'medium' } };
  }
  if (/\b(?:mattress|sofa|bed|wardrobe|recliner|dining\s*table)\b/i.test(text)) {
    return { category: { value: 'furniture_mattress', confidence: 'medium' } };
  }
  return {};
}

function cleanProductLine(rawLine: string): string {
  return rawLine
    .replace(/^\s*(?:\d{1,2}[.)]\s*)/, '') // strip leading "1. " item index
    .replace(/\s+(?:HSN|SAC)\s*[:=-]?\s*\d{4,8}.*$/i, '')
    .replace(/\s+\d+\s+(?:NOS?|PCS?|UNT|UNIT|EA)?\s+(?:₹|RS\.?|INR)?\s*[0-9][0-9,.\s]*$/i, '')
    .replace(/\s+(?:₹|RS\.?|INR)\s*[0-9][0-9,.\s]*$/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 80);
}

function extractProductName(text: string, brandHint?: string): ExtractedField<string> | undefined {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const TABLE_HEADER_REGEX = /^(?:HSN|SAC|QTY|QUANTITY|RATE|TAX|GST|AMOUNT|PRICE|MRP|UNIT|SL|SR|TOTAL)\b/i;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const labeled =
      /^(?:DESCRIPTION\s*(?:OF\s*GOODS)?|ITEM\s*(?:DESCRIPTION|NAME)?|PRODUCT\s*(?:DESCRIPTION|NAME)?|PARTICULARS)\s*[:=-]?\s*(.*)$/i.exec(
        line,
      );
    if (labeled) {
      const inlineCandidate = cleanProductLine(labeled[1]);
      if (inlineCandidate.length >= 4 && !TABLE_HEADER_REGEX.test(inlineCandidate)) {
        return { value: inlineCandidate, confidence: 'medium' };
      }
      // Table header line like "Description   HSN   Qty   Amount" -> inspect next 1-2 lines
      for (let offset = 1; offset <= 2 && i + offset < lines.length; offset += 1) {
        const nextLine = cleanProductLine(lines[i + offset]);
        if (
          nextLine.length >= 4 &&
          !TABLE_HEADER_REGEX.test(nextLine) &&
          !/^(?:SUB\s*TOTAL|GRAND\s*TOTAL|TOTAL|CGST|SGST|IGST|HSN|SERIAL|IMEI)/i.test(nextLine)
        ) {
          return { value: nextLine, confidence: 'medium' };
        }
      }
    }
  }

  const productKeywordLine = lines.find(
    (line) =>
      line.length >= 5 &&
      line.length <= 105 &&
      /\b(?:ac|split|air\s*conditioner|refrigerator|fridge|washing\s*machine|washer|dishwasher|macbook|iphone|ipad|galaxy|pixel|oneplus|redmi|realme|laptop|notebook|smartphone|purifier|chimney|microwave|oven|geyser|mixer|grinder|inverter|battery|ups|mattress|sofa|activa|scooter|tv|television|oled|qled|bravia|monitor|printer|earbuds|airpods|soundbar|speaker|headphone)\b/i.test(
        line,
      ) &&
      !/^(?:tax\s*invoice|sold\s*by|billing|shipping|warranty\s*terms|thank\s*you)/i.test(line),
  );
  if (productKeywordLine) {
    const cleaned = cleanProductLine(productKeywordLine);
    if (cleaned.length >= 4) {
      return { value: cleaned, confidence: 'medium' };
    }
  }

  if (brandHint) {
    return { value: `${brandHint} Product`, confidence: 'low' };
  }
  return undefined;
}

function extractPaymentMode(text: string): ExtractedField<string> | undefined {
  const modeMatch =
    /\b(UPI|GPay|Google\s*Pay|PhonePe|Paytm|Credit\s*Card|Debit\s*Card|Net\s*Banking|RuPay|Visa|Mastercard|EMI|Cash)\b/i.exec(
      text,
    );
  if (!modeMatch) return undefined;
  return { value: modeMatch[1].trim(), confidence: 'medium' };
}

const DEVANAGARI_DIGITS = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];

function normalizeHindiKeywordsAndDigits(input: string): string {
  let out = input;
  for (let d = 0; d < DEVANAGARI_DIGITS.length; d += 1) {
    out = out.replaceAll(DEVANAGARI_DIGITS[d], String(d));
  }
  return out
    .replace(/कुल\s*(?:देय\s*)?राशि|महायोग/g, 'GRAND TOTAL')
    .replace(/देय\s*राशि/g, 'AMOUNT PAYABLE')
    .replace(/कुल/g, 'TOTAL')
    .replace(/बिल\s*दिनांक|दिनांक|तारीख/g, 'DATE')
    .replace(/बिल\s*(?:संख्या|नंबर)|रसीद\s*(?:संख्या|नंबर)/g, 'BILL NO')
    .replace(/विक्रेता(?:\s*का\s*नाम)?|दुकान/g, 'SELLER')
    .replace(/जीएसटीआईएन|जीएसटी\s*नंबर|जीएसटी/g, 'GSTIN')
    .replace(/रुपये|रु\.?/g, 'Rs. ')
    .replace(/नकद/g, 'Cash')
    .replace(/यूपीआई/g, 'UPI');
}

/**
 * Post-processes raw Tesseract / PDF text to strip table border artifacts,
 * normalize Devanagari digits & Hindi receipt labels,
 * fix common Indian invoice OCR substitutions (O/0, I/1, G5TIN, T0TAL, R5.),
 * and normalize spacing for deterministic field parsing.
 */
export function cleanOcrText(rawText: string): string {
  if (!rawText) return '';

  const normalized = normalizeHindiKeywordsAndDigits(rawText)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00A0\u200B-\u200D\uFEFF]/g, ' ')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[€]/g, 'E')
    .replace(/[~^`{}¢£¥§©®™¬]/g, '');

  const cleanedLines = normalized
    .split('\n')
    .map((line) =>
      line
        // Replace table pipe dividers with double space, strip outer border pipes
        .replace(/^\s*\|+\s*|\s*\|+\s*$/g, '')
        .replace(/\s*\|\s*/g, '  ')
        // Fix frequent Indian invoice keyword OCR glitches
        .replace(/\b(?:G5TIN|GST1N|G5T1N)\b/gi, 'GSTIN')
        .replace(/\b(?:T0TAL|TOTA1|T0TA1)\b/gi, 'TOTAL')
        .replace(/\b(?:INV0ICE|1NVOICE|INVO1CE)\b/gi, 'INVOICE')
        .replace(/\b(?:AM0UNT|AMOUN7)\b/gi, 'AMOUNT')
        .replace(/\b(?:M0DEL|MODE1)\b/gi, 'MODEL')
        .replace(/\b(?:SER1AL|S3RIAL)\b/gi, 'SERIAL')
        .replace(/\b(?:R5\.?|Rs,)\s*(?=\d)/g, 'Rs. ')
        .replace(/\b1NR\s*(?=\d)/g, 'INR ')
        // Fix O/o -> 0 inside numeric currency/quantity sequences and DD/MM/YYYY dates
        .replace(/(?<=\d)[Oo](?=[0-9.,])/g, '0')
        .replace(/(?<=[0-9.,])[Oo](?=\d)/g, '0')
        .replace(/(?<=\d\.)[Oo]{1,2}\b/g, (m) => '0'.repeat(m.length))
        .replace(/(?<=\d[/-])[Oo](?=\d)/g, '0')
        .replace(/\b[Oo](?=\d[/-]\d)/g, '0')
        .replace(/[ \t]{3,}/g, '  ')
        .trim(),
    )
    // Drop pure separator/noise lines (e.g. "---------", "========", "....")
    .filter((line) => line.length > 0 && !/^[=\-_*~.#|/\\]{3,}$/.test(line));

  return cleanedLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function buildReviewConfidenceHints(args: {
  storeName?: ExtractedField<string>;
  purchaseDate?: ExtractedField<string>;
  amountRupees?: ExtractedField<string>;
  sellerGstin?: ExtractedField<string>;
  gstinValidation: GstinValidationStatus;
}): Record<ReviewFieldKey, FieldConfidenceHint> {
  const { storeName, purchaseDate, amountRupees, sellerGstin, gstinValidation } = args;

  const storeHint: FieldConfidenceHint = !storeName
    ? { confidence: 'missing', hint: 'Seller not detected — enter shop or marketplace name' }
    : storeName.confidence === 'high'
      ? { confidence: 'high', hint: 'Matched seller confidently' }
      : storeName.confidence === 'medium'
        ? { confidence: 'medium', hint: 'Detected seller line — confirm spelling' }
        : { confidence: 'low', hint: 'Guessed from receipt header — please verify' };

  const dateHint: FieldConfidenceHint = !purchaseDate
    ? { confidence: 'missing', hint: 'Date not found — select purchase date' }
    : purchaseDate.confidence === 'high'
      ? { confidence: 'high', hint: 'Matched labeled invoice date' }
      : purchaseDate.confidence === 'medium'
        ? { confidence: 'medium', hint: 'Found date on receipt — confirm purchase date' }
        : { confidence: 'low', hint: 'Low OCR confidence on date — verify day/month' };

  const amountHint: FieldConfidenceHint = !amountRupees
    ? { confidence: 'missing', hint: 'Amount not detected — enter grand total paid' }
    : amountRupees.confidence === 'high'
      ? { confidence: 'high', hint: 'Matched grand total payable' }
      : amountRupees.confidence === 'medium'
        ? { confidence: 'medium', hint: 'Extracted largest ₹ amount — confirm final total' }
        : { confidence: 'low', hint: 'Low confidence total — verify against bill' };

  const gstinHint: FieldConfidenceHint = !sellerGstin
    ? { confidence: 'missing', hint: 'No 15-char GSTIN found on bill' }
    : gstinValidation.validChecksum
      ? { confidence: 'high', hint: 'Format & mod-36 checksum verified locally' }
      : gstinValidation.validFormat
        ? { confidence: 'low', hint: 'GSTIN checksum failed — verify digit 15' }
        : { confidence: 'low', hint: 'Invalid GSTIN format — verify 15-char code' };

  return {
    storeName: storeHint,
    purchaseDate: dateHint,
    amountRupees: amountHint,
    sellerGstin: gstinHint,
  };
}

/**
 * Parses Indian retail/online invoice text + detected barcodes into structured PurchaseRecord
 * fields with confidence scores, review hints, local GSTIN validation, and box-label metadata.
 */
export function parseIndianInvoiceText(
  rawText: string,
  options?: { ocrConfidence?: number; barcodes?: string[] },
): InvoiceOcrExtraction {
  const barcodes = options?.barcodes ?? [];
  const cleanedRaw = cleanOcrText(rawText);
  const combinedText = [cleanedRaw, ...barcodes].filter(Boolean).join('\n');
  const baseConf = options?.ocrConfidence;

  const sellerGstin = extractGstin(combinedText);
  const gstinValidation = assessGstinInput(sellerGstin?.value);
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

  const confidenceHints = buildReviewConfidenceHints({
    storeName,
    purchaseDate,
    amountRupees: amount?.rupees,
    sellerGstin,
    gstinValidation,
  });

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
    confidenceHints,
    gstinValidation,
  };
}
